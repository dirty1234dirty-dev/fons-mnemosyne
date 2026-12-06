import fs from "node:fs";
import path from "node:path";
import type { SessionMeta, FonsConfig, FonsEvent } from "./types.js";
import { assertSessionMeta } from "./session-meta.js";
import { filterEvents } from "./visibility.js";
import { extractInsights, keywordTokens, normalizeFilePath } from "./insights.js";
import { assertBlobRef, isBlobRef } from "./blob.js";
import {
  canonicalJson,
  clip,
  estimateTokens,
  parseEndpoint,
  readJson,
  sha256,
  truncate,
  unique,
} from "./util.js";

export interface EvidenceItem {
  event_id: string;
  session_id: string;
  ts_utc: string;
  event_type: string;
  dedupe_key?: string;
  kind: "message" | "decision" | "file" | "error" | "tool" | "snapshot" | "other";
  text: string;
  excerpt: string;
  score: number;
  tokens: number;
  status: "current" | "historical" | "unresolved";
}

export interface RetiredClaim {
  event_id: string;
  text: string;
  files: string[];
}

export interface EvidenceConflict {
  topic: string;
  files: string[];
  current_event_id: string;
  historical_event_ids: string[];
  current_text: string;
  historical_texts: string[];
  historical_claims: RetiredClaim[];
  reason: "explicit-update";
}

export interface RetiredValueScope {
  value: string;
  files: string[];
}

export interface EvidenceBundle {
  query: string;
  markdown: string;
  tokens: number;
  budget: number;
  evidence: EvidenceItem[];
  conflicts: EvidenceConflict[];
  retired_values: string[];
  retired_value_scopes: RetiredValueScope[];
  retired_claims: RetiredClaim[];
  partially_retired_event_ids: string[];
  retrieved_event_ids: string[];
  citations: string[];
  warnings: string[];
}

export interface EvidenceOptions {
  budget?: number;
  limit?: number;
  sessionId?: string;
  from?: string;
  to?: string;
  expandQuery?: boolean;
  includeConflicts?: boolean;
}

export interface ClaimVerification {
  claim: string;
  supported: boolean;
  event_ids: string[];
  missing_terms: string[];
}

interface Claim {
  event_id: string;
  session_id: string;
  ts_utc: string;
  text: string;
  kind: "decision" | "fact";
  files: string[];
  terms: string[];
  explicitUpdate: boolean;
}

interface VerifiedSession {
  meta: SessionMeta;
  events: FonsEvent[];
  blobs: Map<string, string>;
}

interface EvidenceDoc {
  event: FonsEvent;
  blobs: Map<string, string>;
  text: string;
  title: string;
  summary: string;
  ts: string;
  sessionTitle: string;
  ordinal: number;
}

const QUERY_ALIASES: Record<string, string[]> = {
  auth: ["authentication", "login", "token"],
  db: ["database", "storage", "sqlite"],
  config: ["configuration", "settings"],
  error: ["failed", "failure", "exception"],
  failure: ["failed", "error"],
  fix: ["bug", "error", "failed"],
  test: ["spec", "coverage", "assert"],
  deploy: ["release", "production"],
  perf: ["performance", "latency"],
};

const UPDATE_CUES = [
  "switch",
  "switched",
  "instead",
  "replace",
  "replaces",
  "replaced",
  "supersede",
  "no longer",
  "改為",
  "改用",
  "取代",
  "不再",
  "切換",
];
const UPDATE_GENERIC_TERMS = new Set([
  "decision",
  "switch",
  "switched",
  "replace",
  "replaces",
  "replaced",
  "supersede",
  "superseded",
  "instead",
  "previous",
  "session",
  "value",
  "current",
  "currently",
  "from",
  "with",
  "use",
  "using",
]);

