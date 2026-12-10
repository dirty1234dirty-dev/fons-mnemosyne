import path from "node:path";
import type { FonsConfig, FonsEvent, SessionMeta } from "./types.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { keywordTokens } from "./insights.js";
import { listSessions, maybeGetVerifiedSessionReadOnly } from "./sessions.js";
import { filterEvents } from "./visibility.js";
import { parseEndpoint, readFileSafe, sha256, toPosix, truncate, unique } from "./util.js";

export type FileChangeKind = "added" | "modified" | "deleted";
export type FileChangeSource = "edit" | "watcher";
export type ChangeCurrentState = "matches_after" | "differs" | "missing" | "unknown";

export interface ChangeHunk {
  before_start: number;
  before_lines: number;
  after_start: number;
  after_lines: number;
}

export interface FileChange {
  event_id: string;
  session_id: string;
  session_title?: string;
  seq: number;
  ts_utc: string;
  path: string;
  change: FileChangeKind;
  source: FileChangeSource;
  tool?: string;
  call_id?: string;
  message_id?: string;
  additions: number;
  deletions: number;
  truncated: boolean;
  before_hash?: string;
  after_hash?: string;
  bytes_before?: number;
  bytes_after?: number;
  has_before: boolean;
  has_after: boolean;
  diff: string;
  diff_truncated: boolean;
  hunks: ChangeHunk[];
  superseded: boolean;
  superseded_by?: string;
  current_state?: ChangeCurrentState;
  before_content?: string;
  after_content?: string;
}

export interface ChangeQuery {
  from?: string;
  to?: string;
  sessionId?: string;
  path?: string;
  messageId?: string;
  callId?: string;
  query?: string;
  limit?: number;
  maxDiffChars?: number;
  includeContent?: boolean;
  order?: "asc" | "desc";
  verify?: boolean;
}

export interface ChangeListResult {
  changes: FileChange[];
  total: number;
  returned: number;
  truncated: boolean;
  sessions: string[];
  paths: string[];
  query?: string;
}

export interface ChangeShowOptions {
  sessionId?: string;
  maxDiffChars?: number;
  includeContent?: boolean;
  verify?: boolean;
}

