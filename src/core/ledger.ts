import fs from "node:fs";
import path from "node:path";
import type {
  AppendEventOptions,
  EventType,
  JsonValue,
  SessionMeta,
  FonsConfig,
  FonsEvent,
} from "./types.js";
import { sessionDir } from "./config.js";
import { assertSessionMeta, isSessionMeta } from "./session-meta.js";
import { maybeBlob, storeBlob } from "./blob.js";
import {
  acquireLock,
  appendJsonl,
  atomicWriteJson,
  canonicalJson,
  ensureDir,
  newId,
  nowIso,
  readJson,
  readJsonl,
  sha256,
} from "./util.js";

export interface LedgerVerification {
  ok: boolean;
  session_id: string;
  events: number;
  issues: string[];
}

export class RecordingDisabledError extends Error {
  constructor() {
    super("Recording is disabled");
    this.name = "RecordingDisabledError";
  }
}

export function assertRecordingEnabled(config: FonsConfig): void {
  if (config.disabled) throw new RecordingDisabledError();
}

const EVENT_TYPE_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const RESERVED_EVENT_TYPES = new Set([
  "document.ingest",
  "document.delete",
  "product.upsert",
  "product.archive",
  "memory.upsert",
  "memory.archive",
  "session.start",
  "session.end",
  "code.snapshot",
]);

export function assertValidEventType(type: string, internal = false): void {
  if (typeof type !== "string" || !EVENT_TYPE_PATTERN.test(type)) {
    throw new Error("Event type is invalid");
  }
  if (!internal && RESERVED_EVENT_TYPES.has(type)) {
    if (type === "document.ingest" || type === "document.delete") {
      throw new Error(
        `Event type ${type} is reserved for the document library and is managed by /v1/ingest; use ingest/delete document APIs.`,
      );
    }
    if (type === "product.upsert" || type === "product.archive") {
      throw new Error(
        `Event type ${type} is reserved for the product catalog and is managed by /v1/products; use the product APIs.`,
      );
    }
    if (type === "memory.upsert" || type === "memory.archive") {
      throw new Error(
        `Event type ${type} is reserved for directed memories and is managed by /v1/memories; use the memory APIs.`,
      );
    }
    if (type === "session.start" || type === "session.end") {
      throw new Error(
        `Event type ${type} is reserved for session lifecycle APIs; use session start/close.`,
      );
    }
    throw new Error(`Event type ${type} is reserved for code snapshot APIs.`);
  }
}

export class SessionClosedError extends Error {
  readonly sessionId: string;
  readonly status: string;

  constructor(sessionId: string, status: string, type: string) {
    super(
      `Session ${sessionId} is ${status}; refusing to append ${type}. ` +
        `Start a new session instead.`,
    );
    this.name = "SessionClosedError";
    this.sessionId = sessionId;
    this.status = status;
  }
}

function validateChain(events: FonsEvent[], expectedSessionId?: string): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  let prevHash = "";
  let expectedSeq = 1;
  for (const event of events) {
    if (expectedSessionId && event.session_id !== expectedSessionId) {
      issues.push(`foreign session id at ${event.event_id}: expected ${expectedSessionId}, got ${event.session_id}`);
    }
    if (ids.has(event.event_id)) {
      issues.push(`duplicate event id ${event.event_id}`);
    }
    ids.add(event.event_id);
    if (event.seq !== expectedSeq) {
      issues.push(`seq gap at ${event.event_id}: expected ${expectedSeq}, got ${event.seq}`);
    }
    if (event.prev_hash !== prevHash) {
      issues.push(`hash chain break at ${event.event_id}`);
    }
    const withoutHash = { ...event, hash: undefined };
    if (event.hash !== sha256(canonicalJson(withoutHash))) {
      issues.push(`hash mismatch at ${event.event_id}`);
    }
    prevHash = event.hash;
    expectedSeq = event.seq + 1;
  }
  return issues;
}

export class SessionLedger {
  readonly config: FonsConfig;
  readonly dir: string;
  readonly eventsFile: string;
  readonly metaFile: string;
  meta: SessionMeta;
  events: FonsEvent[];
  private seen: Set<string>;
  private chainOk = true;
  private eventsSize = 0;
  private eventsMtimeMs = -1;
  private eventsCtimeMs = -1;
  private eventsDev = -1;
  private eventsIno = -1;
  private checkpointCount = 0;
  private allowInitialEmpty = false;

  private constructor(config: FonsConfig, meta: SessionMeta, dir = sessionDir(config, meta.id)) {
    this.config = config;
    this.dir = dir;
    this.eventsFile = path.join(this.dir, "events.jsonl");
    this.metaFile = path.join(this.dir, "meta.json");
    this.meta = meta;
    this.events = [];
    this.seen = new Set();
  }