const NEGATION_RE = /\b(?:not|no|never|without|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't)\b|不|未|無|非/;
const HYPOTHETICAL_RE = /\b(?:might|maybe|perhaps|hypothetically|supposedly|question)\b|假設|或許|可能/;
const QUESTION_RE = /^(?:what|why|when|where|who|which|how|is|are|do|does|did|can|could|should|would)\b|什麼|為什麼|何時|是否|能不能/;
const HISTORICAL_CUE_RE = /\b(?:previously|formerly|historically|earlier|used to)\b|之前|以前|先前|歷史上/;
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

function hasHistoricalCue(value: string): boolean {
  const normalized = normalizeText(value).replace(
    /\b(?:is|are|was|were|be|been|being)\s+used\s+to\b/g,
    " ",
  );
  return HISTORICAL_CUE_RE.test(normalized);
}

const NEGATED_UPDATE_RE =
  /\b(?:not|never)\s+(?!only\b)(?:(?:ever|actually|really)\s+)?(?:to\s+)?(?:switch|switching|replace|replacing|supersede|superseding|use|using)\b|\b(?:do|does|did|wo|would|should|could|can|is|are|was|were|has|have|had)(?:n't|\s+not)\s+(?:ever\s+)?(?:to\s+)?(?:switch|switching|replace|replacing|supersede|superseding|use|using)\b|\b(?:avoid|avoided|prevent|prevented|reject|rejected|decline|declined)\s+(?:to\s+)?(?:switch|switching|replace|replacing)\b|\bno\s+(?:switch|replacement|change)\b|\binstead\s+of\s+(?:to\s+)?(?:switch|switching|replace|replacing|use|using)\b|(?:不要|不需|不必|不|未|勿|別|别)\s*(?:切換|改用|改為|改为|取代|替換|替换)/;
const NEGATED_REPLACEMENT_USE_RE =
  /\b(?:not|never|do(?:n't|\s+not)|does(?:n't|\s+not)|did(?:n't|\s+not)|wo(?:n't|\s+not)|would(?:n't|\s+not)|should(?:n't|\s+not)|could(?:n't|\s+not)|can(?:'t|\s+not)|cannot)\s+(?:to\s+)?(?:use|using)\b[^.;!?]*\binstead\s+of\b|\binstead\s+of\s+(?:to\s+)?(?:use|using)\b/;

function hasNegatedUpdateAction(value: string): boolean {
  const normalized = normalizeText(value);
  return NEGATED_UPDATE_RE.test(normalized) || NEGATED_REPLACEMENT_USE_RE.test(normalized);
}

function activeUpdateText(value: string): string {
  const clauses = normalizeText(value)
    .split(/(?<=[。！？；])\s*|(?<=[.!?])\s+|\s*[;；]\s*|\s+(?:but|however)\s+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  return clauses.filter((clause) => !hasNegatedUpdateAction(clause)).join("; ");
}

const FILE_STATE_INTENT_TERMS = new Set([
  "rebuild",
  "retrieve",
  "final",
  "latest",
  "current",
  "file",
  "state",
  "content",
  "contents",
  "session",
  "event",
]);

function evidenceKeywordTokens(text: string): string[] {
  return unique([...keywordTokens(text), ...(text.match(CJK_CHAR_RE) ?? [])]);
}

function wantsFileState(query: string): boolean {
  return /\b(?:(?:final|latest|current)\s+file(?:\s+(?:state|content|contents))?|file\s+(?:state|content|contents))\b|最後(?:的)?檔案|最終(?:的)?檔案|檔案內容/.test(
    query.toLowerCase(),
  );
}

export function buildEvidenceBundle(
  config: FonsConfig,
  query: string,
  options: EvidenceOptions = {},
): EvidenceBundle {
  const budget = options.budget ?? 1200;
  if (!Number.isFinite(budget) || budget < 128) {
    throw new Error("Evidence budget must be at least 128 tokens");
  }
  const requestedLimit = options.limit ?? 12;
  if (!Number.isFinite(requestedLimit)) throw new Error("Evidence limit must be finite");
  const limit = Math.max(1, Math.floor(requestedLimit));
  const fromMs = parseEvidenceTime(options.from, "from");
  const toMs = parseEvidenceTime(options.to, "to");
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("Evidence time range is reversed");
  }
  const warnings: string[] = [];
  const loaded = loadVerifiedSessions(config, options.sessionId, warnings);
  const docs = evidenceDocs(config, loaded, fromMs, toMs);
  const byId = new Map(docs.map((doc) => [doc.event.event_id, doc]));
  const primary = rankEvidenceDocs(docs, query).slice(0, Math.max(limit, 30));
  const expanded = options.expandQuery === false ? "" : expandQuery(query);
  const secondary =
    expanded && expanded !== query.toLowerCase()
      ? rankEvidenceDocs(docs, expanded).slice(0, Math.max(limit, 30))
      : [];
  const ranked = mergeEvidenceHits(primary, secondary, query).slice(0, limit);

  const candidates: EvidenceItem[] = ranked.map((hit) =>
    toEvidenceItem(hit.doc, hit.score, query),
  );
  const claims = options.includeConflicts === false
    ? []
    : loadClaims(config, loaded, fromMs, toMs);
  const sessionReference = query.toLowerCase().match(/\bsession\s+(\d+)\b/)?.[1];
  const conflictHits = sessionReference
    ? [...primary, ...secondary].filter((hit) =>
        new RegExp(`\\bsession\\s+${sessionReference}\\b`).test(
          hit.doc.sessionTitle.toLowerCase(),
        ),
      )
    : [...primary, ...secondary];
  const conflictCandidateIds = new Set(
    conflictHits.map((hit) => hit.doc.event.event_id),
  );
  const selectorKeys = new Set<string>();
  for (const match of query.matchAll(/(?:selectors?|selectors)=([A-Za-z0-9_:-]+(?:,[A-Za-z0-9_:-]+)*)/g)) {
    for (const key of match[1].split(",")) selectorKeys.add(key);
  }
  const selectedEventIds = new Set(
    ranked
      .filter((hit) => hit.doc.event.dedupe_key && selectorKeys.has(hit.doc.event.dedupe_key))
      .map((hit) => hit.doc.event.event_id),
  );
  const conflictTerms = new Set(evidenceKeywordTokens(`${query} ${expanded}`));
  const referenceSessionIds = sessionReference
    ? new Set(
        [...loaded.values()]
          .filter((session) =>
            new RegExp(`\\bsession\\s+${sessionReference}\\b`).test(
              session.meta.title.toLowerCase(),
            ),
          )
          .map((session) => session.meta.id),
      )
    : undefined;
  const relevantUpdateIds = claims
    .filter(
      (claim) =>
        claim.explicitUpdate &&
        (!referenceSessionIds || referenceSessionIds.has(claim.session_id)) &&
        claim.terms.some((term) => conflictTerms.has(term)),
    )
    .map((claim) => claim.event_id);
  const conflictPool = selectedEventIds.size
    ? selectedEventIds
    : new Set([...conflictCandidateIds, ...relevantUpdateIds]);
  const conflicts = options.includeConflicts === false
    ? []
    : detectConflicts(claims, conflictPool);
  const conflictEventIds = new Set(
    conflicts.flatMap((conflict) => [conflict.current_event_id, ...conflict.historical_event_ids]),
  );
  for (const eventId of conflictEventIds) {
    if (candidates.some((item) => item.event_id === eventId)) continue;
    const doc = byId.get(eventId);
    if (doc) candidates.push(toEvidenceItem(doc, 0.2, query));
  }

  const retiredClaims = uniqueRetiredClaims(
    conflicts.flatMap((conflict) => conflict.historical_claims),
  );
  const claimCounts = new Map<string, number>();
  const retiredCounts = new Map<string, number>();
  for (const claim of claims) {
    claimCounts.set(claim.event_id, (claimCounts.get(claim.event_id) ?? 0) + 1);
  }
  for (const claim of retiredClaims) {
    retiredCounts.set(claim.event_id, (retiredCounts.get(claim.event_id) ?? 0) + 1);
  }
  const partiallyRetiredEventIds = [...claimCounts.entries()]
    .filter(([eventId, count]) => {
      const retired = retiredCounts.get(eventId) ?? 0;
      return retired > 0 && retired < count;
    })
    .map(([eventId]) => eventId);
  const partiallyRetiredIds = new Set(partiallyRetiredEventIds);
  const currentIds = new Set(conflicts.map((conflict) => conflict.current_event_id));
  for (const item of candidates) {
    const claimCount = claimCounts.get(item.event_id) ?? 0;
    const retiredCount = retiredCounts.get(item.event_id) ?? 0;
    item.status = claimCount > 0 && retiredCount === claimCount
      ? "historical"
      : currentIds.has(item.event_id) || partiallyRetiredIds.has(item.event_id)
        ? "current"
        : "unresolved";
    if (conflictEventIds.has(item.event_id)) item.score += 1;
  }
  candidates.sort(
    (a, b) => b.score - a.score || Date.parse(b.ts_utc) - Date.parse(a.ts_utc),
  );

  const boundedConflicts = conflicts.slice(-8).map((conflict) => ({
    ...conflict,
    current_text: clip(conflict.current_text, 700),
    historical_texts: conflict.historical_texts.map((text) => clip(text, 700)),
  }));
  const rendered = renderEvidenceMarkdown(query, candidates, boundedConflicts, budget, selectorKeys);
  const retiredScopes = new Map<string, RetiredValueScope>();
  for (const conflict of conflicts) {
    for (const scope of retirementScopesForConflict(conflict)) {
      const key = `${scope.value}\u0000${scope.files.join("\u0000")}`;
      retiredScopes.set(key, scope);
    }
  }
  const retiredValues = unique([...retiredScopes.values()].map((scope) => scope.value));
  return {
    query,
    markdown: rendered.markdown,
    tokens: rendered.tokens,
    budget,
    evidence: rendered.items,
    conflicts: rendered.conflicts,
    retired_values: retiredValues,
    retired_value_scopes: [...retiredScopes.values()],
    retired_claims: retiredClaims,
    partially_retired_event_ids: partiallyRetiredEventIds,
    retrieved_event_ids: unique(candidates.map((item) => item.event_id)),
    citations: unique([
      ...rendered.items.map((item) => item.event_id),
      ...rendered.conflicts.flatMap((conflict) => [
        conflict.current_event_id,
        ...conflict.historical_event_ids,
      ]),
    ]),
    warnings,
  };
}

export function verifyEvidenceClaims(
  bundle: EvidenceBundle,
  claims: string[],
): ClaimVerification[] {
  const partiallyRetiredIds = new Set(bundle.partially_retired_event_ids);
  const retiredClaimKeys = new Set(
    bundle.retired_claims.map((claim) => claimIdentity(claim.event_id, claim.text)),
  );
  const statusById = new Map<string, EvidenceItem["status"]>(
    bundle.evidence.map((item) => [item.event_id, item.status]),
  );
  for (const conflict of bundle.conflicts) {
    for (const id of conflict.historical_event_ids) {
      if (!statusById.has(id)) {
        statusById.set(id, partiallyRetiredIds.has(id) ? "current" : "historical");
      }
    }
  }
  for (const conflict of bundle.conflicts) {
    if (statusById.get(conflict.current_event_id) !== "historical") {
      statusById.set(conflict.current_event_id, "current");
    }
  }
  const sources = [
    ...bundle.evidence.map((item) => ({
      event_id: item.event_id,
      event_type: item.event_type,
      text: item.text,
      status: item.status,
    })),
    ...bundle.conflicts.flatMap((conflict) => [
      {
        event_id: conflict.current_event_id,
        event_type: "message",
        text: conflict.current_text,
        status: statusById.get(conflict.current_event_id) ?? "current" as const,
      },
      ...conflict.historical_event_ids.map((id, index) => ({
        event_id: id,
        event_type: "message",
        text: conflict.historical_texts[index] ?? "",
        status: statusById.get(id) ?? "historical" as const,
      })),
    ]),
  ];
  const retiredScopes = bundle.retired_value_scopes;
  const sourceTerms = new Set(sources.flatMap((source) => orderedClaimTerms(source.text)));
  return claims.map((claim) => {
    const clauses = splitClauses(claim);
    const missing = new Set<string>();
    const supporting = new Set<string>();
    let evaluated = 0;
    let allSupported = true;
    for (const clause of clauses) {
      const normalized = normalizeText(clause);
      const claimFiles = evidenceFiles(normalized);
      const claimTerms = orderedClaimTerms(normalized).filter(
        (term) => term.length >= 2 || CJK_RE.test(term),
      );
      if (!normalized) continue;
      if (!claimTerms.length || HYPOTHETICAL_RE.test(normalized) || QUESTION_RE.test(normalized)) {
        allSupported = false;
        continue;
      }
      evaluated++;
      const matches = sources.filter((source) => {
        if (source.status === "historical" && !hasHistoricalCue(normalized)) return false;
        return splitClauses(source.text).some((sourceClause) => {
          const retired = retiredClaimKeys.has(claimIdentity(source.event_id, sourceClause));
          if (retired && !hasHistoricalCue(normalized)) return false;
          return sourceClauseSupports(
            normalized,
            claimTerms,
            source,
            sourceClause,
            claimFiles,
            retiredScopes,
            source.status === "historical" || retired,
          );
        });
      });
      if (matches.length) {
        for (const match of matches) supporting.add(match.event_id);
      } else {
        allSupported = false;
        for (const term of claimTerms) {
          if (!sourceTerms.has(term)) {
            missing.add(term);
          }
        }
      }
    }
    const supported = evaluated > 0 && allSupported;
    return {
      claim,
      supported,
      event_ids: supported ? [...supporting] : [],
      missing_terms: [...missing],
    };
  });
}

export function expandQuery(query: string): string {
  const terms: string[] = [];
  for (const match of query.matchAll(/[A-Za-z0-9_][A-Za-z0-9_.-]{1,80}/g)) {
    const raw = match[0];
    terms.push(raw);
    const split = raw
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[._/-]+/)
      .filter(Boolean);
    terms.push(...split);
  }
  for (const term of query.toLowerCase().split(/[^a-z0-9_]+/)) {
    if (!term) continue;
    terms.push(term, ...(QUERY_ALIASES[term] ?? []));
  }
  return unique(terms).join(" ");
}

function parseEvidenceTime(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = parseEndpoint(value, name === "from" ? "start" : "end");
  if (!parsed) throw new Error(`Invalid evidence ${name} time`);
  return parsed.getTime();
}

function loadVerifiedSessions(
  config: FonsConfig,
  sessionId: string | undefined,
  warnings: string[],
): Map<string, VerifiedSession> {
  const loaded = new Map<string, VerifiedSession>();
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(config.paths.sessions);
  } catch {
    return loaded;
  }
  for (const entry of entries) {
    if (sessionId && entry !== sessionId) continue;
    const metaFile = path.join(config.paths.sessions, entry, "meta.json");
    if (!fs.existsSync(metaFile)) continue;
    try {
      const snapshot = readVerifiedSession(config, entry);
      loaded.set(entry, snapshot);
    } catch (error) {
      warnings.push(`Skipped unverifiable session ${entry}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return loaded;
}

function readVerifiedSession(config: FonsConfig, sessionId: string): VerifiedSession {
  const dir = path.join(config.paths.sessions, sessionId);
  const meta = readJson<unknown>(path.join(dir, "meta.json"), null);
  assertSessionMeta(meta, sessionId);
  const raw = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
  const events: FonsEvent[] = [];
  const issues: string[] = [];
  let prevHash = "";
  let expectedSeq = 1;
  const seenIds = new Set<string>();
  const seenDedupe = new Set<string>();
  const blobRefs = new Map<string, Extract<FonsEvent["payload"], { kind: "blob" }>>();
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    let event: FonsEvent;
    try {
      event = JSON.parse(line) as FonsEvent;
    } catch {
      issues.push(`invalid JSON at line ${index + 1}`);
      continue;
    }
    if (!event || typeof event !== "object" || event.session_id !== sessionId) {
      issues.push(`invalid event at line ${index + 1}`);
      continue;
    }
    if (event.seq !== expectedSeq) issues.push(`seq gap at ${event.event_id}`);
    if (event.prev_hash !== prevHash) issues.push(`hash chain break at ${event.event_id}`);
    const withoutHash = { ...event, hash: undefined };
    if (event.hash !== sha256(canonicalJson(withoutHash))) {
      issues.push(`hash mismatch at ${event.event_id}`);
    }
    if (seenIds.has(event.event_id)) issues.push(`duplicate event id ${event.event_id}`);
    if (event.dedupe_key && seenDedupe.has(event.dedupe_key)) {
      issues.push(`duplicate dedupe key ${event.dedupe_key}`);
    }
    seenIds.add(event.event_id);
    if (event.dedupe_key) seenDedupe.add(event.dedupe_key);
    collectBlobRefs(event.payload, blobRefs);
    events.push(event);
    prevHash = event.hash;
    expectedSeq = event.seq + 1;
  }
  if (events.length !== meta.event_count) issues.push("metadata event count does not match ledger");
  const last = events[events.length - 1];
  if ((last?.seq ?? 0) !== meta.last_seq) issues.push("metadata sequence does not match ledger tip");
  if ((last?.hash ?? "") !== meta.last_hash) issues.push("metadata hash does not match ledger tip");
  if (issues.length) throw new Error(issues.slice(0, 4).join("; "));

  const blobs = new Map<string, string>();
  for (const ref of blobRefs.values()) {
    assertBlobRef(ref);
    const file = path.join(config.paths.blobs, `${ref.id}.txt`);
    const bytes = fs.readFileSync(file);
    const hash = sha256(bytes);
    if (hash !== ref.sha256 || bytes.length !== ref.bytes) {
      throw new Error(`blob integrity mismatch ${ref.id}`);
    }
    blobs.set(ref.id, bytes.toString("utf8"));
  }
  return { meta, events, blobs };
}

function collectBlobRefs(
  value: FonsEvent["payload"],
  refs: Map<string, Extract<FonsEvent["payload"], { kind: "blob" }>>,
): void {
  if (isBlobRef(value)) {
    refs.set(value.id, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectBlobRefs(item, refs);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectBlobRefs(item, refs);
  }
}

function evidenceDocs(
  config: FonsConfig,
  loaded: Map<string, VerifiedSession>,
  fromMs?: number,
  toMs?: number,
): EvidenceDoc[] {
  const docs: EvidenceDoc[] = [];
  for (const session of loaded.values()) {
    const ordinals = new Map<string, number>();
    let ordinal = 0;
    for (const event of session.events) {
      if (!isEvidenceEvent(event)) continue;
      ordinal++;
      ordinals.set(event.event_id, ordinal);
    }
    for (const event of filterEvents(config, session.events)) {
      if (!isEvidenceEvent(event)) continue;
      const ts = Date.parse(event.ts_utc);
      if (fromMs !== undefined && ts < fromMs) continue;
      if (toMs !== undefined && ts > toMs) continue;
      const text = eventEvidenceText(event, session.blobs);
      if (!text.trim()) continue;
      docs.push({
        event,
        blobs: session.blobs,
        text,
        title: event.type,
        summary: truncate(text, 300),
        ts: event.ts_utc,
        sessionTitle: session.meta.title,
        ordinal: ordinals.get(event.event_id) ?? 0,
      });
    }
  }
  return docs;
}

function searchableDocText(doc: EvidenceDoc): string {
  return doc.event.dedupe_key ? `${doc.event.dedupe_key}\n${doc.text}` : doc.text;
}

function rankEvidenceDocs(docs: EvidenceDoc[], query: string): Array<{ doc: EvidenceDoc; score: number }> {
  const fileStateIntent = wantsFileState(query);
  const rawTokens = unique(evidenceKeywordTokens(query));
  const specificTokens = fileStateIntent
    ? rawTokens.filter((token) => !FILE_STATE_INTENT_TERMS.has(token))
    : rawTokens;
  const qTokens = specificTokens.length ? specificTokens : rawTokens;
  if (!qTokens.length) return [];
  const tokenized = docs.map((doc) => ({
    doc,
    text: searchableDocText(doc),
    tokens: evidenceKeywordTokens(searchableDocText(doc)),
  }));
  const df = new Map<string, number>();
  for (const { tokens } of tokenized) {
    for (const token of new Set(tokens)) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const avgdl = tokenized.reduce((sum, item) => sum + item.tokens.length, 0) / Math.max(1, tokenized.length);
  const n = docs.length;
  const queryLower = query.toLowerCase();
  const sessionReference = queryLower.match(/\bsession\s+(\d+)\b/)?.[1];
  const eventReference = queryLower.match(/\bevent\s+(\d+)\b/)?.[1];
  const results: Array<{ doc: EvidenceDoc; score: number }> = [];
  for (const { doc, text, tokens } of tokenized) {
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    let score = 0;
    for (const token of qTokens) {
      const freq = tf.get(token) ?? 0;
      if (!freq) continue;
      const containing = df.get(token) ?? 0;
      const idf = Math.log(1 + (n - containing + 0.5) / (containing + 0.5));
      score += idf * ((freq * 2.5) / (freq + 1.5 * (0.25 + 0.75 * (tokens.length / Math.max(1, avgdl)))));
    }
    if (doc.title.toLowerCase().includes(queryLower)) score += 1.2;
    if (doc.summary.toLowerCase().includes(queryLower)) score += 0.4;
    if (queryLower.length >= 4 && text.toLowerCase().includes(queryLower)) score += 2;
    if (sessionReference
      && new RegExp(`\\bsession\\s+${sessionReference}\\b`).test(doc.sessionTitle.toLowerCase())) {
      score += 3;
      if (eventReference) {
        score += 6;
        if (doc.ordinal === Number(eventReference)) score += 12;
      }
    }
    if (fileStateIntent && doc.event.type === "file.changed" && score > 0) score += 4;
    if (fileStateIntent && score === 0 && (doc.event.type === "file.changed" || doc.event.type === "file.edit")) {
      score = 0.01;
    }
    if (score > 0) results.push({ doc, score });
  }
  const ranked = results.sort(
    (a, b) => b.score - a.score || Date.parse(b.doc.ts) - Date.parse(a.doc.ts),
  );
  if (!fileStateIntent || /\bselectors?=/.test(queryLower)) return ranked;
  const latestByFile = new Map<string, (typeof ranked)[number]>();
  for (const hit of ranked) {
    if (hit.doc.event.type !== "file.changed" && hit.doc.event.type !== "file.edit") continue;
    const payload = verifiedPayloadRecord(hit.doc.event.payload, hit.doc.blobs);
    const file = typeof payload.path === "string" && payload.path
      ? canonicalMemoryPath(payload.path)
      : hit.doc.event.event_id;
    const existing = latestByFile.get(file);
    const newer =
      !existing ||
      Date.parse(hit.doc.ts) > Date.parse(existing.doc.ts) ||
      (Date.parse(hit.doc.ts) === Date.parse(existing.doc.ts) &&
        hit.doc.event.seq > existing.doc.event.seq);
    if (newer) latestByFile.set(file, hit);
  }
  return [...latestByFile.values()].sort(
    (a, b) => b.score - a.score || Date.parse(b.doc.ts) - Date.parse(a.doc.ts),
  );
}

function mergeEvidenceHits(
  primary: Array<{ doc: EvidenceDoc; score: number }>,
  secondary: Array<{ doc: EvidenceDoc; score: number }>,
  query: string,
): Array<{ doc: EvidenceDoc; score: number }> {
  const merged = new Map<string, { doc: EvidenceDoc; score: number }>();
  for (const hit of primary) merged.set(hit.doc.event.event_id, hit);
  const originalTerms = unique(evidenceKeywordTokens(query)).filter(
    (term) => term.length >= 2 || CJK_RE.test(term),
  );
  for (const hit of secondary) {
    const id = hit.doc.event.event_id;
    const lower = searchableDocText(hit.doc).toLowerCase();
    if (!originalTerms.some((term) => lower.includes(term))) continue;
    const existing = merged.get(id);
    if (!existing) merged.set(id, { ...hit, score: hit.score * 0.85 });
    else existing.score = Math.max(existing.score, hit.score * 0.85);
  }
  return [...merged.values()].sort((a, b) => {
    const aPrimary = primary.some((hit) => hit.doc.event.event_id === a.doc.event.event_id);
    const bPrimary = primary.some((hit) => hit.doc.event.event_id === b.doc.event.event_id);
    if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
    return b.score - a.score;
  });
}

function loadClaims(
  config: FonsConfig,
  loaded: Map<string, VerifiedSession>,
  fromMs?: number,
  toMs?: number,
): Claim[] {
  const claims: Claim[] = [];
  const sessions = [...loaded.values()].sort(
    (a, b) =>
      Date.parse(a.meta.started_at) - Date.parse(b.meta.started_at) ||
      a.meta.id.localeCompare(b.meta.id),
  );
  for (const session of sessions) {
    for (const event of filterEvents(config, session.events)) {
      if (event.type !== "user.message" && event.type !== "assistant.message") continue;
      const eventMs = Date.parse(event.ts_utc);
      if (fromMs !== undefined && eventMs < fromMs) continue;
      if (toMs !== undefined && eventMs > toMs) continue;
      const text = eventEvidenceText(event, session.blobs);
      const insights = extractInsights(text, text.length, { allClaims: true });
      const claimLines = unique([...insights.decisions, ...insights.facts]).sort(
        (left, right) => {
          const leftIndex = text.indexOf(left);
          const rightIndex = text.indexOf(right);
          return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) -
            (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
        },
      );
      for (const line of claimLines) {
        const lower = line.toLowerCase();
        const lineFiles = filesForLine(line, insights.files);
        claims.push({
          event_id: event.event_id,
          session_id: event.session_id,
          ts_utc: event.ts_utc,
          text: line,
          kind: insights.decisions.includes(line) ? "decision" : "fact",
          files: lineFiles,
          terms: unique(evidenceKeywordTokens(lower)).filter(
            (term) => term.length >= 3 || CJK_RE.test(term),
          ),
          explicitUpdate: UPDATE_CUES.some((cue) => activeUpdateText(lower).includes(cue)),
        });
      }
    }
  }
  return claims.sort((a, b) => Date.parse(a.ts_utc) - Date.parse(b.ts_utc));
}

function filesForLine(line: string, allFiles: string[]): string[] {
  const lower = line.toLowerCase();
  const direct = allFiles
    .filter(
      (file) =>
        lower.includes(file.toLowerCase()) || lower.includes(normalizeFilePath(file)),
    )
    .map(normalizeFilePath);
  return unique(direct);
}

function detectConflicts(claims: Claim[], candidateIds: Set<string>): EvidenceConflict[] {
  const conflicts: EvidenceConflict[] = [];
  const seenConflicts = new Set<string>();
  for (let i = 0; i < claims.length; i++) {
    const current = claims[i];
    if (!candidateIds.has(current.event_id) || !current.explicitUpdate) continue;
    const historical = claims
      .filter((claim, index) => {
        const sameEvent = claim.event_id === current.event_id;
        if (sameEvent && index >= i) return false;
        if (index >= i) {
          const relation = updateRelationTerms(current.text);
          const explicitOldMatch =
            relation.before.size > 0 &&
            claim.terms.some((term) => relation.before.has(term));
          if (!explicitOldMatch) return false;
        }
        return supersedes(claim, current, sameEvent);
      })
      .slice(-3);
    if (!historical.length) continue;
    const historicalIds = unique(historical.map((claim) => claim.event_id));
    const conflictKey = `${current.event_id}\u0000${current.text}\u0000${historicalIds.join("\u0000")}`;
    if (seenConflicts.has(conflictKey)) continue;
    seenConflicts.add(conflictKey);
    conflicts.push({
      topic: current.files[0] ?? current.terms.slice(0, 3).join(" "),
      files: uniqueFiles(current.files),
      current_event_id: current.event_id,
      historical_event_ids: historicalIds,
      current_text: current.text,
      historical_texts: historicalIds.map(
        (id) => historical.find((claim) => claim.event_id === id)?.text ?? "",
      ),
      historical_claims: historical.map((claim) => ({
        event_id: claim.event_id,
        text: claim.text,
        files: uniqueFiles(claim.files),
      })),
      reason: "explicit-update",
    });
  }
  return conflicts;
}

function claimIdentity(eventId: string, text: string): string {
  return `${eventId}\u0000${normalizeClaimText(text)}`;
}

function normalizeClaimText(value: string): string {
  return normalizeText(value)
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^#+\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/[，,；;。.!?！？]+$/, "")
    .trim();
}

function uniqueRetiredClaims(claims: RetiredClaim[]): RetiredClaim[] {
  const out = new Map<string, RetiredClaim>();
  for (const claim of claims) {
    const key = claimIdentity(claim.event_id, claim.text);
    if (!out.has(key)) out.set(key, { ...claim, files: uniqueFiles(claim.files) });
  }
  return [...out.values()];
}

function retirementScopesForConflict(conflict: EvidenceConflict): RetiredValueScope[] {
  return retirementScopesForText(conflict.current_text, conflict.files);
}

function retirementScopesForText(source: string, fallbackFiles: string[]): RetiredValueScope[] {
  const allFiles = uniqueFiles(fallbackFiles);
  const scopesFor = (source: string, fallbackFiles: string[]): RetiredValueScope[] => {
    const values = [...updateRelationTerms(source).before].filter(
      (value) => !fallbackFiles.some((file) => sameMemoryFile(file, value)),
    );
    if (!values.length) return [];
    const explicitFiles = uniqueFiles(evidenceFiles(source));
    const files = explicitFiles.length
      ? explicitFiles
      : fallbackFiles.length === 1
        ? fallbackFiles
        : [];
    if (values.length > 1 && files.length > 1 && values.length !== files.length) {
      return values.map((value) => ({ value, files: [] }));
    }
    return values.map((value, index) => ({
      value,
      files: values.length === files.length ? [files[index]] : [...files],
    }));
  };
  const scopes = splitRetirementClauses(source)
    .flatMap((clause) => scopesFor(clause, allFiles));
  return scopes.length ? scopes : scopesFor(source, allFiles);
}

function splitRetirementClauses(value: string): string[] {
  const updateStart =
    "(?:switch|switched|replace|replaces|supersede(?:d)?|instead|no longer|不再|改用|改為|改为|取代)";
  const repeatedUpdate = new RegExp(
    `(?:,\\s*|\\s+(?:and|then)\\s+)(?=(?:and\\s+)?${updateStart}(?:\\b|(?=[\\u3400-\\u9fff])))`,
    "i",
  );
  return splitClauses(value)
    .flatMap((clause) => clause.split(repeatedUpdate))
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function supersedes(previous: Claim, current: Claim, allowSameEvent = false): boolean {
  if (!allowSameEvent && previous.event_id === current.event_id) return false;
  const relation = updateRelationTerms(current.text);
  const explicitOldMatch = retirementScopesForText(current.text, current.files).some(
    (scope) =>
      previous.terms.some((term) => scope.value === term) &&
      fileScopesOverlap(previous.files, scope.files),
  );
  const sharedFile = filePathsOverlap(previous.files, current.files);
  if (previous.files.length && current.files.length && !sharedFile) return false;
  if (allowSameEvent && explicitOldMatch) return true;
  const unscopedExplicitMatch =
    explicitOldMatch && (previous.files.length === 0 || current.files.length === 0);
  if (!relatedClaims(previous, current) && !unscopedExplicitMatch) return false;
  if (explicitOldMatch) return true;
  const valuePattern = /\bv\d+s\d+_[a-z0-9]+\b/g;
  const previousValues: string[] = previous.text.toLowerCase().match(valuePattern) ?? [];
  const currentValues: string[] = current.text.toLowerCase().match(valuePattern) ?? [];
  if (previousValues.length && currentValues.length) {
    return previousValues.some((value) => !currentValues.includes(value));
  }
  if (relation.before.size) return false;
  if (previous.session_id === current.session_id) return false;
  const sharedTerms = previous.terms.filter((term) => current.terms.includes(term));
  const referencesPrevious = /\b(?:previous|former|prior|old|retired)\b|之前|以前|先前|舊/.test(
    current.text.toLowerCase(),
  );
  return referencesPrevious && sharedTerms.length >= 2;
}

function updateRelationTerms(source: string): { before: Set<string>; after: Set<string> } {
  const lower = activeUpdateText(source);
  if (!lower) return { before: new Set(), after: new Set() };
  let before = "";
  let after = "";
  const parallelSwitchPairs = [...lower.matchAll(
    /\bfrom\s+(.+?)\s+to\s+(.+?)(?=\s+and\s+(?:(?:switch|switched)\s+)?(?:"[^"]+"|'[^']+'|[^\s]+)\s+from\b|$)/g,
  )];
  const switchToFrom = lower.match(/\b(?:switch|switched)\b\s+to\s+(.+?)\s+from\s+(.+)/);
  const switchTopicFrom = lower.match(/\b(?:switch|switched)\b\s+(.+?)\s+from\s+(.+?)\s+to\s+(.+)/);
  const switchFrom = lower.match(/\b(?:switch|switched)\b\s+from\s+(.+?)\s+to\s+(.+)/);
  const switchTo = lower.match(/\b(?:switch|switched)\b\s+(.+?)\s+to\s+(.+)/);
  const passiveReplace = lower.match(/\b(.+?)\s+(?:was|were|is|has been|had been)\s+replaced\s+(?:with|by)\s+(.+)/);
  const replace = lower.match(/\b(?:replace|replaced)\b\s+(.+?)\s+with\s+(.+)/);
  const subjectReplace = lower.match(/\b(.+?)\s+(?:replaces|replaced)\s+(.+)/);
  const supersede = lower.match(/\b(?:supersede|superseded)\b\s+(.+)/);
  const leadingInstead = lower.match(/^instead\s+of\s+(.+?)(?:[,;]\s*(?:(?:use|using)\s+)?(.+))?$/);
  const instead = lower.match(/(.+?)\s+instead\s+of\s+(.+)/);
  const noLongerEnglish = lower.match(/\bno longer\s+(?:use|using)\s+(.+?)(?:[,;]\s*(?:use|using)\s+(.+))?$/);
  const noLongerPassive = lower.match(/\b(.+?)\s+(?:is|are|was|were)\s+no longer (?:used|supported|maintained)(?:[,;]\s*(?:use|using)\s+(.+))?(?:\s+(?:for|in|on|at|as)\b.*)?$/);
  const noLonger = lower.match(/不再(?:使用|採用|采用|用)?\s*(.+?)[，,；;]\s*(?:改用|改為|改为)\s*(.+)/);
  const chineseReplace = lower.match(/(.+?)\s*取代\s*(.+)/);
  const chineseFrom = lower.match(/從\s*(.+?)\s*(?:改為|改为)\s*(.+)/);
  const changedTo = lower.match(/(?:改用|改為|改为)\s*(.+)/);
  if (parallelSwitchPairs.length > 1 && /\b(?:switch|switched)\b/.test(lower)) {
    before = parallelSwitchPairs.map((match) => match[1]).join(" and ");
    after = parallelSwitchPairs.map((match) => match[2]).join(" and ");
  } else if (switchToFrom) {
    before = switchToFrom[2];
    after = switchToFrom[1];
  } else if (switchTopicFrom) {
    before = switchTopicFrom[2];
    after = switchTopicFrom[3];
  } else if (switchFrom) {
    before = switchFrom[1];
    after = switchFrom[2];
  } else if (passiveReplace) {
    before = passiveReplace[1];
    after = passiveReplace[2];
  } else if (replace) {
    before = replace[1];
    after = replace[2];
  } else if (subjectReplace) {
    before = subjectReplace[2];
    after = subjectReplace[1];
  } else if (supersede) {
    before = supersede[1];
  } else if (leadingInstead) {
    before = leadingInstead[1];
    after = leadingInstead[2] ?? "";
  } else if (instead) {
    before = instead[2];
    after = instead[1];
  } else if (noLongerEnglish) {
    before = noLongerEnglish[1];
    after = noLongerEnglish[2] ?? "";
  } else if (noLongerPassive) {
    before = noLongerPassive[1];
    after = noLongerPassive[2] ?? "";
  } else if (noLonger) {
    before = noLonger[1];
    after = noLonger[2];
  } else if (chineseReplace) {
    before = chineseReplace[2];
    after = chineseReplace[1];
  } else if (chineseFrom) {
    before = chineseFrom[1];
    after = chineseFrom[2];
  } else if (switchTo) {
    before = switchTo[1];
    after = switchTo[2];
  } else if (changedTo) {
    after = changedTo[1];
  }
  const terms = (value: string): Set<string> => {
    const segment = value.split(
      /\b(?:for|in|on|at|as|when|effective|where)\b|作為|作为|用來|用来|位於|位于|[，,；;]/,
    )[0];
    return new Set(keywordTokens(segment).filter((term) => !UPDATE_GENERIC_TERMS.has(term)));
  };
  return { before: terms(before), after: terms(after) };
}

function relatedClaims(a: Claim, b: Claim): boolean {
  if (a.event_id === b.event_id) return false;
  const sharedFile = filePathsOverlap(a.files, b.files);
  if (a.files.length && b.files.length && !sharedFile) return false;
  const sharedTerms = a.terms.filter((term) => b.terms.includes(term));
  const threshold = a.files.length === 0 && b.files.length === 0 ? 2 : 3;
  return sharedFile || sharedTerms.length >= threshold;
}

function toEvidenceItem(doc: EvidenceDoc, score: number, query: string): EvidenceItem {
  const excerpt = makeExcerpt(doc.text, query);
  const text = makeExcerpt(doc.text, query, true);
  return {
    event_id: doc.event.event_id,
    session_id: doc.event.session_id,
    ts_utc: doc.event.ts_utc,
    event_type: doc.event.type,
    dedupe_key: doc.event.dedupe_key,
    kind: evidenceKind(doc.event),
    text,
    excerpt,
    score,
    tokens: estimateTokens(excerpt),
    status: "unresolved",
  };
}

function eventEvidenceText(event: FonsEvent, blobs: Map<string, string>): string {
  const payload = verifiedPayloadRecord(event.payload, blobs);
  if (event.type === "file.edit") {
    return `File ${textValue(payload.path)}\n${textValue(payload.diff)}`;
  }
  if (event.type === "file.changed") {
    return `File ${textValue(payload.path)}\n${textValue(payload.content)}`;
  }
  if (event.type === "tool.call" || event.type === "tool.result" || event.type === "tool.error") {
    return `${textValue(payload.tool)} ${textValue(payload.input ?? payload.output ?? payload.error ?? payload.message)}`;
  }
  if (event.type === "checkpoint") {
    return `${textValue(payload.note)}\n${textValue(payload.summary)}`;
  }
  if (event.type === "code.snapshot") {
    return `${textValue(payload.commit)} ${textValue(payload.files)}`;
  }
  return textValue(payload.text ?? payload.note ?? payload.message ?? payload.error ?? payload);
}

function verifiedPayloadRecord(
  payload: FonsEvent["payload"],
  blobs: Map<string, string>,
): Record<string, unknown> {
  const resolved = verifiedValue(payload, blobs);
  if (resolved && typeof resolved === "object" && !Array.isArray(resolved)) {
    return resolved as Record<string, unknown>;
  }
  if (typeof resolved === "string") {
    try {
      const parsed = JSON.parse(resolved) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { text: resolved };
    }
    return { text: resolved };
  }
  return { text: resolved };
}

function verifiedValue(value: FonsEvent["payload"], blobs: Map<string, string>): unknown {
  if (isBlobRef(value)) return blobs.get(value.id) ?? "";
  if (Array.isArray(value)) return value.map((item) => verifiedValue(item, blobs));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, verifiedValue(item, blobs)]),
    );
  }
  return value;
}

function isEvidenceEvent(event: FonsEvent): boolean {
  return (
    event.type !== "session.start" &&
    event.type !== "session.end" &&
    event.type !== "session.status" &&
    event.type !== "heartbeat"
  );
}

function evidenceKind(event: FonsEvent): EvidenceItem["kind"] {
  if (event.type === "file.edit" || event.type === "file.changed") return "file";
  if (event.type === "tool.call" || event.type === "tool.result") return "tool";
  if (event.type === "tool.error" || event.type === "error") return "error";
  if (event.type === "code.snapshot") return "snapshot";
  if (event.type === "user.message" || event.type === "assistant.message") return "message";
  return "other";
}

function renderEvidenceMarkdown(
  query: string,
  items: EvidenceItem[],
  conflicts: EvidenceConflict[],
  budget: number,
  selectorKeys: Set<string>,
): { markdown: string; tokens: number; items: EvidenceItem[]; conflicts: EvidenceConflict[] } {
  const buildHeader = (queryText: string): string =>
    [
      "# Evidence-gated context",
      "",
      `Query: ${queryText}`,
      "Use only claims supported by the cited event IDs. Historical decisions are not current truth.",
    ].join("\n");
  let headerQuery = clip(query.replace(/\s+/g, " ").trim(), 240);
  let header = buildHeader(headerQuery);
  while (headerQuery.length > 1 && estimateTokens(header) > budget) {
    headerQuery = headerQuery.slice(0, Math.floor(headerQuery.length / 2));
    header = buildHeader(headerQuery);
  }
  if (estimateTokens(header) > budget) header = "# Evidence-gated context";
  const blocks = [header];
  const included: EvidenceItem[] = [];
  const includedConflicts: EvidenceConflict[] = [];
  let tokens = estimateTokens(header);
  const topScore = items[0]?.score ?? 0;
  const selectedItems = selectorKeys.size
    ? items.filter((item) => item.dedupe_key && selectorKeys.has(item.dedupe_key))
    : items;
  const renderable = selectedItems.length <= 4
    ? selectedItems
    : selectedItems
        .filter((item) => item.score >= Math.max(0.1, topScore * 0.5))
        .slice(0, 4);
  const append = (block: string, maxTokens: number): boolean => {
    const next = estimateTokens(block) + 2;
    if (tokens + next > maxTokens) return false;
    blocks.push(block);
    tokens += next;
    return true;
  };
  const conflictBudget = Math.floor(budget * 0.45);
  for (const conflict of conflicts) {
    const block = [
      `## Decision conflict · ${conflict.topic}`,
      `- Current \`${conflict.current_event_id}\`: ${conflict.current_text}`,
      ...conflict.historical_event_ids.map(
        (id, index) => `- Historical \`${id}\`: ${conflict.historical_texts[index] ?? ""}`,
      ),
    ].join("\n");
    if (append(block, conflictBudget)) includedConflicts.push(conflict);
  }
  for (const item of renderable) {
    const block = [
      `## ${item.kind} · ${item.status}`,
      item.excerpt,
      `Source: \`${item.event_id}\` · session \`${item.session_id}\` · ${item.ts_utc}`,
    ].join("\n");
    if (append(block, budget)) included.push(item);
  }
  if (includedConflicts.length && !included.length) {
    while (includedConflicts.length) {
      includedConflicts.pop();
      blocks.pop();
      tokens = estimateTokens(blocks.join("\n\n"));
      for (const item of renderable) {
        const block = [
          `## ${item.kind} · ${item.status}`,
          item.excerpt,
          `Source: \`${item.event_id}\` · session \`${item.session_id}\` · ${item.ts_utc}`,
        ].join("\n");
        if (append(block, budget)) included.push(item);
        if (included.length) break;
      }
      if (included.length) break;
    }
  }
  let markdown = blocks.join("\n\n");
  while (estimateTokens(markdown) > budget && blocks.length > 1) {
    blocks.pop();
    markdown = blocks.join("\n\n");
  }
  const includedIds = new Set(included.map((item) => item.event_id));
  return {
    markdown,
    tokens: estimateTokens(markdown),
    items: included.filter((item) => includedIds.has(item.event_id)),
    conflicts: includedConflicts,
  };
}

function makeExcerpt(text: string, query: string, preserveNewlines = false): string {
  const clean = (preserveNewlines
    ? text.replace(/[^\S\r\n]+/g, " ").replace(/\r/g, "")
    : text.replace(/\s+/g, " ")
  ).trim();
  if (!clean) return "";
  const terms = unique([...evidenceKeywordTokens(query), ...expandQuery(query).split(/\s+/)]);
  let index = -1;
  for (const term of terms) {
    const found = clean.toLowerCase().indexOf(term.toLowerCase());
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) return clip(clean, 700);
  const start = Math.max(0, index - 120);
  const end = Math.min(clean.length, index + 620);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

function textValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function orderedTermMatches(value: string): Array<{ text: string; index: number }> {
  const lower = value.toLowerCase();
  const terms: Array<{ text: string; index: number }> = [];
  for (const match of lower.matchAll(/[a-z0-9_][a-z0-9_.-]{1,48}/g)) {
    const text = match[0].replace(/[.]+$/, "");
    if (text.length >= 2) terms.push({ text, index: match.index });
  }
  for (const match of lower.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g)) {
    const run = match[0];
    if (run.length === 1) {
      terms.push({ text: run, index: match.index });
    } else {
      for (let i = 0; i < run.length; i++) {
        terms.push({ text: run[i], index: match.index + i });
        if (i < run.length - 1) {
          terms.push({ text: run.slice(i, i + 2), index: match.index + i });
        }
      }
    }
  }
  return terms.sort((a, b) => a.index - b.index);
}

function orderedClaimTerms(value: string): string[] {
  return unique(
    orderedTermMatches(value)
      .map((term) => term.text)
      .filter((term) => keywordTokens(term).includes(term)),
  );
}

function splitClauses(value: string): string[] {
  return value
    .split(/\n+|；|;|\?|！|。|(?<=[.!])\s+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function sourceClauseSupports(
  claim: string,
  claimTerms: string[],
  source: { event_type: string; text: string },
  sourceClause: string,
  claimFiles: string[],
  retiredScopes: RetiredValueScope[],
  historicalEvidence: boolean,
): boolean {
  if (!clauseSupports(claim, claimTerms, sourceClause)) return false;
  if (hasHistoricalCue(claim)) {
    return historicalEvidence || hasHistoricalCue(sourceClause);
  }
  const clauses = splitClauses(source.text);
  const sourceIndex = clauses.indexOf(sourceClause);
  const sourceFiles = evidenceFiles(sourceClause);
  const sourceTerms = new Set(orderedClaimTerms(sourceClause));
  if (sourceIndex >= 0) {
    for (const later of clauses.slice(sourceIndex + 1)) {
      const retiresSource = retirementScopesForText(later, evidenceFiles(later)).some(
        (scope) =>
          sourceTerms.has(scope.value) && fileScopesOverlap(sourceFiles, scope.files),
      );
      if (retiresSource) return false;
    }
  }
  const sourceRelation = updateRelationTerms(sourceClause);
  const claimRelation = updateRelationTerms(claim);
  if (!sourceRelation.before.size && !claimRelation.before.size) {
    const blocked = retiredScopes.some((scope) => {
      if (!sourceTerms.has(scope.value)) return false;
      const explicitlyDisjoint =
        claimFiles.length > 0 &&
        sourceFiles.length > 0 &&
        !fileScopesOverlap(claimFiles, scope.files) &&
        !fileScopesOverlap(sourceFiles, scope.files);
      return !explicitlyDisjoint;
    });
    if (blocked) return false;
  }
  return true;
}

function evidenceFiles(text: string): string[] {
  const searchable = normalizeText(text).replace(/\\/g, "/");
  return unique(extractInsights(text).files.map(normalizeFilePath)).sort((left, right) => {
    const leftIndex = searchable.indexOf(normalizeFilePath(left));
    const rightIndex = searchable.indexOf(normalizeFilePath(right));
    return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) -
      (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
  });
}

function fileScopesOverlap(left: string[], right: string[]): boolean {
  if (!left.length || !right.length) return true;
  return filePathsOverlap(left, right);
}

function filePathsOverlap(left: string[], right: string[]): boolean {
  return left.some((leftFile) =>
    right.some((rightFile) => sameMemoryFile(leftFile, rightFile)),
  );
}

function canonicalMemoryPath(file: string): string {
  return path.posix.normalize(normalizeFilePath(file));
}

function sameMemoryFile(left: string, right: string): boolean {
  const a = canonicalMemoryPath(left);
  const b = canonicalMemoryPath(right);
  if (a === b) return true;
  const aAbsolute = /^(?:[a-z]:\/|\/)/.test(a);
  const bAbsolute = /^(?:[a-z]:\/|\/)/.test(b);
  if (aAbsolute === bAbsolute) return false;
  const absolute = aAbsolute ? a : b;
  const relative = aAbsolute ? b : a;
  return absolute.endsWith(`/${relative}`);
}

function uniqueFiles(files: string[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    if (!out.some((existing) => sameMemoryFile(existing, file))) out.push(file);
  }
  return out;
}

function clauseSupports(claim: string, claimTerms: string[], source: string): boolean {
  const normalized = normalizeText(source);
  if (!normalized || QUESTION_RE.test(normalized) || HYPOTHETICAL_RE.test(normalized)) return false;
  if (NEGATION_RE.test(claim) !== NEGATION_RE.test(normalized)) return false;
  if (!updateRelationSupports(claim, claimTerms, normalized)) return false;
  const positions = new Map<string, number[]>();
  for (const term of orderedTermMatches(normalized)) {
    const indexes = positions.get(term.text) ?? [];
    indexes.push(term.index);
    positions.set(term.text, indexes);
  }
  let position = -1;
  for (const term of claimTerms) {
    const found = positions.get(term)?.find((index) => index >= position);
    if (found === undefined) return false;
    position = found;
  }
  return true;
}

function updateRelationSupports(claim: string, claimTerms: string[], source: string): boolean {
  const relation = updateRelationTerms(source);
  if (!relation.before.size) return true;
  const mentionsBefore = claimTerms.some((term) => relation.before.has(term));
  const mentionsAfter = claimTerms.some((term) => relation.after.has(term));
  if (!mentionsBefore) return true;
  if (!mentionsAfter) return false;
  const claimRelation = updateRelationTerms(claim);
  if (!claimRelation.before.size && !claimRelation.after.size) return false;
  return [...claimRelation.before].some((term) => relation.before.has(term))
    && [...claimRelation.after].some((term) => relation.after.has(term));
}
