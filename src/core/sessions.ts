import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { SessionMeta, FonsConfig, StartSessionOptions } from "./types.js";
import {
  ensureWorkspace,
  externalSessionFile,
  sessionDir,
  sessionFile,
} from "./config.js";
import { SessionClosedError, SessionLedger, assertRecordingEnabled } from "./ledger.js";
import { isSessionMeta } from "./session-meta.js";
import { renderRecoveryMarkdown, renderSessionMarkdown } from "./markdown.js";
import {
  atomicWriteJson,
  acquireLock,
  ensureDir,
  formatLocal,
  nowIso,
  readJson,
  readJsonl,
  truncate,
} from "./util.js";
import type { FonsEvent } from "./types.js";
import { visibleSessionView } from "./visibility.js";
import { ensurePagesForSession } from "./pages.js";

export interface RecoveryResult {
  session_id: string;
  session_dir: string;
  full_markdown_file: string;
  recovery_file: string;
  latest_file?: string;
  latest_full_markdown_file?: string;
  status: SessionMeta["status"];
  last_event_at: string;
  stale: boolean;
}

const RECOVERY_LOCK_FILE = ".recovery.lock";
const CURRENT_STATE_LOCK_FILE = ".current.lock";

function recoveryLockFile(config: FonsConfig): string {
  return path.join(config.paths.state, RECOVERY_LOCK_FILE);
}

function currentStateLockFile(config: FonsConfig): string {
  return path.join(config.paths.state, CURRENT_STATE_LOCK_FILE);
}

function releaseLocks(releases: Array<() => void>): void {
  const errors: unknown[] = [];
  for (const release of releases.reverse()) {
    try {
      release();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to release acquired locks");
  }
}

export function newSessionId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  return `ses_${stamp}_${crypto.randomBytes(3).toString("hex")}`;
}

export function startSession(config: FonsConfig, options: StartSessionOptions = {}): SessionLedger {
  assertRecordingEnabled(config);
  ensureWorkspace(config);
  if (options.externalId) {
    return withExternalSessionLock(config, options.externalId, () =>
      startSessionLocked(config, options),
    );
  }
  return startSessionLocked(config, options);
}

function withExternalSessionLock<T>(
  config: FonsConfig,
  externalId: string,
  operation: () => T,
): T {
  const release = acquireLock(`${externalSessionFile(config, externalId)}.lock`, {
    timeoutMs: 30_000,
  });
  try {
    return operation();
  } finally {
    release();
  }
}

function startSessionLocked(config: FonsConfig, options: StartSessionOptions): SessionLedger {
  if (options.externalId) {
    const existing = findByExternalId(config, options.externalId);
    if (existing && existing.meta.status === "open") {
      recoverOpenSessions(config, { sessionId: existing.meta.id, force: true });
      setCurrentSession(config, existing.meta.id);
      return existing;
    }
  }

  // A new session must not start until interrupted sessions have complete,
  // system-generated Markdown and recovery views.
  recoverOpenSessions(config, { force: true });

  const startedAt = nowIso();
  const title =
    options.title?.trim() ||
    `Session ${formatLocal(startedAt)} · ${config.workspaceName}`;
  const meta: SessionMeta = {
    schema: 1,
    id: newSessionId(),
    workspace_id: config.workspaceId,
    workspace_root: config.workspaceRoot,
    external_id: options.externalId,
    title,
    agent: options.agent,
    model: options.model,
    started_at: startedAt,
    last_event_at: startedAt,
    status: "open",
    event_count: 0,
    last_seq: 0,
    last_hash: "",
    checkpoints: 0,
    tags: options.tags,
    parent_id: options.parentId,
  };

  const stagingDir = path.join(
    config.paths.sessions,
    `.staging-${meta.id}-${crypto.randomBytes(3).toString("hex")}`,
  );
  const finalDir = sessionDir(config, meta.id);
  let stagingLedger: SessionLedger | undefined;
  try {
    stagingLedger = SessionLedger.create(config, meta, stagingDir);
    stagingLedger.append("session.start", {
      title,
      workspace: config.workspaceRoot,
      workspace_id: config.workspaceId,
      agent: options.agent,
      model: options.model,
      external_id: options.externalId,
      parent_id: options.parentId,
    }, { internal: true });
    fs.renameSync(stagingDir, finalDir);
  } catch (error) {
    let durableStart = false;
    try {
      durableStart = Boolean(
        stagingLedger?.lastEvent("session.start") &&
        isSessionMeta(readJson<unknown>(stagingLedger.metaFile, null), meta.id) &&
        stagingLedger.verifyReadOnly({ checkMeta: false }).ok &&
        !fs.existsSync(finalDir),
      );
    } catch {
      durableStart = false;
    }
    if (durableStart) {
      try {
        fs.renameSync(stagingDir, finalDir);
      } catch (publicationError) {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // Preserve both failures when staging cleanup is also unavailable.
        }
        throw new AggregateError([error, publicationError], "Failed to create session and publish its durable first event");
      }
    } else {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Failed to create session and clean up staging data");
      }
    }
    throw error;
  }
  const ledger = SessionLedger.open(config, meta.id);
  setCurrentSession(config, meta.id);
  if (options.externalId) {
    writeExternalMap(config, options.externalId, meta.id);
  }
  return ledger;
}