  static create(config: FonsConfig, meta: SessionMeta, dir = sessionDir(config, meta.id)): SessionLedger {
    assertRecordingEnabled(config);
    ensureDir(path.dirname(dir));
    fs.mkdirSync(dir);
    const ledger = new SessionLedger(config, meta, dir);
    ledger.allowInitialEmpty = true;
    try {
      atomicWriteJson(ledger.metaFile, meta);
      return ledger;
    } catch (error) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Preserve the publication error; the caller still receives the failed create.
      }
      throw error;
    }
  }

  static open(config: FonsConfig, sessionId: string): SessionLedger {
    if (config.disabled) return SessionLedger.openReadOnly(config, sessionId);
    const dir = sessionDir(config, sessionId);
    const meta = readJson<SessionMeta | null>(path.join(dir, "meta.json"), null);
    if (!meta) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    assertSessionMeta(meta, sessionId);
    const ledger = new SessionLedger(config, meta);
    ledger.reload();
    return ledger;
  }

  static openReadOnly(config: FonsConfig, sessionId: string): SessionLedger {
    const dir = sessionDir(config, sessionId);
    const meta = readJson<SessionMeta | null>(path.join(dir, "meta.json"), null);
    if (!meta) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    assertSessionMeta(meta, sessionId);
    const ledger = new SessionLedger(config, meta);
    ledger.reloadReadOnly();
    return ledger;
  }

  reload(): void {
    if (this.config.disabled) {
      this.reloadReadOnly();
      return;
    }
    const release = acquireLock(path.join(this.dir, ".ledger.lock"));
    try {
      const issues = this.refreshLocked(true, true);
      if (!issues.length) atomicWriteJson(this.metaFile, this.meta);
    } finally {
      release();
    }
  }

  reloadReadOnly(): void {
    this.refreshLocked(true, false);
  }

  private refreshLocked(force = false, repair = true): string[] {
    const eventsStat = fs.existsSync(this.eventsFile) ? fs.statSync(this.eventsFile) : undefined;
    const size = eventsStat?.size ?? 0;
    const diskMeta = readJson<SessionMeta | null>(this.metaFile, null);
    const baseMeta = diskMeta ?? this.meta;
    let events = this.events;
    let issues = this.chainOk ? [] : validateChain(events, this.meta.id);

    if (
      force ||
      size !== this.eventsSize ||
      (eventsStat?.mtimeMs ?? -1) !== this.eventsMtimeMs ||
      (eventsStat?.ctimeMs ?? -1) !== this.eventsCtimeMs ||
      (eventsStat?.dev ?? -1) !== this.eventsDev ||
      (eventsStat?.ino ?? -1) !== this.eventsIno
    ) {
      if (repair) this.repairEventsFile();
      events = readJsonl<FonsEvent>(this.eventsFile, { strict: repair });
      issues = validateChain(events, this.meta.id);
      this.events = events;
      this.seen = new Set(
        events.flatMap((event) => (event.dedupe_key ? [event.dedupe_key] : [])),
      );
      this.checkpointCount = events.filter((event) => event.type === "checkpoint").length;
      const refreshedStat = fs.existsSync(this.eventsFile)
        ? fs.statSync(this.eventsFile)
        : undefined;
      this.eventsSize = refreshedStat?.size ?? 0;
      this.eventsMtimeMs = refreshedStat?.mtimeMs ?? -1;
      this.eventsCtimeMs = refreshedStat?.ctimeMs ?? -1;
      this.eventsDev = refreshedStat?.dev ?? -1;
      this.eventsIno = refreshedStat?.ino ?? -1;
    }

    if (!this.allowInitialEmpty) {
      if (!fs.existsSync(this.eventsFile)) {
        issues.push("events.jsonl is missing");
      } else if (!events.length) {
        issues.push("events.jsonl is empty");
      }
    }

    const last = events[events.length - 1];
    const endedPayload =
      last?.type === "session.end" && last.payload && typeof last.payload === "object"
        ? (last.payload as Record<string, unknown>)
        : undefined;
    const endedStatus =
      endedPayload?.status === "closed" || endedPayload?.status === "interrupted"
        ? endedPayload.status
        : undefined;
    const terminal = endedStatus !== undefined;
    const staleTerminal = !terminal && (baseMeta.status === "closed" || baseMeta.status === "interrupted");
    const {
      ended_at: _endedAt,
      close_reason: _closeReason,
      summary: _summary,
      ...openBaseMeta
    } = staleTerminal ? baseMeta : {};
    this.chainOk = issues.length === 0;
    this.meta = {
      ...baseMeta,
      ...openBaseMeta,
      event_count: events.length,
      last_seq: last?.seq ?? 0,
      last_hash: last?.hash ?? "",
      last_event_at: last?.ts_utc ?? baseMeta.started_at,
      checkpoints: this.checkpointCount,
      status: terminal ? endedStatus : "open",
      ...(terminal
        ? {
            ended_at: last.ts_utc,
            close_reason:
              typeof endedPayload?.reason === "string"
                ? endedPayload.reason
                : baseMeta.close_reason,
            ...(typeof endedPayload?.summary === "string"
              ? { summary: endedPayload.summary }
              : {}),
          }
        : staleTerminal
          ? {
              ended_at: undefined,
              close_reason: undefined,
              summary: undefined,
            }
          : {}),
    };
    return issues;
  }

  private repairEventsFile(): void {
    if (!fs.existsSync(this.eventsFile)) return;
    const size = fs.statSync(this.eventsFile).size;
    if (!size) return;
    const fd = fs.openSync(this.eventsFile, "r");
    try {
      const lastByte = Buffer.alloc(1);
      fs.readSync(fd, lastByte, 0, 1, size - 1);
      if (lastByte[0] === 10) return;
    } finally {
      fs.closeSync(fd);
    }

    const raw = fs.readFileSync(this.eventsFile);
    const lastNewline = raw.lastIndexOf(0x0a);
    const tail = raw.subarray(lastNewline + 1).toString("utf8").trim();
    if (!tail) {
      fs.appendFileSync(this.eventsFile, "\n");
      return;
    }
    try {
      JSON.parse(tail);
      // Valid JSON without a trailing newline: just add one.
      fs.appendFileSync(this.eventsFile, "\n");
    } catch {
      // Torn write after a crash: drop the incomplete tail.
      fs.truncateSync(this.eventsFile, lastNewline + 1);
    }
  }

  verify(): LedgerVerification {
    if (this.config.disabled) return this.verifyReadOnly();
    this.reload();
    return {
      ok: this.chainOk,
      session_id: this.meta.id,
      events: this.events.length,
      issues: this.chainOk ? [] : validateChain(this.events),
    };
  }

  verifyReadOnly(options: { checkMeta?: boolean } = {}): LedgerVerification {
    this.reloadReadOnly();
    const issues = this.readOnlyIssues(options.checkMeta !== false);
    return {
      ok: issues.length === 0,
      session_id: this.meta.id,
      events: this.events.length,
      issues,
    };
  }

  private readOnlyIssues(checkMeta: boolean): string[] {
    const issues = validateChain(this.events, this.meta.id);
    if (!fs.existsSync(this.eventsFile)) {
      issues.push("events.jsonl is missing");
    } else {
      if (!this.events.length) issues.push("events.jsonl is empty");
      const raw = fs.readFileSync(this.eventsFile, "utf8");
      const lines = raw.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index].trim();
        if (!line) continue;
        try {
          JSON.parse(line);
        } catch {
          issues.push(`invalid JSON at line ${index + 1}`);
        }
      }
      if (raw.length && !raw.endsWith("\n")) {
        issues.push("events.jsonl has no trailing newline; final event may be torn");
      }
    }
    if (checkMeta) {
      const diskMeta = readJson<unknown>(this.metaFile, null);
      if (!isSessionMeta(diskMeta, path.basename(this.dir))) {
        issues.push("meta.json is missing or invalid");
      } else {
        const last = this.events[this.events.length - 1];
        if (diskMeta.event_count !== this.events.length) {
          issues.push("meta event count does not match ledger");
        }
        if (diskMeta.last_seq !== (last?.seq ?? 0)) {
          issues.push("meta sequence does not match ledger tip");
        }
        if (diskMeta.last_hash !== (last?.hash ?? "")) {
          issues.push("meta hash does not match ledger tip");
        }
      }
    }
    return issues;
  }

  hasDedupeKey(key: string | undefined): boolean {
    return Boolean(key && this.seen.has(key));
  }

  append(
    type: EventType | string,
    payload: unknown,
    options: AppendEventOptions = {},
  ): FonsEvent | null {
    return this.appendWithMeta(type, payload, options);
  }

  private appendWithMeta(
    type: EventType | string,
    payload: unknown,
    options: AppendEventOptions,
    metaPatch?: (meta: SessionMeta, event: FonsEvent) => Partial<SessionMeta>,
    afterCommit?: (event: FonsEvent) => void,
  ): FonsEvent | null {
    if (this.config.disabled) return null;

    assertValidEventType(type, options.internal === true);

    ensureDir(this.dir);
    const release = acquireLock(path.join(this.dir, ".ledger.lock"));
    try {
      const issues = this.refreshLocked();
      if (issues.length) {
        throw new Error(
          `Refusing to append to a session with a broken hash chain: ${this.meta.id}. Run "fons-mnemosyne doctor".`,
        );
      }
      if (this.meta.status !== "open") {
        throw new SessionClosedError(this.meta.id, this.meta.status, type);
      }
      if (options.dedupeKey && this.seen.has(options.dedupeKey)) {
        atomicWriteJson(this.metaFile, this.meta);
        return null;
      }

      let storedPayload = maybeBlob(this.config, payload ?? {}) as JsonValue;
      let serialized = canonicalJson(storedPayload);
      if (Buffer.byteLength(serialized, "utf8") > this.config.maxEventBytes) {
        storedPayload = storeBlob(this.config, serialized);
        serialized = canonicalJson(storedPayload);
      }

      const seq = this.meta.last_seq + 1;
      const base = {
        schema: 1 as const,
        event_id: newId("evt"),
        session_id: this.meta.id,
        seq,
        ts_utc: nowIso(),
        ts_source: options.tsSource,
        type,
        payload: storedPayload,
        dedupe_key: options.dedupeKey,
        prev_hash: this.meta.last_hash ?? "",
      };
      const event: FonsEvent = {
        ...base,
        hash: sha256(canonicalJson(base)),
      };

      appendJsonl(this.eventsFile, event, this.config.fsync);
      this.allowInitialEmpty = false;
      const appendedStat = fs.statSync(this.eventsFile);
      this.eventsSize = appendedStat.size;
      this.eventsMtimeMs = appendedStat.mtimeMs;
      this.eventsCtimeMs = appendedStat.ctimeMs;
      this.eventsDev = appendedStat.dev;
      this.eventsIno = appendedStat.ino;

      const nextMeta: SessionMeta = {
        ...this.meta,
        event_count: this.meta.event_count + 1,
        last_seq: seq,
        last_hash: event.hash,
        last_event_at: event.ts_utc,
        checkpoints: this.meta.checkpoints + (type === "checkpoint" ? 1 : 0),
        ...metaPatch?.(this.meta, event),
      };
      this.meta = nextMeta;
      this.events.push(event);
      if (event.dedupe_key) this.seen.add(event.dedupe_key);
      if (type === "checkpoint") this.checkpointCount++;
      atomicWriteJson(this.metaFile, nextMeta);
      afterCommit?.(event);
      return event;
    } finally {
      release();
    }
  }

  updateMeta(patch: Partial<SessionMeta>): SessionMeta {
    assertRecordingEnabled(this.config);
    const release = acquireLock(path.join(this.dir, ".ledger.lock"));
    try {
      const issues = this.refreshLocked();
      if (issues.length) {
        throw new Error(
          `Refusing to update a session with a broken hash chain: ${this.meta.id}. Run "fons-mnemosyne doctor".`,
        );
      }
      this.meta = { ...this.meta, ...patch };
      atomicWriteJson(this.metaFile, this.meta);
      return this.meta;
    } finally {
      release();
    }
  }

  lastEvent(type?: string): FonsEvent | undefined {
    if (!type) return this.events[this.events.length - 1];
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].type === type) return this.events[i];
    }
    return undefined;
  }

  checkpoint(
    note: string,
    summary?: string,
    afterCommit?: (event: FonsEvent) => void,
  ): FonsEvent | null {
    return this.appendWithMeta(
      "checkpoint",
      { note, summary },
      {},
      summary === undefined ? undefined : () => ({ summary }),
      afterCommit,
    );
  }

  close(status: "closed" | "interrupted", summary?: string, reason?: string): FonsEvent | null {
    return this.appendWithMeta(
      "session.end",
      { status, summary, reason },
      { internal: true },
      (meta, event) => ({
        status,
        ended_at: event.ts_utc,
        summary: summary ?? meta.summary,
        close_reason: reason,
      }),
    );
  }

  setStatus(status: SessionMeta["status"]): void {
    this.updateMeta({ status });
  }
}

export function verifyAllSessions(config: FonsConfig): LedgerVerification[] {
  const results: LedgerVerification[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(config.paths.sessions, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return results;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.name.startsWith("ses_")) continue;
    if (!entry.isDirectory()) {
      results.push({
        ok: false,
        session_id: entry.name,
        events: 0,
        issues: ["Session entry is not a directory"],
      });
      continue;
    }
    try {
      results.push(SessionLedger.openReadOnly(config, entry.name).verifyReadOnly());
    } catch (error) {
      results.push({
        ok: false,
        session_id: entry.name,
        events: 0,
        issues: [error instanceof Error ? error.message : String(error)],
      });
    }
  }
  return results;
}