interface Candidate {
  event: FonsEvent;
  meta: SessionMeta;
  path: string;
  change: FileChangeKind;
  source: FileChangeSource;
  tool?: string;
  call_id?: string;
  message_id?: string;
  additions: number;
  deletions: number;
  truncated: boolean;
  before_hash?: string;
  after_hash?: string;
  bytes_before?: number;
  bytes_after?: number;
  has_before: boolean;
  has_after: boolean;
  diff: string;
  score: number;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const DEFAULT_DIFF_CHARS = 20_000;
const MAX_DIFF_CHARS = 500_000;
const SCORE_TEXT_CHARS = 100_000;

function payloadObject(config: FonsConfig, payload: unknown): Record<string, unknown> {
  if (isBlobRef(payload)) {
    const text = resolveBlob(config, payload);
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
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

function textValue(config: FonsConfig, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function hunkHeaders(diff: string): ChangeHunk[] {
  const hunks: ChangeHunk[] = [];
  const pattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  for (const match of diff.matchAll(pattern)) {
    hunks.push({
      before_start: Number(match[1]),
      before_lines: match[2] === undefined ? 1 : Number(match[2]),
      after_start: Number(match[3]),
      after_lines: match[4] === undefined ? 1 : Number(match[4]),
    });
    if (hunks.length >= 200) break;
  }
  return hunks;
}

function normalizePath(value: string): string {
  const posix = toPosix(value.trim());
  return posix.startsWith("./") ? posix.slice(2) : posix;
}

function pathMatches(file: string, filter: string): boolean {
  const target = filter.toLowerCase();
  const candidate = file.toLowerCase();
  if (filter.endsWith("/")) return candidate === target.slice(0, -1) || candidate.startsWith(target);
  return candidate === target;
}

function scoreChange(candidate: Candidate, query: string): number {
  const tokens = unique(keywordTokens(query));
  if (!tokens.length) return 0;
  const queryLower = query.trim().toLowerCase();
  const pathLower = candidate.path.toLowerCase();
  const text = `${candidate.path}\n${candidate.diff}`.slice(0, SCORE_TEXT_CHARS).toLowerCase();
  let score = 0;
  if (queryLower.length >= 2 && pathLower.includes(queryLower)) score += 6;
  for (const token of tokens) {
    if (pathLower.includes(token)) score += 2;
    let hits = 0;
    let index = text.indexOf(token);
    while (index >= 0 && hits < 50) {
      hits++;
      index = text.indexOf(token, index + token.length);
    }
    if (hits) score += Math.min(3, hits * 0.15);
  }
  return score;
}

function readChangePayload(
  config: FonsConfig,
  event: FonsEvent,
  meta: SessionMeta,
  callTurns: Map<string, string | undefined>,
): Candidate | null {
  if (event.type !== "file.edit" && event.type !== "file.changed") return null;
  const payload = payloadObject(config, event.payload);
  const file = textValue(config, payload.path);
  if (!file) return null;
  const source: FileChangeSource = event.type === "file.edit" ? "edit" : "watcher";
  const rawChange = textValue(config, payload.change);
  const change: FileChangeKind =
    rawChange === "added" || rawChange === "deleted" || rawChange === "modified"
      ? rawChange
      : "modified";
  const before = textValue(config, payload.before_content) ??
    textValue(config, payload.before);
  const afterSource = source === "watcher" ? payload.content : payload.after_content ?? payload.content;
  const after = textValue(config, afterSource);
  const diff = textValue(config, payload.diff) ?? "";
  const callId = textValue(config, payload.call_id);
  const messageId = textValue(config, payload.message_id) ?? (callId ? callTurns.get(callId) : undefined);
  return {
    event,
    meta,
    path: toPosix(file),
    change,
    source,
    tool: textValue(config, payload.tool),
    call_id: callId,
    message_id: messageId,
    additions: numberValue(payload.additions) ?? 0,
    deletions: numberValue(payload.deletions) ?? 0,
    truncated: payload.truncated === true,
    before_hash: textValue(config, payload.before_hash),
    after_hash: textValue(config, payload.after_hash),
    bytes_before: numberValue(payload.before_bytes) ?? (before === undefined ? undefined : Buffer.byteLength(before, "utf8")),
    bytes_after: numberValue(payload.bytes) ?? (after === undefined ? undefined : Buffer.byteLength(after, "utf8")),
    has_before: before !== undefined,
    has_after: after !== undefined,
    diff,
    score: 0,
  };
}

function scanCandidates(
  config: FonsConfig,
  options: ChangeQuery,
): { candidates: Candidate[]; latestByPath: Map<string, { ts: number; eventId: string }>; metas: Map<string, SessionMeta> } {
  const from = options.from ? parseEndpoint(options.from, "start") : null;
  const to = options.to ? parseEndpoint(options.to, "end") : null;
  if (options.from && !from) throw new Error(`Invalid change range start: ${options.from}`);
  if (options.to && !to) throw new Error(`Invalid change range end: ${options.to}`);
  const fromMs = from?.getTime();
  const toMs = to?.getTime();
  const pathFilter = options.path ? normalizePath(options.path) : undefined;
  const sessions = listSessions(config)
    .filter((session) => !options.sessionId || session.id === options.sessionId)
    .slice()
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  const metas = new Map<string, SessionMeta>();
  const candidates: Candidate[] = [];
  const latestByPath = new Map<string, { ts: number; eventId: string }>();
  const query = options.query?.trim() ?? "";

  for (const meta of sessions) {
    const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false });
    if (!ledger) continue;
    const events = filterEvents(config, ledger.events);
    metas.set(meta.id, meta);
    const callTurns = new Map<string, string | undefined>();
    for (const event of events) {
      if (event.type !== "tool.call") continue;
      const payload = payloadObject(config, event.payload);
      const callId = textValue(config, payload.call_id);
      if (callId) callTurns.set(callId, textValue(config, payload.message_id));
    }
    for (const event of events) {
      const ms = Date.parse(event.ts_utc);
      if (fromMs !== undefined && ms < fromMs) continue;
      if (toMs !== undefined && ms > toMs) continue;
      const candidate = readChangePayload(config, event, meta, callTurns);
      if (!candidate) continue;
      const latest = latestByPath.get(candidate.path);
      if (!latest || ms >= latest.ts) {
        latestByPath.set(candidate.path, { ts: ms, eventId: event.event_id });
      }
      if (pathFilter && !pathMatches(candidate.path, pathFilter)) continue;
      if (options.messageId && candidate.message_id !== options.messageId) continue;
      if (options.callId && candidate.call_id !== options.callId) continue;
      if (query) {
        candidate.score = scoreChange(candidate, query);
        if (candidate.score <= 0) continue;
      }
      candidates.push(candidate);
    }
  }
  return { candidates, latestByPath, metas };
}

function materialize(
  config: FonsConfig,
  candidate: Candidate,
  options: { maxDiffChars: number; includeContent: boolean; verify: boolean; latest?: string },
): FileChange {
  const payload = payloadObject(config, candidate.event.payload);
  const before = textValue(config, payload.before_content) ?? textValue(config, payload.before);
  const afterSource = candidate.source === "watcher" ? payload.content : payload.after_content ?? payload.content;
  const after = textValue(config, afterSource);
  const superseded = options.latest !== undefined && options.latest !== candidate.event.event_id;
  const change: FileChange = {
    event_id: candidate.event.event_id,
    session_id: candidate.meta.id,
    session_title: candidate.meta.title,
    seq: candidate.event.seq,
    ts_utc: candidate.event.ts_utc,
    path: candidate.path,
    change: candidate.change,
    source: candidate.source,
    tool: candidate.tool,
    call_id: candidate.call_id,
    message_id: candidate.message_id,
    additions: candidate.additions,
    deletions: candidate.deletions,
    truncated: candidate.truncated,
    before_hash: candidate.before_hash,
    after_hash: candidate.after_hash,
    bytes_before: candidate.bytes_before,
    bytes_after: candidate.bytes_after,
    has_before: candidate.has_before,
    has_after: candidate.has_after,
    diff: truncate(candidate.diff, options.maxDiffChars, "\n…（diff 已截斷；使用 change_show 取得更多）"),
    diff_truncated: candidate.diff.length > options.maxDiffChars,
    hunks: hunkHeaders(candidate.diff),
    superseded,
    superseded_by: superseded ? options.latest : undefined,
  };
  if (options.includeContent) {
    if (before !== undefined) change.before_content = before;
    if (after !== undefined) change.after_content = after;
  }
  if (options.verify && !superseded) {
    change.current_state = currentState(config, candidate);
  }
  return change;
}

function currentState(config: FonsConfig, candidate: Candidate): ChangeCurrentState {
  const absolute = path.join(config.workspaceRoot, candidate.path);
  const current = readFileSafe(absolute, config.workspaceRoot);
  if (candidate.change === "deleted") {
    return current === null ? "matches_after" : "differs";
  }
  if (current === null) return "missing";
  if (!candidate.after_hash) return "unknown";
  return sha256(current) === candidate.after_hash ? "matches_after" : "differs";
}

export function listFileChanges(config: FonsConfig, options: ChangeQuery = {}): ChangeListResult {
  const query = options.query?.trim() ?? "";
  const { candidates, latestByPath } = scanCandidates(config, options);
  const order = options.order ?? "desc";
  candidates.sort((left, right) => {
    if (query && left.score !== right.score) return right.score - left.score;
    const delta = Date.parse(left.event.ts_utc) - Date.parse(right.event.ts_utc);
    if (delta !== 0) return order === "asc" ? delta : -delta;
    return order === "asc" ? left.event.seq - right.event.seq : right.event.seq - left.event.seq;
  });
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(options.limit ?? DEFAULT_LIMIT)));
  const returned = candidates.slice(0, limit);
  const maxDiffChars = Math.max(0, Math.min(MAX_DIFF_CHARS, Math.floor(options.maxDiffChars ?? DEFAULT_DIFF_CHARS)));
  const changes = returned.map((candidate) =>
    materialize(config, candidate, {
      maxDiffChars,
      includeContent: options.includeContent === true,
      verify: options.verify !== false,
      latest: latestByPath.get(candidate.path)?.eventId,
    }),
  );
  return {
    changes,
    total: candidates.length,
    returned: changes.length,
    truncated: candidates.length > changes.length,
    sessions: unique(changes.map((change) => change.session_id)),
    paths: unique(changes.map((change) => change.path)),
    query: query || undefined,
  };
}

