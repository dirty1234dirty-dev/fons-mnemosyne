import fs from "node:fs";
import path from "node:path";
import type {
  Page,
  PageBuildOptions,
  PageKeyPoint,
  SessionMeta,
  FonsConfig,
  FonsEvent,
  WorkType,
} from "./types.js";
import { SessionLedger, assertRecordingEnabled } from "./ledger.js";
import { listSessions, maybeGetVerifiedSessionReadOnly } from "./sessions.js";
import {
  canonicalJson,
  defangToolMarkup,
  estimateTokens,
  ensureDir,
  formatLocal,
  readJsonl,
  sha256,
  truncate,
  unique,
  writeJsonlAtomic,
} from "./util.js";
import {
  extractEntities,
  extractInsights,
  extractTitle,
  keywordTokens,
  scoreImportance,
  summarizeInsights,
  type Insights,
} from "./insights.js";
import { sessionFile } from "./config.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { filterEvents, isPageVisible } from "./visibility.js";
import { WORK_TYPES, detectWorkType } from "./worktypes.js";

const DEFAULT_OPTIONS: Required<PageBuildOptions> = {
  maxPageTokens: 1400,
  topicShiftThreshold: 0.08,
  timeGapMs: 15 * 60 * 1000,
};

interface Turn {
  id: string;
  start_ts: string;
  end_ts: string;
  events: FonsEvent[];
  text: string;
  userText: string;
  assistantText: string;
}

export function buildPagesForSession(
  config: FonsConfig,
  meta: SessionMeta,
  events: FonsEvent[],
  options: PageBuildOptions = {},
): Page[] {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const turns = buildTurns(config, events);
  const groups: Turn[][] = [];
  let current: Turn[] = [];
  let currentTokens = 0;

  const flush = () => {
    if (current.length) {
      groups.push(current);
      current = [];
      currentTokens = 0;
    }
  };

  for (const turn of turns) {
    const turnTokens = estimateTokens(turn.text);
    const previous = current[current.length - 1];
    const previousText = current.map((t) => t.text).join("\n");
    const gap = previous
      ? Date.parse(turn.start_ts) - Date.parse(previous.end_ts)
      : 0;
    const similarity =
      previous && current.length >= 2
        ? cosineSimilarity(keywordTokens(previousText), keywordTokens(turn.text))
        : 1;
    const topicShift = current.length >= 2 && similarity < opts.topicShiftThreshold;
    const tooLarge = current.length > 0 && currentTokens + turnTokens > opts.maxPageTokens;
    const timeGap = current.length > 0 && gap > opts.timeGapMs;

    if (tooLarge || timeGap || topicShift) {
      flush();
    }
    current.push(turn);
    currentTokens += turnTokens;
  }
  flush();

  const pages: Page[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (!group.length) continue;
    const page = buildPage(config, meta, group, i);
    pages.push(page);
  }
  return pages;
}