export function getSession(config: FonsConfig, sessionId: string): SessionLedger {
  return SessionLedger.open(config, sessionId);
}

export function maybeGetSession(config: FonsConfig, sessionId: string): SessionLedger | null {
  try {
    return SessionLedger.open(config, sessionId);
  } catch {
    return null;
  }
}

export function maybeGetSessionReadOnly(
  config: FonsConfig,
  sessionId: string,
): SessionLedger | null {
  try {
    return SessionLedger.openReadOnly(config, sessionId);
  } catch {
    return null;
  }
}

export function getVerifiedSessionReadOnly(
  config: FonsConfig,
  sessionId: string,
  options: { checkMeta?: boolean } = {},
): SessionLedger {
  const ledger = SessionLedger.openReadOnly(config, sessionId);
  const verification = ledger.verifyReadOnly(options);
  if (!verification.ok) {
    throw new Error(
      `Session ${sessionId} failed read-only verification: ${verification.issues.slice(0, 3).join("; ")}`,
    );
  }
  return ledger;
}

export function maybeGetVerifiedSessionReadOnly(
  config: FonsConfig,
  sessionId: string,
  options: { checkMeta?: boolean } = {},
): SessionLedger | null {
  try {
    return getVerifiedSessionReadOnly(config, sessionId, options);
  } catch {
    return null;
  }
}

export function findByExternalId(config: FonsConfig, externalId: string): SessionLedger | null {
  const file = externalSessionFile(config, externalId);
  const map = readJson<{ session_id?: string; external_id?: string }>(file, {});
  if (map.session_id) {
    const ledger = maybeGetSession(config, map.session_id);
    if (ledger) return ledger;
  }
  // Fallback scan in case the map file was lost.
  const sessions = listSessions(config);
  const match = sessions.find((s) => s.external_id === externalId);
  if (!match) return null;
  const ledger = maybeGetSession(config, match.id);
  if (ledger) writeExternalMap(config, externalId, ledger.meta.id);
  return ledger;
}

export function ensureSessionForExternal(
  config: FonsConfig,
  externalId: string,
  options: Omit<StartSessionOptions, "externalId"> = {},
): SessionLedger {
  assertRecordingEnabled(config);
  ensureWorkspace(config);
  return withExternalSessionLock(config, externalId, () =>
    ensureSessionForExternalLocked(config, externalId, options),
  );
}

