import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type {
  ContextBundle,
  Page,
  SearchHit,
  SessionMeta,
  FonsConfig,
  FonsEvent,
  WorkType,
} from "./types.js";
import { coreFile, isEmptyAdaptationCore } from "./config.js";
import { loadAllPages } from "./pages.js";
import { listSessions, maybeGetVerifiedSessionReadOnly } from "./sessions.js";
import { assertRecordingEnabled } from "./ledger.js";
import { readVisibleAdaptationCore } from "./adaptation.js";
import {
  coreMemoryReviewFile,
  filterEvents,
  isPageVisible,
  markCoreMemoryInvalidated,
  markCoreMemoryValidated,
  readVisibleCoreMemory,
  withAdaptationLock,
} from "./visibility.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import {
  atomicWrite,
  clip,
  defangToolMarkup,
  defangToolMarkupDeep,
  estimateTokens,
  formatLocal,
  isWithin,
  readFileSnapshot,
  readTextFile,
  restoreFileSnapshot,
  stripAnsi,
  truncate,
  unique,
} from "./util.js";
import { keywordTokens, normalizeSearchToken, searchTokens } from "./insights.js";
import { isSegmentCompactionPayload } from "./segment.js";
import { latestMemories, searchMemories, type MemoryRecord, type MemorySearchHit } from "./memories.js";
import {
  WORK_TYPES,
  detectWorkType,
  inferPageWorkTypes,
  pageMatchesWorkTypes,
  parseWorkTypeFilter,
  workTypeLabel,
} from "./worktypes.js";

export interface SearchOptions {
  limit?: number;
  from?: string;
  to?: string;
  sessionId?: string;
  type?: "page" | "event" | "all";
  ensurePages?: boolean;
  workType?: string | readonly string[];
}

interface Doc {
  id: string;
  text: string;
  rankText?: string;
  title: string;
  summary: string;
  files: string[];
  ts: string;
  importance: number;
  page?: Page;
  event?: FonsEvent;
  session_id: string;
}

export function searchPages(
  config: FonsConfig,
  query: string,
  options: {
    limit?: number;
    fromMs?: number;
    toMs?: number;
    sessionId?: string;
    ensure?: boolean;
    workType?: string | readonly string[];
  } = {},
): SearchHit[] {
  const limit = options.limit ?? 8;
  const workTypes = parseWorkTypeFilter(options.workType);
  const pages = loadAllPages(config, { ensure: options.ensure ?? true, sessionId: options.sessionId }).filter(
    (page) => {
      if (!isPageVisible(config, page)) return false;
      if (!pageMatchesWorkTypes(page, workTypes)) return false;
      if (options.fromMs !== undefined && Date.parse(page.end_ts) < options.fromMs) return false;
      if (options.toMs !== undefined && Date.parse(page.end_ts) > options.toMs) return false;
      return true;
    },
  );
  const docs: Doc[] = pages.map((page) => ({
    id: page.id,
    text: `${page.title}\n${page.summary}\n${page.text}\n${page.key_points.map((p) => p.text).join("\n")}`,
    title: page.title,
    summary: page.summary,
    files: page.files,
    ts: page.start_ts,
    importance: page.importance,
    page,
    session_id: page.session_id,
  }));
  const ranked = rankDocs(docs, query).slice(0, limit);
  return ranked.map(({ doc, score }) => ({
    kind: "page",
    id: doc.id,
    session_id: doc.session_id,
    title: doc.title,
    snippet: snippet(doc.text, query),
    score: Number(score.toFixed(4)),
    ts: doc.ts,
    event_ids: doc.page?.event_ids,
    work_type: doc.page ? inferPageWorkTypes(doc.page)[0] : undefined,
    page: doc.page,
  }));
}