export function getFileChange(
  config: FonsConfig,
  eventId: string,
  options: ChangeShowOptions = {},
): FileChange | null {
  const id = eventId.trim();
  if (!id) throw new Error("event_id is required");
  const { candidates, latestByPath } = scanCandidates(config, {
    sessionId: options.sessionId,
    limit: MAX_LIMIT,
  });
  const candidate = candidates.find((entry) => entry.event.event_id === id);
  if (!candidate) return null;
  const maxDiffChars = Math.max(0, Math.min(MAX_DIFF_CHARS, Math.floor(options.maxDiffChars ?? 200_000)));
  return materialize(config, candidate, {
    maxDiffChars,
    includeContent: options.includeContent !== false,
    verify: options.verify !== false,
    latest: latestByPath.get(candidate.path)?.eventId,
  });
}

export function fileChangeHistory(
  config: FonsConfig,
  file: string,
  options: ChangeQuery = {},
): ChangeListResult {
  const normalized = normalizePath(file);
  if (!normalized) throw new Error("path is required");
  return listFileChanges(config, { ...options, path: normalized, order: options.order ?? "asc" });
}

export function changesStats(config: FonsConfig): Record<string, unknown> {
  const { candidates } = scanCandidates(config, { limit: MAX_LIMIT });
  const paths = new Set(candidates.map((candidate) => candidate.path));
  const sessions = new Set(candidates.map((candidate) => candidate.meta.id));
  return {
    changes: candidates.length,
    paths: paths.size,
    sessions: sessions.size,
  };
}