function buildTurns(config: FonsConfig, events: FonsEvent[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;
  let turnIndex = 0;

  const startTurn = (event: FonsEvent): Turn => {
    turnIndex++;
    return {
      id: `turn_${String(turnIndex).padStart(3, "0")}`,
      start_ts: event.ts_utc,
      end_ts: event.ts_utc,
      events: [],
      text: "",
      userText: "",
      assistantText: "",
    };
  };

  for (const event of events) {
    if (
      event.type === "session.start" ||
      event.type === "session.end" ||
      event.type === "heartbeat"
    ) {
      continue;
    }
    if (event.type === "user.message" || !current) {
      if (current) turns.push(current);
      current = startTurn(event);
    }
    current.events.push(event);
    current.end_ts = event.ts_utc;

    const p = payloadRecord(config, event);
    if (event.type === "user.message") {
      const text = textField(config, p.text);
      current.userText += (current.userText ? "\n" : "") + text;
      current.text += `\nUSER: ${text}`;
    } else if (event.type === "assistant.message") {
      const text = textField(config, p.text);
      current.assistantText += (current.assistantText ? "\n" : "") + text;
      current.text += `\nASSISTANT: ${text}`;
    } else if (event.type === "tool.call") {
      const tool = str(p.tool) ?? "tool";
      const input = previewValue(config, p.input, 1200);
      current.text += `\nTOOL ${tool}: ${input}`;
    } else if (event.type === "tool.result") {
      const tool = str(p.tool) ?? "tool";
      const output = previewValue(config, p.output, 1200);
      current.text += `\nTOOL_RESULT ${tool}: ${output}`;
    } else if (event.type === "tool.error") {
      const tool = str(p.tool) ?? "tool";
      current.text += `\nTOOL_ERROR ${tool}: ${previewValue(config, p.error ?? p.message, 800)}`;
    } else if (event.type === "file.edit") {
      const file = str(p.path) ?? "unknown";
      current.text += `\nFILE_EDIT: ${file}\n${previewValue(config, p.diff, 1200)}`;
    } else if (event.type === "file.changed") {
      current.text += `\nFILE_CHANGED: ${str(p.path) ?? "unknown"}`;
    } else if (event.type === "code.snapshot") {
      const files = Array.isArray(p.files) ? p.files.map(String) : [];
      current.text += `\nCODE_SNAPSHOT: ${str(p.commit)?.slice(0, 12) ?? "unknown"} ${
        files.length ? files.join(", ") : ""
      }`;
    } else if (event.type === "checkpoint") {
      current.text += `\nCHECKPOINT: ${str(p.note) ?? ""}`;
    } else if (event.type === "compaction") {
      const summary = str(p.summary) ?? "";
      current.text += `\nCOMPACTION: ${str(p.reason) ?? ""}${summary ? `\n${summary}` : ""}`;
    } else if (event.type === "note") {
      current.text += `\nNOTE: ${textField(config, p.text)}`;
    } else if (event.type === "error") {
      current.text += `\nERROR: ${previewValue(config, p.message ?? p.error, 800)}`;
    }
  }
  if (current) turns.push(current);
  return turns;
}

function buildPage(
  config: FonsConfig,
  meta: SessionMeta,
  turns: Turn[],
  index: number,
): Page {
  const events = turns.flatMap((t) => t.events);
  const text = truncate(
    defangToolMarkup(
      turns
        .map((t) => t.text)
        .join("\n")
        .trim(),
    ),
    40_000,
    "",
  );
  const userText = defangToolMarkup(turns.map((t) => t.userText).filter(Boolean).join("\n"));
  const assistantText = defangToolMarkup(
    turns.map((t) => t.assistantText).filter(Boolean).join("\n"),
  );
  const firstText = userText || assistantText || text;
  const start = turns[0].start_ts;
  const end = turns[turns.length - 1].end_ts;
  const title = extractTitle(firstText, `Page ${index + 1} · ${formatLocal(start)}`);
  const perEvent = collectKeyPoints(config, events);
  const deterministic = mergeInsights(perEvent);
  const summary = summarizeInsights(deterministic, firstText);
  const id = `pg_${meta.id.replace(/^ses_/, "")}_${String(index + 1).padStart(3, "0")}_${sha256(
    `${meta.id}:${start}:${index}:${events.map((event) => event.event_id).join(",")}`,
  ).slice(0, 6)}`;
  const importance = scoreImportance(deterministic, text);
  const classification = classifyPageTurns(turns, text);

  return {
    schema: 2,
    id,
    session_id: meta.id,
    workspace_id: meta.workspace_id,
    title,
    summary,
    text,
    start_ts: start,
    end_ts: end,
    event_ids: events.map((e) => e.event_id),
    turn_ids: turns.map((t) => t.id),
    key_points: perEvent,
    decisions: deterministic.decisions,
    open_loops: [...deterministic.todos, ...deterministic.questions].slice(0, 20),
    entities: extractEntities(text),
    files: deterministic.files,
    commands: deterministic.commands,
    errors: deterministic.errors,
    tokens: estimateTokens(text),
    importance,
    status: "active",
    created_at: new Date().toISOString(),
    work_type: classification.work_type,
    work_types: classification.work_types,
    work_type_confidence: classification.confidence,
  };
}

function classifyPageTurns(
  turns: Turn[],
  fallbackText: string,
): { work_type: WorkType; work_types: WorkType[]; confidence: number } {
  const scores = new Map<WorkType, number>();
  let confidence = 0;
  for (const turn of turns) {
    if (!turn.userText.trim()) continue;
    const detection = detectWorkType(turn.userText);
    if (detection.work_type === "general") continue;
    const weight = Math.max(1, estimateTokens(turn.userText));
    scores.set(detection.work_type, (scores.get(detection.work_type) ?? 0) + weight);
    confidence = Math.max(confidence, detection.confidence);
  }
  if (!scores.size) {
    const detection = detectWorkType(fallbackText);
    if (detection.work_type === "general") {
      return { work_type: "general", work_types: ["general"], confidence: 0 };
    }
    return {
      work_type: detection.work_type,
      work_types: [detection.work_type],
      confidence: detection.confidence,
    };
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0][1];
  const workTypes = ranked
    .filter(([, score]) => score >= Math.max(1, top * 0.4))
    .map(([type]) => type)
    .slice(0, 3);
  return {
    work_type: ranked[0][0],
    work_types: workTypes.length ? workTypes : [ranked[0][0]],
    confidence: Number(confidence.toFixed(3)),
  };
}

function collectKeyPoints(config: FonsConfig, events: FonsEvent[]): PageKeyPoint[] {
  const points: PageKeyPoint[] = [];
  const add = (kind: PageKeyPoint["kind"], text: string, eventId: string) => {
    if (!text.trim()) return;
    const existing = points.find((p) => p.kind === kind && p.text === text);
    if (existing) {
      if (!existing.event_ids.includes(eventId)) existing.event_ids.push(eventId);
      return;
    }
    points.push({ kind, text: truncate(text, 500, ""), event_ids: [eventId] });
  };

  for (const event of events) {
    const p = payloadRecord(config, event);
    if (event.type === "user.message" || event.type === "assistant.message") {
      const text = textField(config, p.text);
      const insights = extractInsights(text);
      for (const item of insights.decisions) add("decision", item, event.event_id);
      for (const item of insights.todos) add("todo", item, event.event_id);
      for (const item of insights.errors) add("error", item, event.event_id);
      for (const item of insights.questions) add("question", item, event.event_id);
      for (const item of insights.facts) add("fact", item, event.event_id);
    } else if (event.type === "file.edit" || event.type === "file.changed") {
      const file = str(p.path) ?? "unknown";
      add("file", file, event.event_id);
    } else if (event.type === "code.snapshot") {
      const files = Array.isArray(p.files) ? p.files : [];
      for (const file of files) add("file", String(file), event.event_id);
    } else if (event.type === "tool.call") {
      const tool = str(p.tool) ?? "tool";
      add("command", `${tool} ${previewValue(config, p.input, 200)}`.trim(), event.event_id);
    } else if (event.type === "tool.error") {
      add("error", previewValue(config, p.error ?? p.message, 400), event.event_id);
    } else if (event.type === "error") {
      add("error", previewValue(config, p.message ?? p.error, 400), event.event_id);
    }
  }
  return points.slice(0, 80);
}

function mergeInsights(points: PageKeyPoint[]): Insights {
  const pick = (kind: PageKeyPoint["kind"]) =>
    unique(points.filter((p) => p.kind === kind).map((p) => p.text)).slice(0, 20);
  return {
    decisions: pick("decision"),
    todos: pick("todo"),
    errors: pick("error"),
    files: pick("file"),
    commands: pick("command"),
    questions: pick("question"),
    facts: pick("fact"),
  };
}

export function pagesChecksum(pages: Page[]): string {
  return sha256(canonicalJson(pages));
}

function isPageCacheFresh(meta: SessionMeta, pages: Page[]): boolean {
  return (
    meta.pages_built_seq === meta.last_seq &&
    meta.pages_built_hash === meta.last_hash &&
    meta.pages_built_checksum === pagesChecksum(pages)
  );
}

const PAGE_KEY_POINT_KINDS = new Set<PageKeyPoint["kind"]>([
  "decision",
  "todo",
  "error",
  "file",
  "command",
  "fact",
  "question",
  "other",
]);

export function isPageRecord(value: unknown): value is Page {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const page = value as Record<string, unknown>;
  const strings = (key: string) =>
    Array.isArray(page[key]) && page[key].every((item) => typeof item === "string");
  const keyPoints =
    Array.isArray(page.key_points) &&
    page.key_points.every((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const point = item as Record<string, unknown>;
      return (
        typeof point.kind === "string" &&
        PAGE_KEY_POINT_KINDS.has(point.kind as PageKeyPoint["kind"]) &&
        typeof point.text === "string" &&
        Array.isArray(point.event_ids) &&
        point.event_ids.every((id) => typeof id === "string")
      );
    });
  const workTypes =
    page.work_types === undefined ||
    (Array.isArray(page.work_types) &&
      page.work_types.every(
        (item) => typeof item === "string" && WORK_TYPES.includes(item as WorkType),
      ));
  const workType =
    page.work_type === undefined ||
    (typeof page.work_type === "string" && WORK_TYPES.includes(page.work_type as WorkType));
  const workTypeConfidence =
    page.work_type_confidence === undefined ||
    (typeof page.work_type_confidence === "number" &&
      Number.isFinite(page.work_type_confidence) &&
      page.work_type_confidence >= 0 &&
      page.work_type_confidence <= 1);
  return (
    page.schema === 2 &&
    typeof page.id === "string" &&
    typeof page.session_id === "string" &&
    typeof page.workspace_id === "string" &&
    typeof page.title === "string" &&
    typeof page.summary === "string" &&
    typeof page.text === "string" &&
    typeof page.start_ts === "string" &&
    typeof page.end_ts === "string" &&
    strings("event_ids") &&
    strings("turn_ids") &&
    keyPoints &&
    strings("decisions") &&
    strings("open_loops") &&
    strings("entities") &&
    strings("files") &&
    strings("commands") &&
    strings("errors") &&
    typeof page.tokens === "number" && Number.isFinite(page.tokens) &&
    typeof page.importance === "number" && Number.isFinite(page.importance) &&
    (page.status === "active" || page.status === "stale" || page.status === "forgotten") &&
    typeof page.created_at === "string" &&
    workType &&
    workTypes &&
    workTypeConfidence
  );
}

export function ensurePagesForSession(
  config: FonsConfig,
  meta: SessionMeta,
  options: PageBuildOptions & { force?: boolean } = {},
): Page[] {
  assertRecordingEnabled(config);
  const pagesFile = sessionFile(config, meta.id, "pages.jsonl");
  const ledger = SessionLedger.openReadOnly(config, meta.id);
  const verification = ledger.verifyReadOnly({ checkMeta: false });
  if (!verification.ok) {
    throw new Error(
      `Session ${meta.id} failed ledger verification: ${verification.issues.slice(0, 3).join("; ")}`,
    );
  }
  const verifiedMeta = ledger.meta;
  if (!options.force && fs.existsSync(pagesFile)) {
    let existing: Page[] | null = null;
    try {
      const parsed = readJsonl<unknown>(pagesFile, { strict: true });
      if (parsed.every(isPageRecord)) existing = parsed;
    } catch {
      existing = null;
    }
    const fresh =
      existing !== null &&
      isPageCacheFresh(verifiedMeta, existing);
    if (existing && fresh && existing.every((page) => page.schema === 2 && isPageVisible(config, page))) return existing;
  }
  // Never resurrect events that a time-range forget has hidden.
  const visibleEvents = filterEvents(config, ledger.events);
  const builtFromSeq = verifiedMeta.last_seq;
  const builtFromHash = verifiedMeta.last_hash;
  const pages = buildPagesForSession(config, verifiedMeta, visibleEvents, options);
  ensureDir(path.dirname(pagesFile));
  writeJsonlAtomic(pagesFile, pages);
  ledger.updateMeta({
    pages_built_at: new Date().toISOString(),
    pages_built_seq: builtFromSeq,
    pages_built_hash: builtFromHash,
    pages_built_checksum: pagesChecksum(pages),
  });
  return pages;
}

export function loadAllPages(
  config: FonsConfig,
  options: { ensure?: boolean; sessionId?: string } = {},
): Page[] {
  const sessions = options.sessionId
    ? listSessions(config).filter((s) => s.id === options.sessionId)
    : listSessions(config);
  const pages: Page[] = [];
  for (const meta of sessions) {
    let sessionPages: Page[] = [];
    try {
      const file = sessionFile(config, meta.id, "pages.jsonl");
      if (options.ensure === false) {
        const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false });
        if (!ledger) continue;
        const parsed = readJsonl<unknown>(file, { strict: true });
        // Read-only callers must not repair or materialize derived pages. Serve
        // a cache only when its shape and build provenance match the ledger tip.
        if (parsed.every(isPageRecord) && isPageCacheFresh(ledger.meta, parsed)) {
          sessionPages = parsed;
        }
      } else {
        sessionPages = ensurePagesForSession(config, meta);
      }
    } catch {
      // A damaged or unverifiable session must not serve its cached pages.
    }
    pages.push(...sessionPages.filter((page) => isPageRecord(page) && isPageVisible(config, page)));
  }
  pages.sort((a, b) => Date.parse(b.start_ts) - Date.parse(a.start_ts));
  return pages;
}