export function searchEvents(
  config: FonsConfig,
  query: string,
  options: {
    limit?: number;
    fromMs?: number;
    toMs?: number;
    sessionId?: string;
    snippetChars?: number;
    workType?: string | readonly string[];
  } = {},
): SearchHit[] {
  const limit = options.limit ?? 8;
  const workTypes = parseWorkTypeFilter(options.workType);
  const sessions = options.sessionId
    ? listSessions(config).filter((s) => s.id === options.sessionId)
    : listSessions(config);
  const docs: Doc[] = [];
  for (const meta of sessions) {
    const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false });
    if (!ledger) continue;
    const events = filterEvents(config, ledger.events);
    for (const event of events) {
      if (options.fromMs !== undefined && Date.parse(event.ts_utc) < options.fromMs) continue;
      if (options.toMs !== undefined && Date.parse(event.ts_utc) > options.toMs) continue;
      const text = eventSearchText(config, event);
      if (!text) continue;
      const explicit = eventWorkType(config, event);
      if (workTypes && !explicit.some((type) => workTypes.includes(type))) continue;
      docs.push({
        id: event.event_id,
        text,
        rankText: event.dedupe_key ? `${event.dedupe_key}\n${text}` : text,
        title: `${event.type} · ${formatLocal(event.ts_utc)}`,
        summary: truncate(text, 300),
        files: [],
        ts: event.ts_utc,
        importance: 0.4,
        event,
        session_id: event.session_id,
      });
    }
  }
  const ranked = rankDocs(docs, query).slice(0, limit);
  return ranked.map(({ doc, score }) => ({
    kind: "event",
    id: doc.id,
    session_id: doc.session_id,
    title: doc.title,
    snippet: snippet(doc.text, query, options.snippetChars),
    score: Number(score.toFixed(4)),
    ts: doc.ts,
    event_ids: doc.event ? [doc.event.event_id] : undefined,
    work_type: doc.event ? eventWorkType(config, doc.event)[0] : undefined,
  }));
}

export function search(
  config: FonsConfig,
  query: string,
  options: SearchOptions = {},
): SearchHit[] {
  const type = options.type ?? "all";
  const fromMs = options.from ? Date.parse(options.from) : undefined;
  const toMs = options.to ? Date.parse(options.to) : undefined;
  const limit = options.limit ?? 8;
  const hits: SearchHit[] = [];
  if (type === "page" || type === "all") {
    hits.push(...searchPages(config, query, {
      limit,
      fromMs,
      toMs,
      sessionId: options.sessionId,
      ensure: options.ensurePages ?? true,
      workType: options.workType,
    }));
  }
  if (type === "event" || type === "all") {
    hits.push(
      ...searchEvents(config, query, {
        limit: Math.max(2, Math.floor(limit / 2)),
        fromMs,
        toMs,
        sessionId: options.sessionId,
        workType: options.workType,
      }),
    );
  }
  return defangToolMarkupDeep(hits.sort((a, b) => b.score - a.score).slice(0, limit));
}

