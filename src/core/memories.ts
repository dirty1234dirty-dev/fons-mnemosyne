import path from "node:path";
import fs from "node:fs";
import type { FonsConfig, FonsEvent, SessionMeta } from "./types.js";
import { sessionFile } from "./config.js";
import {
  closeSession,
  getCurrentSession,
  getSession,
  getVerifiedSessionReadOnly,
  listOpenSessions,
  listSessions,
  startSession,
} from "./sessions.js";
import { activeTombstones, filterEvents } from "./visibility.js";
import { assertRecordingEnabled } from "./ledger.js";
import { searchTokens } from "./insights.js";
import {
  acquireLock,
  canonicalJson,
  clip,
  ensureDir,
  newId,
  sha256,
  unique,
} from "./util.js";

export const MEMORY_EVENT_TYPES = ["memory.upsert", "memory.archive"] as const;

export const MEMORY_CATEGORIES = [
  "preference",
  "project",
  "rules",
  "lesson",
  "decision",
  "skill",
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export type MemoryStatus = "active" | "archived" | "superseded";

const MAX_TITLE_LENGTH = 200;
const MAX_TEXT_LENGTH = 4_000;
const MAX_TAG_LENGTH = 64;
const MAX_TAGS = 16;
const MAX_SOURCE_LENGTH = 200;
const MAX_REASON_LENGTH = 500;
const MEMORY_ID_RE = /^mem_[a-z0-9]+$/;

export interface MemoryRecord {
  schema: 1;
  memory_id: string;
  category: MemoryCategory;
  title: string;
  text: string;
  tags: string[];
  status: MemoryStatus;
  version: number;
  rev: number;
  ts_utc: string;
  event_id: string;
  session_id: string;
  source?: string;
  supersedes?: string;
  archived_at?: string;
  archived_event_id?: string;
  archived_reason?: string;
}

export interface MemoryInput {
  category?: MemoryCategory | string;
  title: string;
  text: string;
  tags?: string[];
  source?: string | null;
  supersedes?: string | null;
}

export interface MemoryPatch {
  category?: MemoryCategory | string;
  title?: string;
  text?: string;
  tags?: string[];
  source?: string | null;
  supersedes?: string | null;
}

export interface MemoryWriteResult {
  memory: MemoryRecord;
  unchanged: boolean;
  session_id: string;
  created_session: boolean;
}

export interface MemoryArchiveResult {
  memory: MemoryRecord;
  unchanged: boolean;
  session_id: string;
  created_session: boolean;
}

export interface MemorySearchHit {
  memory: MemoryRecord;
  score: number;
  snippet: string;
}

export interface MemoryListOptions {
  category?: string;
  status?: MemoryStatus | "all";
  includeArchived?: boolean;
  limit?: number;
}

export interface MemoryStats {
  memories: number;
  active: number;
  archived: number;
  superseded: number;
  categories: Record<string, number>;
  events: number;
}

interface MemoryEntry {
  record: MemoryRecord;
  event: FonsEvent;
}

interface MemoryState {
  latest: Map<string, MemoryEntry>;
  maxRev: Map<string, number>;
  maxVersion: Map<string, number>;
  events: number;
}

export function isMemoryId(value: string): boolean {
  return MEMORY_ID_RE.test(value);
}

export function normalizeMemoryCategory(value: unknown): MemoryCategory {
  if (typeof value !== "string") throw new Error("Memory category is required");
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, MemoryCategory> = {
    preference: "preference",
    user_preference: "preference",
    project: "project",
    project_info: "project",
    rules: "rules",
    project_spec: "rules",
    project_specification: "rules",
    lesson: "lesson",
    experience_lesson: "lesson",
    decision: "decision",
    skill: "skill",
    procedure: "skill",
    workflow: "skill",
    runbook: "skill",
    playbook: "skill",
  };
  const category = aliases[normalized];
  if (!category) {
    throw new Error(`Memory category must be one of: ${MEMORY_CATEGORIES.join(", ")}`);
  }
  return category;
}

function normalizeText(value: unknown, max: number, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  const text = value.trim();
  if (!text) throw new Error(`${label} is required`);
  if (text.length > max) throw new Error(`${label} must be at most ${max} characters`);
  return text;
}

function normalizeOptionalText(value: unknown, max: number, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > max) throw new Error(`${label} must be at most ${max} characters`);
  return text;
}