export function getPage(
  config: FonsConfig,
  pageId: string,
  options: { ensure?: boolean } = {},
): Page | null {
  const pages = loadAllPages(config, { ensure: options.ensure ?? true });
  return pages.find((p) => p.id === pageId) ?? null;
}

export function listPagesForSession(
  config: FonsConfig,
  sessionId: string,
  options: { ensure?: boolean } = {},
): Page[] {
  return loadAllPages(config, { ensure: options.ensure ?? true, sessionId });
}

export function pageStats(
  config: FonsConfig,
  options: { ensure?: boolean } = {},
): Record<string, unknown> {
  const pages = loadAllPages(config, { ensure: options.ensure ?? false });
  const sessions = new Set(pages.map((p) => p.session_id));
  return {
    pages: pages.length,
    sessions: sessions.size,
    tokens: pages.reduce((sum, p) => sum + p.tokens, 0),
    decisions: pages.reduce((sum, p) => sum + p.decisions.length, 0),
    open_loops: pages.reduce((sum, p) => sum + p.open_loops.length, 0),
    files: unique(pages.flatMap((p) => p.files)).length,
  };
}

function payloadRecord(config: FonsConfig, event: FonsEvent): Record<string, unknown> {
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

function textField(config: FonsConfig, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  return previewValue(config, value, 20_000);
}

function previewValue(config: FonsConfig, value: unknown, maxChars: number): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return truncate(value.preview ?? resolveBlob(config, value), maxChars);
  if (typeof value === "string") return truncate(value, maxChars);
  try {
    return truncate(JSON.stringify(value), maxChars);
  } catch {
    return String(value);
  }
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function cosineSimilarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const va = termCounts(a);
  const vb = termCounts(b);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [term, count] of va) {
    na += count * count;
    const other = vb.get(term);
    if (other) dot += count * other;
  }
  for (const count of vb.values()) nb += count * count;
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function termCounts(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
}