export function buildContext(
  config: FonsConfig,
  query = "",
  options: {
    budget?: number;
    sessionId?: string;
    from?: string;
    to?: string;
    ensurePages?: boolean;
    workType?: string | readonly string[];
  } = {},
): ContextBundle {
  const budget = options.budget ?? 3000;
  const fromMs = options.from ? Date.parse(options.from) : undefined;
  const toMs = options.to ? Date.parse(options.to) : undefined;
  const workTypes = parseWorkTypeFilter(options.workType);
  let memoryHits: MemorySearchHit[] = [];
  let memorySkipped = false;
  try {
    memoryHits = query.trim()
      ? searchMemories(config, query, { limit: 8 })
      : latestMemories(config, { limit: 8 }).map((memory) => ({
          memory,
          score: 0,
          snippet: clip(memory.text, 240),
        }));
  } catch {
    // Context stays available when an unrelated session is corrupt; direct
    // memory APIs still fail closed.
    memorySkipped = true;
  }
  const hasMemories = memoryHits.length > 0;
  const coreBudget = Math.floor(budget * (hasMemories ? 0.2 : 0.25));
  const memoryBudget = hasMemories ? Math.floor(budget * 0.15) : 0;
  const pageBudget = Math.floor(budget * (hasMemories ? 0.45 : 0.5));
  const recentBudget = Math.max(200, budget - coreBudget - pageBudget - memoryBudget);

  const queryTokens = unique(searchTokens(query));
  const compoundToken = singleCompoundToken(query);
  const coverageTokens = compoundToken ? [compoundToken] : queryTokens;
  const tokenSet = new Set(coverageTokens);
  const hasQuery = query.trim().length > 0;
  // Short queries may match on any one term; longer queries need at least two
  // (or up to three) of their terms so a single generic word cannot pull in noise.
  const requiredMatches = !hasQuery
    ? 0
    : coverageTokens.length === 0
      ? Number.POSITIVE_INFINITY
      : minimumQueryMatches(coverageTokens.length);
  const queryMatchScore = (text: string): number => {
    if (!hasQuery) return 1;
    if (!tokenSet.size) return 0;
    let matched = 0;
    for (const token of new Set(searchTokens(text))) {
      if (tokenSet.has(token)) matched += 1;
    }
    return matched;
  };

  const core = getCoreMemory(config);
  const adaptation = core["adaptation.md"];
  if (adaptation !== undefined && isEmptyAdaptationCore(adaptation)) delete core["adaptation.md"];
  const coreFiles = Object.keys(core).sort();
  const rankedCoreFiles = coreFiles
    .map((file) => {
      const content = core[file].trim();
      return { file, content, score: queryMatchScore(`${file}\n${content}`) };
    })
    .filter((entry) => entry.content)
    .filter((entry) => entry.score >= requiredMatches)
    .sort((left, right) => right.score - left.score || left.file.localeCompare(right.file));
  const includedCoreFiles: string[] = [];
  const coreSections: string[] = [];
  let usedCore = 0;
  for (const { file, content } of rankedCoreFiles) {
    const allowed = coreBudget - usedCore;
    if (allowed <= 50) break;
    const clipped = truncate(content, allowed * 4);
    coreSections.push(`### ${file}\n\n${clipped}`);
    includedCoreFiles.push(file);
    usedCore += estimateTokens(clipped);
  }

  const memorySections: string[] = [];
  const memoryIds: string[] = [];
  let usedMemories = 0;
  for (const hit of memoryHits) {
    const block = renderMemoryBlock(hit.memory);
    const tokens = estimateTokens(block);
    if (usedMemories + tokens > memoryBudget && memorySections.length) continue;
    memorySections.push(block);
    memoryIds.push(hit.memory.memory_id);
    usedMemories += tokens;
    if (usedMemories >= memoryBudget) break;
  }

  const pageHits =
    query.trim().length > 0
      ? searchPages(config, query, {
          limit: 10,
          fromMs,
          toMs,
          sessionId: options.sessionId,
          ensure: options.ensurePages ?? true,
          workType: options.workType,
        })
      : recentPages(config, 10, fromMs, toMs, options.sessionId, options.ensurePages ?? true, workTypes);
  const pageSections: string[] = [];
  let usedPages = 0;
  for (const hit of pageHits) {
    const page = hit.page;
    if (!page) continue;
    const block = renderPageBlock(page);
    const tokens = estimateTokens(block);
    if (usedPages + tokens > pageBudget && pageSections.length) continue;
    pageSections.push(block);
    usedPages += tokens;
    if (usedPages >= pageBudget) break;
  }

  const recentPool = !hasQuery
    ? recentEvents(config, options.sessionId, 10, fromMs, toMs, workTypes)
    : tokenSet.size
      ? recentEvents(config, options.sessionId, 60, fromMs, toMs, workTypes)
      : [];
  const recent = tokenSet.size
    ? recentPool
        .map((event) => ({
          event,
          score: queryMatchScore(eventTextForMatch(config, event)),
        }))
        .filter((entry) => entry.score >= requiredMatches)
        .sort(
          (left, right) =>
            right.score - left.score || right.event.seq - left.event.seq,
        )
        .slice(0, 10)
        .sort((left, right) => left.event.seq - right.event.seq)
        .map((entry) => entry.event)
    : recentPool;
  const recentSections: string[] = [];
  let usedRecent = 0;
  for (const event of recent) {
    const block = renderEventBlock(config, event);
    const tokens = estimateTokens(block);
    if (usedRecent + tokens > recentBudget && recentSections.length) continue;
    recentSections.push(block);
    usedRecent += tokens;
    if (usedRecent >= recentBudget) break;
  }

  const openLoops = unique(pageHits.flatMap((h) => h.page?.open_loops ?? [])).slice(0, 8);
  const decisions = unique(pageHits.flatMap((h) => h.page?.decisions ?? [])).slice(0, 8);

  const lines: string[] = [];
  lines.push("# Fons-Mnemosyne's context");
  lines.push("");
  lines.push(`- Generated: \`${new Date().toISOString()}\``);
  lines.push(`- Workspace: \`${config.workspaceRoot}\``);
  lines.push(`- Query: ${query ? `\`${query}\`` : "_recent work_"}`);
  if (workTypes?.length) {
    lines.push(`- Work type: ${workTypes.map((type) => workTypeLabel(type)).join(", ")}`);
  }
  lines.push(`- Budget: ${budget} tokens (estimated)`);
  lines.push("");
  lines.push("## Core memory");
  lines.push("");
  if (coreSections.length) lines.push(coreSections.join("\n\n"));
  else lines.push("_No core memory files._");
  lines.push("");
  if (memorySections.length) {
    lines.push("## Directed memories");
    lines.push("");
    lines.push(memorySections.join("\n\n"));
    lines.push("");
  }
  lines.push("## Relevant pages");
  lines.push("");
  if (pageSections.length) lines.push(pageSections.join("\n\n"));
  else lines.push("_No matching pages._");
  lines.push("");
  lines.push("## Open loops");
  lines.push("");
  if (openLoops.length) lines.push(openLoops.map((x) => `- ${x}`).join("\n"));
  else lines.push("_None._");
  lines.push("");
  lines.push("## Decisions");
  lines.push("");
  if (decisions.length) lines.push(decisions.map((x) => `- ${x}`).join("\n"));
  else lines.push("_None._");
  lines.push("");
  lines.push("## Recent transcript");
  lines.push("");
  if (recentSections.length) lines.push(recentSections.join("\n\n"));
  else lines.push("_No recent events._");
  lines.push("");
  lines.push("> Every page above carries source event IDs. Use `fons_mnemosyne_search` or `fons-mnemosyne search` to expand a page before relying on a detail.");
  if (memorySections.length) {
    lines.push(">");
    lines.push("> Directed memories are append-only. Update by `memory_id`, use `supersedes` for contradictions, and archive instead of silently overwriting.");
  }
  if (memorySkipped) {
    lines.push(">");
    lines.push("> Directed memories were skipped because a session failed verification.");
  }

  const markdown = defangToolMarkup(lines.join("\n"));
  return {
    markdown,
    tokens: estimateTokens(markdown),
    page_ids: pageHits.map((h) => h.id),
    event_ids: recent.map((e) => e.event_id),
    core_files: includedCoreFiles,
    memory_ids: memoryIds,
  };
}

function eventTextForMatch(config: FonsConfig, event: FonsEvent): string {
  const p = eventPayload(config, event);
  const parts: string[] = [];
  for (const key of ["text", "title", "note", "message", "error", "path", "tool", "summary", "diff", "content"]) {
    const value = p[key];
    if (typeof value === "string" && value) parts.push(value);
  }
  return parts.join("\n");
}

export function getCoreMemory(config: FonsConfig): Record<string, string> {
  const core = readVisibleCoreMemory(config);
  const adaptation = readVisibleAdaptationCore(config);
  if (adaptation === undefined) delete core["adaptation.md"];
  else core["adaptation.md"] = adaptation;
  return core;
}

function assertGenericCoreFile(config: FonsConfig, file: string): void {
  assertRecordingEnabled(config);
  if (path.basename(coreFile(config, file)).toLowerCase() === "adaptation.md") {
    throw new Error("adaptation.md is managed by the problem-triggered adaptation lifecycle");
  }
}

function discardFailedFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
    return;
  } catch (removeError) {
    try {
      const quarantine = path.join(
        path.dirname(file),
        `.${path.basename(file)}.${crypto.randomUUID()}.failed`,
      );
      fs.renameSync(file, quarantine);
    } catch (quarantineError) {
      throw new AggregateError(
        [removeError, quarantineError],
        `Failed to remove or quarantine ${file}`,
      );
    }
  }
}

function publishCoreFile(
  config: FonsConfig,
  file: string,
  stored: string,
  validated: boolean,
): string {
  assertRecordingEnabled(config);
  const target = coreFile(config, file);
  const reviewPath = coreMemoryReviewFile(config);
  const previousTarget = readFileSnapshot(target);
  const previousReview = readFileSnapshot(reviewPath);
  try {
    atomicWrite(target, stored);
    if (validated) markCoreMemoryValidated(config, path.basename(target), stored);
    else markCoreMemoryInvalidated(config, path.basename(target));
    return target;
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    try {
      restoreFileSnapshot(target, previousTarget);
    } catch (targetError) {
      try {
        discardFailedFile(target);
      } catch (discardError) {
        rollbackErrors.push(targetError, discardError);
      }
    }
    try {
      restoreFileSnapshot(reviewPath, previousReview);
    } catch (reviewError) {
      try {
        discardFailedFile(reviewPath);
      } catch (discardError) {
        rollbackErrors.push(reviewError, discardError);
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Core memory write failed and rollback was incomplete; uncommitted content may remain",
      );
    }
    throw error;
  }
}

function writeCoreFile(config: FonsConfig, file: string, content: string): string {
  const stored = content.endsWith("\n") ? content : content + "\n";
  return publishCoreFile(config, file, stored, true);
}

export function setCoreMemory(config: FonsConfig, file: string, content: string): string {
  assertGenericCoreFile(config, file);
  return withAdaptationLock(config, () => writeCoreFile(config, file, content));
}

export function appendCoreMemory(config: FonsConfig, file: string, content: string): string {
  assertGenericCoreFile(config, file);
  return withAdaptationLock(config, () => {
    const target = coreFile(config, file);
    const current = readTextFile(target, "");
    const next = `${current.trim()}\n\n${content.trim()}\n`;
    return publishCoreFile(config, file, next, false);
  });
}

function recentPages(
  config: FonsConfig,
  limit: number,
  fromMs?: number,
  toMs?: number,
  sessionId?: string,
  ensure = true,
  workTypes?: WorkType[],
): SearchHit[] {
  const pages = loadAllPages(config, { ensure, sessionId })
    .filter((page) => isPageVisible(config, page))
    .filter((page) => pageMatchesWorkTypes(page, workTypes))
    .filter((page) => {
      if (fromMs !== undefined && Date.parse(page.end_ts) < fromMs) return false;
      if (toMs !== undefined && Date.parse(page.end_ts) > toMs) return false;
      return true;
    })
    .slice(0, limit);
  return pages.map((page) => ({
    kind: "page",
    id: page.id,
    session_id: page.session_id,
    title: page.title,
    snippet: page.summary,
    score: page.importance,
    ts: page.start_ts,
    event_ids: page.event_ids,
    work_type: inferPageWorkTypes(page)[0],
    page,
  }));
}

function recentEvents(
  config: FonsConfig,
  sessionId: string | undefined,
  limit: number,
  fromMs?: number,
  toMs?: number,
  workTypes?: WorkType[],
): FonsEvent[] {
  if (limit <= 0) return [];
  const sessions = sessionId
    ? listSessions(config).filter((s) => s.id === sessionId)
    : listSessions(config);
  const target = sessions[0];
  if (!target) return [];
  const ledger = maybeGetVerifiedSessionReadOnly(config, target.id, { checkMeta: false });
  if (!ledger) return [];
  const events = filterEvents(config, ledger.events).filter((e) => {
    if (e.type === "heartbeat") return false;
    if (workTypes && !eventWorkType(config, e).some((type) => workTypes.includes(type))) return false;
    if (fromMs !== undefined && Date.parse(e.ts_utc) < fromMs) return false;
    if (toMs !== undefined && Date.parse(e.ts_utc) > toMs) return false;
    return true;
  });
  const compactions = events.filter((event) => isSegmentCompaction(config, event)).slice(-3);
  const latest = compactions[compactions.length - 1];
  const cutoff = latest ? segmentCompactionCutoff(config, latest) : undefined;
  if (cutoff !== undefined) {
    const after = events.filter(
      (event) => event.seq > cutoff && !isSegmentCompaction(config, event),
    );
    const keptCompactions = compactions.slice(-Math.min(compactions.length, limit));
    const room = Math.max(0, limit - keptCompactions.length);
    return [...keptCompactions, ...(room > 0 ? after.slice(-room) : [])];
  }
  return events.slice(-limit);
}

function rankDocs(docs: Doc[], query: string): { doc: Doc; score: number }[] {
  const qTokens = unique(searchTokens(query)).filter((t) => t.length > 0);
  const hasQuery = query.trim().length > 0;
  if (!qTokens.length) {
    if (hasQuery) return [];
    return docs
      .slice()
      .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
      .map((doc) => ({ doc, score: doc.importance + recencyBoost(doc.ts) }));
  }
  const tokenized = docs.map((doc) => ({
    doc,
    tokens: searchTokens(doc.rankText ?? doc.text),
    titleTokens: new Set(searchTokens(doc.title)),
    summaryTokens: new Set(searchTokens(doc.summary)),
    fileTokens: new Set(doc.files.flatMap((file) => searchTokens(file))),
  }));
  const df = new Map<string, number>();
  for (const { tokens } of tokenized) {
    for (const t of new Set(tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgdl =
    tokenized.reduce((sum, d) => sum + d.tokens.length, 0) / Math.max(1, tokenized.length);
  const k1 = 1.5;
  const b = 0.75;
  const N = docs.length;
  const queryLower = query.toLowerCase();
  const compoundToken = singleCompoundToken(query);
  const gateTokens = compoundToken ? [compoundToken] : qTokens;
  const requiredMatches = minimumQueryMatches(gateTokens.length);

  const results = tokenized.map(({ doc, tokens, titleTokens, summaryTokens, fileTokens }) => {
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of qTokens) {
      const freq = tf.get(q) ?? 0;
      if (!freq) continue;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const dl = tokens.length || 1;
      score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (dl / Math.max(1, avgdl)))));
    }
    let matched = 0;
    for (const q of gateTokens) {
      if (tf.has(q) || titleTokens.has(q) || summaryTokens.has(q) || fileTokens.has(q)) matched += 1;
    }
    if (matched < requiredMatches) return null;
    for (const q of qTokens) {
      if (titleTokens.has(q)) score += 1.2;
      if (summaryTokens.has(q)) score += 0.4;
      if (fileTokens.has(q)) score += 0.8;
    }
    if (
      queryLower.length >= 4 &&
      (doc.rankText ?? doc.text).toLowerCase().includes(queryLower)
    ) {
      score += 2;
    }
    if (score <= 0) return null;
    score += recencyBoost(doc.ts) + doc.importance * 0.5;
    return { doc, score };
  });
  return results
    .filter((result): result is { doc: Doc; score: number } => result !== null)
    .sort((a, b) => b.score - a.score);
}

// Longer queries need at least two or three matching terms so one generic word
// cannot produce a hit, while long natural-language questions still match.
function minimumQueryMatches(tokenCount: number): number {
  if (tokenCount <= 1) return tokenCount;
  return Math.min(3, Math.max(2, Math.ceil(tokenCount * 0.25)));
}

// A single hyphenated/dotted identifier is an exact lookup (markers, file names),
// so its split parts must not count as partial coverage for other entries.
function singleCompoundToken(query: string): string | undefined {
  const raw = unique(keywordTokens(query));
  if (raw.length === 1 && /[._-]/.test(raw[0]) && /^[a-z0-9_.-]+$/i.test(raw[0])) {
    return normalizeSearchToken(raw[0]);
  }
  return undefined;
}

function recencyBoost(ts: string): number {
  const ageDays = Math.max(0, (Date.now() - Date.parse(ts)) / 86_400_000);
  return 0.2 * Math.exp(-ageDays / 14);
}

function snippet(text: string, query: string, maxChars = 320): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();
  const tokens = unique([...searchTokens(query), ...keywordTokens(query)]).filter(
    (t) => t.length >= 2,
  );
  let index = -1;
  for (const token of tokens) {
    const found = lower.indexOf(token.toLowerCase());
    if (found >= 0 && (index === -1 || found < index)) index = found;
  }
  if (index < 0) return truncate(clean, maxChars);
  const start = Math.max(0, index - 100);
  const end = Math.min(clean.length, index + Math.max(120, maxChars - 100));
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

function inlineMemoryText(value: string): string {
  // Memory fields are user-controlled. Collapse control characters and newlines
  // so a stored value cannot fabricate bundle sections or terminal escapes.
  // eslint-disable-next-line no-control-regex
  return stripAnsi(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
}

function renderMemoryBlock(memory: MemoryRecord): string {
  const lines: string[] = [];
  lines.push(`### ${inlineMemoryText(memory.title)}`);
  lines.push("");
  lines.push(
    `- Memory: \`${memory.memory_id}\` · ${memory.category} · ${memory.status} · v${memory.version} · ${memory.ts_utc}`,
  );
  if (memory.tags.length) lines.push(`- Tags: ${memory.tags.map(inlineMemoryText).join(", ")}`);
  lines.push(`- ${truncate(inlineMemoryText(memory.text), 600, "…")}`);
  if (memory.supersedes) lines.push(`- Supersedes: \`${memory.supersedes}\``);
  if (memory.source) lines.push(`- Source: ${inlineMemoryText(memory.source)}`);
  lines.push(`- Evidence: \`${memory.event_id}\``);
  return lines.join("\n");
}