function normalizeTags(tags: unknown): string[] {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags)) throw new Error("Memory tags must be an array");
  const normalized = unique(
    tags
      .map((tag) => {
        if (typeof tag !== "string") throw new Error("Memory tags must be strings");
        return tag.trim();
      })
      .filter(Boolean),
  );
  if (normalized.length > MAX_TAGS) throw new Error(`Memory tags must be at most ${MAX_TAGS}`);
  for (const tag of normalized) {
    if (tag.length > MAX_TAG_LENGTH) {
      throw new Error(`Memory tags must be at most ${MAX_TAG_LENGTH} characters`);
    }
  }
  return normalized.sort();
}

function contentFingerprint(record: {
  category: MemoryCategory;
  title: string;
  text: string;
  tags: string[];
  source?: string;
  supersedes?: string;
}): string {
  return canonicalJson({
    category: record.category,
    title: record.title,
    text: record.text,
    tags: [...record.tags].sort(),
    source: record.source ?? null,
    supersedes: record.supersedes ?? null,
  });
}

function parseTags(payload: Record<string, unknown>): string[] {
  const tags = payload.tags;
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) throw new Error("Memory tags must be an array");
  return tags.map((tag) => String(tag)).sort();
}

function entryFromEvent(event: FonsEvent): MemoryEntry {
  const payload = event.payload as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object") throw new Error("Invalid memory event payload");
  const memoryId = payload.memory_id;
  if (typeof memoryId !== "string" || !MEMORY_ID_RE.test(memoryId)) {
    throw new Error("Invalid memory_id");
  }
  let category: MemoryCategory;
  try {
    category = normalizeMemoryCategory(payload.category);
  } catch {
    throw new Error(`Invalid memory category for ${memoryId}`);
  }
  const title = payload.title;
  const text = payload.text;
  if (typeof title !== "string" || !title.trim()) throw new Error(`Invalid memory title for ${memoryId}`);
  if (typeof text !== "string" || !text.trim()) throw new Error(`Invalid memory text for ${memoryId}`);
  const version = payload.version;
  const rev = payload.rev;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new Error(`Invalid memory version for ${memoryId}`);
  }
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 1) {
    throw new Error(`Invalid memory revision for ${memoryId}`);
  }
  const status: MemoryStatus =
    event.type === "memory.archive" ? "archived" : payload.status === "archived" ? "archived" : "active";
  const record: MemoryRecord = {
    schema: 1,
    memory_id: memoryId,
    category,
    title: title.trim(),
    text: text.trim(),
    tags: parseTags(payload),
    status,
    version,
    rev,
    ts_utc: event.ts_utc,
    event_id: event.event_id,
    session_id: event.session_id,
  };
  if (typeof payload.source === "string" && payload.source.trim()) record.source = payload.source.trim();
  if (typeof payload.supersedes === "string" && MEMORY_ID_RE.test(payload.supersedes)) {
    record.supersedes = payload.supersedes;
  }
  if (status === "archived") {
    record.archived_at = event.ts_utc;
    record.archived_event_id = event.event_id;
    const reason = payload.archived_reason;
    if (typeof reason === "string" && reason.trim()) record.archived_reason = reason.trim();
  }
  return { record, event };
}