function ensureSessionForExternalLocked(
  config: FonsConfig,
  externalId: string,
  options: Omit<StartSessionOptions, "externalId">,
): SessionLedger {
  const existing = findByExternalId(config, externalId);
  if (existing && existing.meta.status === "open") {
    recoverOpenSessions(config, { sessionId: existing.meta.id, force: true });
    const patch: Partial<SessionMeta> = {};
    if (options.title && options.title !== existing.meta.title) patch.title = options.title;
    if (options.agent && options.agent !== existing.meta.agent) patch.agent = options.agent;
    if (options.model && options.model !== existing.meta.model) patch.model = options.model;
    if (Object.keys(patch).length) existing.updateMeta(patch);
    setCurrentSession(config, existing.meta.id);
    return existing;
  }
  return startSessionLocked(config, { ...options, externalId });
}

function writeExternalMap(config: FonsConfig, externalId: string, sessionId: string): void {
  ensureDir(path.join(config.paths.state, "external"));
  atomicWriteJson(externalSessionFile(config, externalId), {
    external_id: externalId,
    session_id: sessionId,
    updated_at: nowIso(),
  });
}

function readSessionEntries(config: FonsConfig): fs.Dirent[] {
  try {
    return fs.readdirSync(config.paths.sessions, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function listSessions(config: FonsConfig): SessionMeta[] {
  const entries = readSessionEntries(config);
  const sessions: SessionMeta[] = [];
  for (const entry of entries) {
    if (!entry.name.startsWith("ses_") || !entry.isDirectory()) continue;
    const meta = readJson<unknown>(
      path.join(config.paths.sessions, entry.name, "meta.json"),
      null,
    );
    if (isSessionMeta(meta, entry.name)) sessions.push(meta);
  }
  sessions.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  return sessions;
}

function listSessionsStrict(config: FonsConfig): SessionMeta[] {
  const sessions: SessionMeta[] = [];
  for (const entry of readSessionEntries(config)) {
    if (!entry.name.startsWith("ses_")) continue;
    if (!entry.isDirectory()) {
      throw new Error(`Invalid session entry ${entry.name}: not a directory`);
    }
    const metaFile = path.join(config.paths.sessions, entry.name, "meta.json");
    let meta: unknown;
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as unknown;
    } catch (error) {
      throw new Error(
        `Invalid session metadata for ${entry.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isSessionMeta(meta, entry.name)) {
      throw new Error(`Invalid session metadata for ${entry.name}`);
    }
    sessions.push(meta);
  }
  sessions.sort((a, b) => a.id.localeCompare(b.id));
  return sessions;
}

export function listVisibleSessions(config: FonsConfig): SessionMeta[] {
  return listSessions(config).flatMap((meta) => {
    const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id);
    return ledger ? [visibleSessionView(config, ledger).meta] : [];
  });
}

export function listOpenSessions(config: FonsConfig, excludeSessionId?: string): SessionMeta[] {
  return listSessions(config).filter(
    (s) => s.status === "open" && s.id !== excludeSessionId,
  );
}

export function getCurrentSessionId(config: FonsConfig): string | undefined {
  const state = readJson<{ session_id?: string }>(
    path.join(config.paths.state, "current.json"),
    {},
  );
  return state.session_id;
}

export function getCurrentSession(config: FonsConfig): SessionMeta | null {
  const sessionId = getCurrentSessionId(config);
  if (!sessionId) return null;
  const ledger = maybeGetVerifiedSessionReadOnly(config, sessionId);
  return ledger ? visibleSessionView(config, ledger).meta : null;
}

function clearCurrentIfNotOpen(config: FonsConfig): void {
  const observedSessionId = getCurrentSessionId(config);
  if (!observedSessionId) return;

  const release = acquireLock(currentStateLockFile(config));
  try {
    const selectedSessionId = getCurrentSessionId(config);
    if (!selectedSessionId || selectedSessionId !== observedSessionId) return;

    const meta = readJson<SessionMeta | null>(
      path.join(sessionDir(config, selectedSessionId), "meta.json"),
      null,
    );
    // A selector that changed current.json while metadata was being read must
    // win over this cleanup. All in-process selectors share the same lock.
    if (getCurrentSessionId(config) !== selectedSessionId) return;
    if (!isSessionMeta(meta, selectedSessionId) || meta.status !== "open") {
      try {
        fs.rmSync(path.join(config.paths.state, "current.json"), { force: true });
      } catch {
        // Current-session cleanup is best-effort; the ledger remains authoritative.
      }
    }
  } finally {
    release();
  }
}

export function setCurrentSession(config: FonsConfig, sessionId: string): void {
  assertRecordingEnabled(config);
  const release = acquireLock(currentStateLockFile(config));
  try {
    atomicWriteJson(path.join(config.paths.state, "current.json"), {
      session_id: sessionId,
      updated_at: nowIso(),
    });
  } finally {
    release();
  }
}

export function clearCurrentSession(config: FonsConfig): void {
  assertRecordingEnabled(config);
  const release = acquireLock(currentStateLockFile(config));
  try {
    try {
      fs.rmSync(path.join(config.paths.state, "current.json"), { force: true });
    } catch {
      // ignore
    }
  } finally {
    release();
  }
}

export function checkpointSession(
  config: FonsConfig,
  sessionId: string,
  note: string,
  summary?: string,
): { session: SessionMeta; event: FonsEvent | null; markdown_file: string } {
  assertRecordingEnabled(config);
  const ledger = getSession(config, sessionId);
  const markdownFile = sessionFile(config, sessionId, "session.md");
  let session = ledger.meta;
  const event = ledger.checkpoint(note, summary, () => {
    const view = visibleSessionView(config, ledger);
    session = view.meta;
    const markdown = renderSessionMarkdown(config, view.meta, view.events);
    ensureDir(path.dirname(markdownFile));
    fs.writeFileSync(markdownFile, markdown, "utf8");
    setCurrentSession(config, sessionId);
  });
  return { session, event, markdown_file: markdownFile };
}

export function closeSession(
  config: FonsConfig,
  sessionId: string,
  options: { summary?: string; reason?: string; status?: "closed" | "interrupted" } = {},
): { session: SessionMeta; markdown_file: string } {
  assertRecordingEnabled(config);
  const ledger = getSession(config, sessionId);
  const status = options.status ?? "closed";
  try {
    ledger.close(status, options.summary, options.reason);
  } catch (error) {
    // session.end may already be durable even when a derived write failed.
    // Retrying must finalize that terminal ledger, never append a second end.
    if (
      !(error instanceof SessionClosedError) ||
      error.sessionId !== sessionId ||
      (error.status !== "closed" && error.status !== "interrupted")
    ) {
      throw error;
    }
  }

  const view = visibleSessionView(config, ledger);
  const summary = view.meta.summary;
  const summaryFile = sessionFile(config, sessionId, "summary.md");
  if (summary !== undefined) {
    fs.writeFileSync(summaryFile, summary, "utf8");
  } else {
    fs.rmSync(summaryFile, { force: true });
  }

  const markdown = renderSessionMarkdown(config, view.meta, view.events);
  const markdownFile = sessionFile(config, sessionId, "session.md");
  ensureDir(path.dirname(markdownFile));
  fs.writeFileSync(markdownFile, markdown, "utf8");
  ensurePagesForSession(config, view.meta, { force: true });

  const recoveryFile = path.join(config.paths.recovery, `${sessionId}.md`);
  if (view.meta.status === "closed") {
    fs.rmSync(recoveryFile, { force: true });
    recoverOpenSessions(config, { force: true });
  } else {
    recoverOpenSessions(config, { sessionId, force: true });
  }
  clearCurrentIfNotOpen(config);
  return { session: view.meta, markdown_file: markdownFile };
}

export function regenerateSessionMarkdown(config: FonsConfig, sessionId: string): string {
  assertRecordingEnabled(config);
  const ledger = getVerifiedSessionReadOnly(config, sessionId);
  const view = visibleSessionView(config, ledger);
  const markdown = renderSessionMarkdown(config, view.meta, view.events);
  const file = sessionFile(config, sessionId, "session.md");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, markdown, "utf8");
  return file;
}

export function recoverOpenSessions(
  config: FonsConfig,
  options: { sessionId?: string; excludeSessionId?: string; gapMs?: number; force?: boolean } = {},
): RecoveryResult[] {
  assertRecordingEnabled(config);
  // Snapshotting, per-session revalidation, orphan cleanup, and index publication
  // are one workspace-serialized operation. A later pass cannot publish a view
  // that an earlier stale snapshot subsequently removes.
  const releaseRecovery = acquireLock(recoveryLockFile(config));
  try {
    return recoverOpenSessionsLocked(config, options);
  } finally {
    releaseRecovery();
  }
}

function recoverOpenSessionsLocked(
  config: FonsConfig,
  options: { sessionId?: string; excludeSessionId?: string; gapMs?: number; force?: boolean },
): RecoveryResult[] {
  const gapMs = options.gapMs ?? config.recoveryGapMs;
  const now = Date.now();
  const allSessions = listSessionsStrict(config);
  if (options.sessionId && !allSessions.some((session) => session.id === options.sessionId)) {
    throw new Error(`Session not found: ${options.sessionId}`);
  }
  const verified = new Map<string, SessionLedger>();
  const aggregateSessions: SessionMeta[] = [];
  const results: RecoveryResult[] = [];
  const aggregateResults: RecoveryResult[] = [];
  const releases: Array<() => void> = [];
  try {
    for (const meta of allSessions) {
      if (meta.id === options.excludeSessionId) continue;
      const dir = sessionDir(config, meta.id);
      releases.push(acquireLock(path.join(dir, ".ledger.lock")));
    }

    for (const meta of allSessions) {
      if (meta.id === options.excludeSessionId) continue;
      let ledger: SessionLedger;
      try {
        ledger = SessionLedger.openReadOnly(config, meta.id);
      } catch (error) {
        throw new Error(
          `Session ${meta.id} cannot be recovered: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const verification = ledger.verifyReadOnly({ checkMeta: false });
      if (!verification.ok) {
        throw new Error(
          `Session ${meta.id} failed read-only verification: ${verification.issues.slice(0, 3).join("; ")}`,
        );
      }
      atomicWriteJson(path.join(sessionDir(config, meta.id), "meta.json"), ledger.meta);
      verified.set(meta.id, ledger);
      if (ledger.meta.status === "open" || ledger.meta.status === "interrupted" || meta.id === options.sessionId) {
        aggregateSessions.push(ledger.meta);
      }
    }
    aggregateSessions.sort((a, b) => a.id.localeCompare(b.id));

    for (const meta of aggregateSessions) {
      const ledger = verified.get(meta.id)!;
      const view = visibleSessionView(config, ledger);
      const stale = now - Date.parse(view.meta.last_event_at) >= gapMs;
      if (!options.force && options.sessionId && !stale) {
        // Explicit session recovery is still allowed; only skip when not forced.
      }

      // Always materialize the complete session view first. The shorter
      // recovery view is an index into it, not a replacement for the transcript.
      const fullMarkdown = renderSessionMarkdown(config, view.meta, view.events);
      const fullFile = sessionFile(config, meta.id, "session.md");
      ensureDir(path.dirname(fullFile));
      fs.writeFileSync(fullFile, fullMarkdown, "utf8");

      const markdown = renderRecoveryMarkdown(config, view.meta, view.events, { stale });
      const file = path.join(config.paths.recovery, `${meta.id}.md`);
      ensureDir(config.paths.recovery);
      if (view.meta.status !== "open" && view.meta.status !== "interrupted") {
        fs.rmSync(file, { force: true });
        continue;
      }
      fs.writeFileSync(file, markdown, "utf8");
      const result: RecoveryResult = {
        session_id: meta.id,
        session_dir: sessionDir(config, meta.id),
        full_markdown_file: fullFile,
        recovery_file: file,
        status: view.meta.status,
        last_event_at: view.meta.last_event_at,
        stale,
      };
      aggregateResults.push(result);
      if (!options.sessionId || meta.id === options.sessionId) results.push(result);
    }

    // Revalidate the current recoverable set before deleting derived views. This also
    // protects a newly visible open or interrupted session if the directory snapshot was old.
    const currentRecoverableSessionIds = new Set(
      [...verified.values()]
        .filter((ledger) => (
          (ledger.meta.status === "open" || ledger.meta.status === "interrupted") &&
          ledger.meta.id !== options.excludeSessionId
        ))
        .map((ledger) => ledger.meta.id),
    );
    const recoveredSessionIds = new Set(
      aggregateResults.map((result) => result.session_id),
    );
    let recoveryEntries: fs.Dirent[] = [];
    try {
      recoveryEntries = fs.readdirSync(config.paths.recovery, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const entry of recoveryEntries) {
      if (!entry.name.startsWith("ses_") || !entry.name.endsWith(".md")) continue;
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const sessionId = entry.name.slice(0, -3);
      if (recoveredSessionIds.has(sessionId)) continue;
      if (currentRecoverableSessionIds.has(sessionId)) continue;
      try {
        fs.rmSync(path.join(config.paths.recovery, entry.name), { force: true });
      } catch {
        // Recovery views are derived and will be cleaned up on a later pass.
      }
    }
    aggregateResults.sort((a, b) => Date.parse(b.last_event_at) - Date.parse(a.last_event_at));
    if (aggregateResults.length) {
      const latest = aggregateResults[0];
      const latestFile = path.join(config.paths.recovery, "latest.md");
      const header =
        aggregateResults.length > 1
          ? `> Recovery sessions: ${aggregateResults
              .map((result) => `\`${result.session_id}\` (${formatLocal(result.last_event_at)})`)
              .join(", ")}\n\n`
          : "";
      const body = fs.readFileSync(latest.recovery_file, "utf8");
      fs.writeFileSync(latestFile, header + body, "utf8");
      latest.latest_file = latestFile;
      atomicWriteJson(path.join(config.paths.recovery, "index.json"), {
        generated_at: nowIso(),
        latest: latest.session_id,
        sessions: aggregateResults,
      });
      if (options.sessionId) {
        for (const result of results) {
          result.latest_file = latestFile;
          result.latest_full_markdown_file = latest.full_markdown_file;
        }
      } else {
        latest.latest_full_markdown_file = latest.full_markdown_file;
      }
    } else {
      try {
        fs.rmSync(path.join(config.paths.recovery, "latest.md"), { force: true });
        fs.rmSync(path.join(config.paths.recovery, "index.json"), { force: true });
      } catch {
        // Recovery views are derived and will be rebuilt on the next pass.
      }
    }
  } finally {
    releaseLocks(releases);
  }

  results.sort((a, b) => Date.parse(b.last_event_at) - Date.parse(a.last_event_at));
  clearCurrentIfNotOpen(config);
  return results;
}

export function findSessionsInRange(
  config: FonsConfig,
  fromMs: number,
  toMs: number,
): SessionMeta[] {
  return listSessions(config).filter((s) => {
    const start = Date.parse(s.started_at);
    const end = Date.parse(s.ended_at ?? s.last_event_at);
    return end >= fromMs && start <= toMs;
  });
}

export function sessionEventsInRange(
  config: FonsConfig,
  meta: SessionMeta,
  fromMs: number,
  toMs: number,
): FonsEvent[] {
  const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false });
  if (!ledger) return [];
  return visibleSessionView(config, ledger).events.filter((e) => {
    const ts = Date.parse(e.ts_utc);
    return ts >= fromMs && ts <= toMs;
  });
}

export function sessionStats(config: FonsConfig, meta: SessionMeta): Record<string, unknown> {
  const ledger = maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false });
  const view = ledger ? visibleSessionView(config, ledger) : undefined;
  const pagesFile = sessionFile(config, meta.id, "pages.jsonl");
  const pages = readJsonl<unknown>(pagesFile).length;
  return {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    started_at: meta.started_at,
    ended_at: meta.ended_at,
    last_event_at: view?.meta.last_event_at ?? meta.last_event_at,
    events: view?.events.length ?? meta.event_count,
    checkpoints: view?.meta.checkpoints ?? meta.checkpoints,
    pages,
    summary: view?.meta.summary ? truncate(view.meta.summary, 300) : undefined,
  };
}