function renderPageBlock(page: Page): string {
  const points = page.key_points.slice(0, 10);
  const lines: string[] = [];
  lines.push(`### ${page.title}`);
  lines.push("");
  lines.push(
    `- Page: \`${page.id}\` · Session: \`${page.session_id}\` · ${page.start_ts} → ${page.end_ts} · importance ${page.importance}`,
  );
  lines.push(`- Work type: ${workTypeLabel(inferPageWorkTypes(page)[0])}`);
  lines.push(`- Summary: ${page.summary}`);
  if (points.length) {
    lines.push("- Key points:");
    for (const point of points) {
      lines.push(`  - [${point.kind}] ${point.text} (source: ${point.event_ids.join(", ")})`);
    }
  }
  if (page.files.length) lines.push(`- Files: ${page.files.slice(0, 12).join(", ")}`);
  if (page.open_loops.length) {
    lines.push(`- Open loops: ${page.open_loops.slice(0, 6).join("; ")}`);
  }
  lines.push(`- Source events: ${page.event_ids.slice(0, 12).join(", ")}${page.event_ids.length > 12 ? " …" : ""}`);
  return lines.join("\n");
}

function renderEventBlock(config: FonsConfig, event: FonsEvent): string {
  const p = eventPayload(config, event);
  const time = event.ts_utc;
  if (event.type === "compaction" && isSegmentCompactionPayload(p)) {
    const from = workTypeOf(p.from_work_type);
    const to = workTypeOf(p.to_work_type);
    const summary = textValue(config, p.summary);
    const before = typeof p.tokens_before === "number" ? p.tokens_before : undefined;
    const after = typeof p.tokens_after === "number" ? p.tokens_after : undefined;
    const proactive = p.trigger === "proactive_size" || p.reason === "proactive_size";
    const triggerLabel = proactive
      ? `Proactive size (${String(p.proactive_reason ?? "threshold")})`
      : "Work-type switch";
    const scope =
      from && to && from !== to
        ? `Transition: ${workTypeLabel(from)} → ${workTypeLabel(to)}`
        : `Work type: ${workTypeLabel(to ?? from)}`;
    return `### ${time} · Compressed prior segment\n\n${truncate(summary, 1600)}\n\n- Trigger: ${triggerLabel}\n- ${scope}\n- Events: ${String(p.event_count ?? "?")}${
      before !== undefined && after !== undefined ? ` · tokens ${before} → ${after}` : ""
    }\n- Source: \`${event.event_id}\`\n\n<!-- ${event.event_id} -->`;
  }
  if (event.type === "user.message" || event.type === "assistant.message") {
    return `### ${time} · ${event.type === "user.message" ? "User" : "Assistant"}\n\n${truncate(
      textValue(config, p.text),
      1200,
    )}\n\n<!-- ${event.event_id} -->`;
  }
  if (event.type === "file.edit" || event.type === "file.changed") {
    return `### ${time} · ${event.type === "file.edit" ? "File edit" : "File changed"}\n\n\`${textValue(
      config,
      p.path,
    )}\`\n\n<!-- ${event.event_id} -->`;
  }
  if (event.type === "code.snapshot") {
    const files = Array.isArray(p.files) ? p.files.map(String) : [];
    return `### ${time} · Code snapshot\n\n\`${textValue(
      config,
      p.commit,
    )}\`\n\n${files.map((f) => `- \`${f}\``).join("\n")}\n\n<!-- ${event.event_id} -->`;
  }
  if (event.type === "tool.call") {
    return `### ${time} · Tool call\n\n\`${textValue(config, p.tool)}\`\n\n<!-- ${event.event_id} -->`;
  }
  if (event.type === "checkpoint") {
    return `### ${time} · Checkpoint\n\n${truncate(textValue(config, p.note), 800)}\n\n<!-- ${event.event_id} -->`;
  }
  return "";
}