export interface RenderChangeOptions {
  includeContent?: boolean;
}

export function renderChange(change: FileChange, options: RenderChangeOptions = {}): string {
  const identity = [
    `event: \`${change.event_id}\``,
    `session: \`${change.session_id}\``,
    change.message_id ? `message: \`${change.message_id}\`` : undefined,
    change.call_id ? `call: \`${change.call_id}\`` : undefined,
  ].filter(Boolean);
  const lines: string[] = [];
  lines.push(`### ${change.path} · ${change.change}`);
  lines.push("");
  lines.push(`- ${identity.join(" · ")}`);
  lines.push(`- ${change.ts_utc} · ${change.source === "watcher" ? "file watcher" : change.tool ? `tool ${change.tool}` : "recorded edit"}`);
  lines.push(`- +${change.additions}/-${change.deletions}${change.superseded ? ` · superseded by \`${change.superseded_by}\`` : ""}${change.current_state ? ` · current: ${change.current_state}` : ""}`);
  if (change.hunks.length) {
    lines.push(`- hunks: ${change.hunks.map((hunk) => `-${hunk.before_start},${hunk.before_lines} +${hunk.after_start},${hunk.after_lines}`).join("; ")}`);
  }
  lines.push("");
  if (options.includeContent) {
    if (change.before_content !== undefined) {
      lines.push("Before:");
      lines.push("```");
      lines.push(truncate(change.before_content, 20_000));
      lines.push("```");
      lines.push("");
    }
    if (change.after_content !== undefined) {
      lines.push("After:");
      lines.push("```");
      lines.push(truncate(change.after_content, 20_000));
      lines.push("```");
      lines.push("");
    }
  }
  if (change.diff) {
    lines.push("```diff");
    lines.push(change.diff.trimEnd());
    lines.push("```");
  } else {
    lines.push("_No textual diff was recorded for this change._");
  }
  return lines.join("\n");
}