function foldMemoryState(config: FonsConfig): MemoryState {
  const latest = new Map<string, MemoryEntry>();
  const maxRev = new Map<string, number>();
  const maxVersion = new Map<string, number>();
  const entriesByMemory = new Map<string, MemoryEntry[]>();
  let events = 0;
  for (const meta of listSessions(config)) {
    let ledger;
    try {
      ledger = getVerifiedSessionReadOnly(config, meta.id);
    } catch (error) {
      throw new Error(
        `Cannot read memories: session ${meta.id} failed verification: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const visible = new Set(filterEvents(config, ledger.events).map((event) => event.event_id));
    for (const event of ledger.events) {
      if (event.type !== "memory.upsert" && event.type !== "memory.archive") continue;
      if (!visible.has(event.event_id)) {
        // Forgotten payloads must not break reads. Skip validation but keep
        // revision/version accounting so restored or later writes stay monotonic.
        const payload = event.payload as Record<string, unknown> | undefined;
        const memoryId = payload && typeof payload.memory_id === "string" ? payload.memory_id : undefined;
        if (!memoryId) continue;
        const rev = payload!.rev;
        const version = payload!.version;
        if (typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0) {
          maxRev.set(memoryId, Math.max(maxRev.get(memoryId) ?? 0, rev));
        }
        if (typeof version === "number" && Number.isSafeInteger(version) && version > 0) {
          maxVersion.set(memoryId, Math.max(maxVersion.get(memoryId) ?? 0, version));
        }
        continue;
      }
      const entry = entryFromEvent(event);
      const memoryId = entry.record.memory_id;
      maxRev.set(memoryId, Math.max(maxRev.get(memoryId) ?? 0, entry.record.rev));
      maxVersion.set(memoryId, Math.max(maxVersion.get(memoryId) ?? 0, entry.record.version));
      events++;
      const list = entriesByMemory.get(memoryId) ?? [];
      list.push(entry);
      entriesByMemory.set(memoryId, list);
    }
  }
  for (const [memoryId, entries] of entriesByMemory) {
    entries.sort((left, right) => left.record.rev - right.record.rev);
    for (const entry of entries) {
      const existing = latest.get(memoryId);
      if (existing) {
        if (existing.record.rev === entry.record.rev) {
          throw new Error(`Duplicate memory revision ${entry.record.rev} for ${memoryId}`);
        }
        if (existing.record.rev > entry.record.rev) continue;
      }
      latest.set(memoryId, entry);
    }
  }
  const superseders = [...latest.values()]
    .filter((entry) => entry.record.supersedes && entry.record.status === "active")
    .sort((left, right) => {
      const byTime = left.record.ts_utc.localeCompare(right.record.ts_utc);
      return byTime || left.record.memory_id.localeCompare(right.record.memory_id);
    });
  for (const entry of superseders) {
    const targetId = entry.record.supersedes!;
    const target = latest.get(targetId);
    if (!target || target.record.status !== "active") continue;
    if (target.record.ts_utc > entry.record.ts_utc) continue;
    target.record.status = "superseded";
  }
  return { latest, maxRev, maxVersion, events };
}

export function memoryRevision(config: FonsConfig): string {
  const sessions = listSessions(config).map((meta) => {
    let stamp = "missing";
    try {
      const stat = fs.statSync(sessionFile(config, meta.id, "events.jsonl"));
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      // Verification fails closed later; a missing events file is part of the revision.
    }
    return `${meta.id}:${meta.event_count}:${meta.last_seq}:${meta.last_hash}:${stamp}`;
  });
  const tombstones = activeTombstones(config)
    .map((manifest) => sha256(JSON.stringify(manifest)))
    .sort();
  return sha256(JSON.stringify({ sessions, tombstones }));
}

function resolveMemorySession(
  config: FonsConfig,
  explicitSessionId?: string,
): { ledger: ReturnType<typeof getSession>; created: boolean } {
  if (explicitSessionId) {
    const ledger = getSession(config, explicitSessionId);
    if (ledger.meta.status !== "open") {
      throw new Error(`Session ${explicitSessionId} is ${ledger.meta.status}; memories need an open session`);
    }
    return { ledger, created: false };
  }
  const current = getCurrentSession(config);
  if (current && current.status === "open") {
    return { ledger: getSession(config, current.id), created: false };
  }
  const open = listOpenSessions(config);
  if (open.length) {
    return { ledger: getSession(config, open[0].id), created: false };
  }
  const ledger = startSession(config, {
    title: `Directed memories · ${new Date().toISOString().slice(0, 10)}`,
    tags: ["memories"],
  });
  return { ledger, created: true };
}

function findActiveByFingerprint(state: MemoryState, fingerprint: string): MemoryRecord | undefined {
  for (const entry of state.latest.values()) {
    if (entry.record.status !== "active") continue;
    if (contentFingerprint(entry.record) === fingerprint) return entry.record;
  }
  return undefined;
}

function writeMemoryEvent(
  config: FonsConfig,
  eventType: (typeof MEMORY_EVENT_TYPES)[number],
  payload: Record<string, unknown>,
  options: { sessionId?: string },
): { sessionId: string; created: boolean; event: FonsEvent } {
  const target = resolveMemorySession(config, options.sessionId);
  const event = target.ledger.append(eventType, payload, { internal: true });
  if (!event) throw new Error("Memory event was not recorded");
  return { sessionId: event.session_id, created: target.created, event };
}

export function createMemory(
  config: FonsConfig,
  input: MemoryInput,
  options: { sessionId?: string } = {},
): MemoryWriteResult {
  assertRecordingEnabled(config);
  const category = normalizeMemoryCategory(input.category ?? "project");
  const title = normalizeText(input.title, MAX_TITLE_LENGTH, "Memory title");
  const text = normalizeText(input.text, MAX_TEXT_LENGTH, "Memory text");
  const tags = normalizeTags(input.tags);
  const source = normalizeOptionalText(input.source, MAX_SOURCE_LENGTH, "Memory source");
  const supersedes = normalizeOptionalText(input.supersedes, 64, "Supersedes memory ID");
  if (supersedes && !isMemoryId(supersedes)) throw new Error("supersedes must be a memory_id");
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "memories.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldMemoryState(config);
    if (supersedes) {
      const target = state.latest.get(supersedes)?.record;
      if (!target) throw new Error(`Memory not found: ${supersedes}`);
      if (target.status !== "active") throw new Error(`Memory ${supersedes} is ${target.status}`);
    }
    const content = {
      category,
      title,
      text,
      tags,
      ...(source ? { source } : {}),
      ...(supersedes ? { supersedes } : {}),
    };
    const fingerprint = contentFingerprint({ category, title, text, tags, source, supersedes });
    const duplicate = findActiveByFingerprint(state, fingerprint);
    if (duplicate) {
      return {
        memory: duplicate,
        unchanged: true,
        session_id: duplicate.session_id,
        created_session: false,
      };
    }
    const memoryId = newId("mem");
    const written = writeMemoryEvent(
      config,
      "memory.upsert",
      {
        schema: 1,
        memory_id: memoryId,
        ...content,
        status: "active",
        version: 1,
        rev: (state.maxRev.get(memoryId) ?? 0) + 1,
      },
      options,
    );
    if (written.created) createdSession = getSession(config, written.sessionId).meta;
    const record: MemoryRecord = {
      schema: 1,
      memory_id: memoryId,
      category,
      title,
      text,
      tags,
      status: "active",
      version: 1,
      rev: 1,
      ts_utc: written.event.ts_utc,
      event_id: written.event.event_id,
      session_id: written.sessionId,
      ...(source ? { source } : {}),
      ...(supersedes ? { supersedes } : {}),
    };
    return { memory: record, unchanged: false, session_id: written.sessionId, created_session: written.created };
  } finally {
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Directed-memory session (created automatically).",
        });
      } catch {
        // The memory event is already recorded; closing the helper session is best-effort.
      }
    }
    release();
  }
}

export function updateMemory(
  config: FonsConfig,
  memoryId: string,
  patch: MemoryPatch,
  options: { sessionId?: string } = {},
): MemoryWriteResult {
  assertRecordingEnabled(config);
  if (!isMemoryId(memoryId)) throw new Error("Invalid memory_id");
  if (
    patch.category === undefined &&
    patch.title === undefined &&
    patch.text === undefined &&
    patch.tags === undefined &&
    patch.source === undefined &&
    patch.supersedes === undefined
  ) {
    throw new Error("Memory update requires at least one field");
  }
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "memories.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldMemoryState(config);
    const existing = state.latest.get(memoryId)?.record;
    if (!existing) throw new Error(`Memory not found: ${memoryId}`);
    if (existing.status !== "active") throw new Error(`Memory ${memoryId} is ${existing.status}`);
    const category =
      patch.category === undefined ? existing.category : normalizeMemoryCategory(patch.category);
    const title =
      patch.title === undefined ? existing.title : normalizeText(patch.title, MAX_TITLE_LENGTH, "Memory title");
    const text =
      patch.text === undefined ? existing.text : normalizeText(patch.text, MAX_TEXT_LENGTH, "Memory text");
    const tags = patch.tags === undefined ? existing.tags : normalizeTags(patch.tags);
    const source =
      patch.source === undefined
        ? existing.source
        : normalizeOptionalText(patch.source, MAX_SOURCE_LENGTH, "Memory source");
    let supersedes =
      patch.supersedes === undefined ? existing.supersedes : normalizeOptionalText(patch.supersedes, 64, "Supersedes memory ID");
    // Validate only an explicit patch. An inherited supersedes target is normally
    // superseded by this record already, and revalidating it would block later edits.
    if (patch.supersedes !== undefined) {
      if (supersedes && !isMemoryId(supersedes)) throw new Error("supersedes must be a memory_id");
      if (supersedes === memoryId) throw new Error("A memory cannot supersede itself");
      if (supersedes) {
        const target = state.latest.get(supersedes)?.record;
        if (!target) throw new Error(`Memory not found: ${supersedes}`);
        if (target.status !== "active") throw new Error(`Memory ${supersedes} is ${target.status}`);
        if (target.supersedes === memoryId) throw new Error("supersedes would create a cycle");
      }
    }
    const content = {
      category,
      title,
      text,
      tags,
      ...(source ? { source } : {}),
      ...(supersedes ? { supersedes } : {}),
    };
    if (
      contentFingerprint(existing) ===
      contentFingerprint({ category, title, text, tags, source, supersedes })
    ) {
      return { memory: existing, unchanged: true, session_id: existing.session_id, created_session: false };
    }
    const version = (state.maxVersion.get(memoryId) ?? existing.version) + 1;
    const rev = (state.maxRev.get(memoryId) ?? existing.rev) + 1;
    const written = writeMemoryEvent(
      config,
      "memory.upsert",
      {
        schema: 1,
        memory_id: memoryId,
        ...content,
        status: "active",
        version,
        rev,
        previous_event_id: existing.event_id,
      },
      options,
    );
    if (written.created) createdSession = getSession(config, written.sessionId).meta;
    const record: MemoryRecord = {
      schema: 1,
      memory_id: memoryId,
      category,
      title,
      text,
      tags,
      status: "active",
      version,
      rev,
      ts_utc: written.event.ts_utc,
      event_id: written.event.event_id,
      session_id: written.sessionId,
      ...(source ? { source } : {}),
      ...(supersedes ? { supersedes } : {}),
    };
    return { memory: record, unchanged: false, session_id: written.sessionId, created_session: written.created };
  } finally {
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Directed-memory session (created automatically).",
        });
      } catch {
        // The memory event is already recorded; closing the helper session is best-effort.
      }
    }
    release();
  }
}

export function archiveMemory(
  config: FonsConfig,
  memoryId: string,
  options: { reason?: string; sessionId?: string } = {},
): MemoryArchiveResult {
  assertRecordingEnabled(config);
  if (!isMemoryId(memoryId)) throw new Error("Invalid memory_id");
  const reason = normalizeOptionalText(options.reason, MAX_REASON_LENGTH, "Archive reason");
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "memories.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldMemoryState(config);
    const existing = state.latest.get(memoryId)?.record;
    if (!existing) throw new Error(`Memory not found: ${memoryId}`);
    if (existing.status !== "active") {
      return { memory: existing, unchanged: true, session_id: existing.session_id, created_session: false };
    }
    const rev = (state.maxRev.get(memoryId) ?? existing.rev) + 1;
    const written = writeMemoryEvent(
      config,
      "memory.archive",
      {
        schema: 1,
        memory_id: memoryId,
        category: existing.category,
        title: existing.title,
        text: existing.text,
        tags: existing.tags,
        status: "archived",
        version: existing.version,
        rev,
        previous_event_id: existing.event_id,
        ...(existing.source ? { source: existing.source } : {}),
        ...(existing.supersedes ? { supersedes: existing.supersedes } : {}),
        ...(reason ? { archived_reason: reason } : {}),
      },
      options,
    );
    if (written.created) createdSession = getSession(config, written.sessionId).meta;
    const record: MemoryRecord = {
      ...existing,
      status: "archived",
      rev,
      ts_utc: written.event.ts_utc,
      event_id: written.event.event_id,
      session_id: written.sessionId,
      archived_at: written.event.ts_utc,
      archived_event_id: written.event.event_id,
      ...(reason ? { archived_reason: reason } : {}),
    };
    return { memory: record, unchanged: false, session_id: written.sessionId, created_session: written.created };
  } finally {
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Directed-memory session (created automatically).",
        });
      } catch {
        // The memory event is already recorded; closing the helper session is best-effort.
      }
    }
    release();
  }
}

function statusMatches(record: MemoryRecord, status: MemoryStatus | "all"): boolean {
  return status === "all" || record.status === status;
}

function normalizeMemoryStatus(value: unknown): MemoryStatus | "all" {
  if (value === undefined || value === null || value === "") return "active";
  if (value === "active" || value === "archived" || value === "superseded" || value === "all") {
    return value;
  }
  throw new Error("Memory status must be one of: active, archived, superseded, all");
}

export function latestMemories(
  config: FonsConfig,
  options: MemoryListOptions = {},
): MemoryRecord[] {
  const status = normalizeMemoryStatus(
    options.status ?? (options.includeArchived ? "all" : "active"),
  );
  const category = options.category ? normalizeMemoryCategory(options.category) : undefined;
  const requestedLimit = options.limit ?? 50;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Memory limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  return [...foldMemoryState(config).latest.values()]
    .map((entry) => entry.record)
    .filter((record) => statusMatches(record, status))
    .filter((record) => !category || record.category === category)
    .sort((left, right) => {
      const byTime = right.ts_utc.localeCompare(left.ts_utc);
      return byTime || right.memory_id.localeCompare(left.memory_id);
    })
    .slice(0, limit);
}

export function getMemory(config: FonsConfig, memoryId: string): MemoryRecord {
  if (!isMemoryId(memoryId)) throw new Error("Invalid memory_id");
  const record = foldMemoryState(config).latest.get(memoryId)?.record;
  if (!record) throw new Error(`Memory not found: ${memoryId}`);
  return record;
}

export function searchMemories(
  config: FonsConfig,
  query: string,
  options: MemoryListOptions = {},
): MemorySearchHit[] {
  const status = normalizeMemoryStatus(
    options.status ?? (options.includeArchived ? "all" : "active"),
  );
  const category = options.category ? normalizeMemoryCategory(options.category) : undefined;
  const requestedLimit = options.limit ?? 20;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Memory limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  const records = [...foldMemoryState(config).latest.values()]
    .map((entry) => entry.record)
    .filter((record) => statusMatches(record, status))
    .filter((record) => !category || record.category === category);
  const tokens = unique(searchTokens(query));
  if (!tokens.length) {
    // An empty query browses recent memories; text with no tokenizable terms
    // (punctuation, unsupported scripts) must not silently return everything.
    if (query.trim()) return [];
    return records
      .sort((left, right) => right.ts_utc.localeCompare(left.ts_utc))
      .slice(0, limit)
      .map((memory) => ({ memory, score: 0, snippet: clip(memory.text, 240) }));
  }
  const minimumMatches = tokens.length >= 3 ? 2 : 1;
  const scored: Array<{ memory: MemoryRecord; score: number; matched: number }> = [];
  for (const memory of records) {
    const titleTokens = new Set(searchTokens(memory.title));
    const textTokens = new Set(searchTokens(memory.text));
    const tagTokens = new Set(searchTokens(memory.tags.join(" ")));
    const categoryTokens = new Set(searchTokens(memory.category));
    let score = 0;
    let matched = 0;
    for (const token of tokens) {
      let tokenScore = 0;
      if (titleTokens.has(token)) tokenScore += 4;
      if (tagTokens.has(token)) tokenScore += 3;
      if (textTokens.has(token)) tokenScore += 2;
      if (categoryTokens.has(token)) tokenScore += 1;
      if (tokenScore > 0) {
        score += tokenScore;
        matched += 1;
      }
    }
    if (matched >= minimumMatches) scored.push({ memory, score, matched });
  }
  return scored
    .sort(
      (left, right) =>
        right.matched - left.matched ||
        right.score - left.score ||
        right.memory.ts_utc.localeCompare(left.memory.ts_utc),
    )
    .slice(0, limit)
    .map(({ memory, score }) => ({ memory, score, snippet: clip(memory.text, 240) }));
}

export function memoryStats(config: FonsConfig): MemoryStats {
  const state = foldMemoryState(config);
  const categories: Record<string, number> = {};
  let active = 0;
  let archived = 0;
  let superseded = 0;
  for (const entry of state.latest.values()) {
    const record = entry.record;
    categories[record.category] = (categories[record.category] ?? 0) + 1;
    if (record.status === "active") active++;
    else if (record.status === "archived") archived++;
    else superseded++;
  }
  return {
    memories: state.latest.size,
    active,
    archived,
    superseded,
    categories,
    events: state.events,
  };
}