function eventSearchText(config: FonsConfig, event: FonsEvent): string {
  const p = eventPayload(config, event);
  const parts: string[] = [event.type];
  for (const key of [
    "text",
    "title",
    "note",
    "message",
    "error",
    "path",
    "tool",
    "output",
    "diff",
    "content",
    "summary",
    "commit",
    "files",
    "snapshot_id",
    "from_work_type",
    "to_work_type",
    "trigger",
  ]) {
    const value = p[key];
    if (value === undefined) continue;
    parts.push(truncate(textValue(config, value), 4_000));
  }
  if (p.input !== undefined) parts.push(truncate(textValue(config, p.input), 2_000));
  return parts.join("\n").trim();
}

function workTypeOf(value: unknown): WorkType | undefined {
  return typeof value === "string" && WORK_TYPES.includes(value as WorkType)
    ? (value as WorkType)
    : undefined;
}

function isSegmentCompaction(config: FonsConfig, event: FonsEvent): boolean {
  if (event.type !== "compaction") return false;
  return isSegmentCompactionPayload(eventPayload(config, event));
}

function segmentCompactionCutoff(config: FonsConfig, event: FonsEvent): number | undefined {
  const value = eventPayload(config, event).to_seq;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function eventWorkType(config: FonsConfig, event: FonsEvent): WorkType[] {
  const p = eventPayload(config, event);
  if (event.type === "compaction") {
    const explicit = unique(
      [p.from_work_type, p.to_work_type, p.work_type]
        .map(workTypeOf)
        .filter((type): type is WorkType => type !== undefined),
    );
    if (explicit.length) return explicit;
  }
  const text = eventSearchText(config, event);
  const detected = detectWorkType(text).work_type;
  return [detected];
}

function eventPayload(config: FonsConfig, event: FonsEvent): Record<string, unknown> {
  const payload = event.payload;
  if (isBlobRef(payload)) {
    const text = resolveBlob(config, payload);
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      return { text };
    }
    return { text };
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return { text: payload };
}

function textValue(config: FonsConfig, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function searchStats(config: FonsConfig): Record<string, unknown> {
  const pages = loadAllPages(config, { ensure: true }).filter((p) => isPageVisible(config, p));
  return {
    pages: pages.length,
    sessions: unique(pages.map((p) => p.session_id)).length,
  };
}
