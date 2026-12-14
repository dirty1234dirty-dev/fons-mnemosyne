import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

export function nowIso(): string {
  return new Date().toISOString();
}

export function nowMs(): number {
  return Date.now();
}

export function newId(prefix: string): string {
  const time = Date.now().toString(36).padStart(9, "0");
  const rand = crypto.randomBytes(6).toString("hex");
  return `${prefix}_${time}${rand}`;
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function shortHash(input: string, length = 10): string {
  return sha256(input).slice(0, length);
}

export function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => stableValue(v));
  if (value && typeof value === "object") {
    if (Buffer.isBuffer(value)) return value.toString("base64");
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v === undefined) continue;
      out[key] = stableValue(v);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function sameFileIdentity(left: fs.Stats, right: fs.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function removeFileIfSame(file: string, identity: fs.Stats, attempts = 3): boolean {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const current = fs.statSync(file);
      if (!sameFileIdentity(current, identity)) return true;
      fs.rmSync(file, { force: true });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      if (attempt + 1 < attempts) sleepSync(1 << attempt);
    }
  }
  return false;
}

function removeFileBestEffort(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Cleanup must never turn a completed publication into a reported failure.
  }
}

export function fileExists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function dirExists(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

export function readFileSnapshot(file: string): Buffer | undefined {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function restoreFileSnapshot(file: string, snapshot: Buffer | undefined): void {
  if (snapshot === undefined) {
    fs.rmSync(file, { force: true });
    return;
  }
  try {
    atomicWrite(file, snapshot);
  } catch {
    // Rollback must still work when atomic rename is the failing component.
    fs.writeFileSync(file, snapshot);
  }
}

export function readTextFile(file: string, fallback = ""): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

const ATOMIC_WRITE_RETRIES = 1;

export function atomicWrite(file: string, data: string | Buffer): void {
  ensureDir(path.dirname(file));
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  let backup: string | undefined;
  try {
    fs.writeFileSync(tmp, data);
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (replaceError) {
      // Windows can transiently reject replacement. Keep the old target at its
      // original name and take a hard-link snapshot before retrying; renaming
      // the target away would create a crash window with no metadata at all.
      const candidateBackup = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.bak`;
      try {
        fs.linkSync(file, candidateBackup);
        backup = candidateBackup;
      } catch {
        // The target is still continuously present even if a backup cannot be
        // linked (for example on a filesystem without hard-link support).
      }
      let lastError = replaceError;
      for (let attempt = 0; attempt < ATOMIC_WRITE_RETRIES; attempt++) {
        sleepSync(1 << attempt);
        try {
          fs.renameSync(tmp, file);
          return;
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError;
    }
  } finally {
    removeFileBestEffort(tmp);
    if (backup) removeFileBestEffort(backup);
  }
}

export function atomicWriteJson(file: string, value: unknown): void {
  atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
}

function writeAllSync(fd: number, bytes: Buffer, action: string): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0 || written > bytes.length - offset) {
      throw new Error(`Short write while ${action}`);
    }
    offset += written;
  }
}

function readExactlySync(fd: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const read = fs.readSync(fd, bytes, offset, length - offset, 0);
    if (read <= 0) throw new Error("Unexpected end of lock candidate");
    offset += read;
  }
  return bytes;
}

export function appendJsonl(file: string, value: unknown, fsync = false): void {
  ensureDir(path.dirname(file));
  const bytes = Buffer.from(JSON.stringify(value) + "\n", "utf8");
  const fd = fs.openSync(file, "a");
  try {
    writeAllSync(fd, bytes, `appending JSONL: ${file}`);
    if (fsync) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function readJsonl<T>(file: string, options: { strict?: boolean } = {}): T[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    if (options.strict) throw error;
    return [];
  }
  const out: T[] = [];
  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      if (options.strict) throw new Error(`Invalid JSON at ${file}:${index + 1}`);
      // A torn final line can happen after a crash. Ignore it; the next append
      // starts on a fresh line because appendJsonl always writes a newline.
    }
  }
  return out;
}

export function safeName(name: string, fallback = "item"): string {
  const cleaned = name
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 80);
  return cleaned || fallback;
}

export function isCjk(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (isCjk(char)) cjk++;
    else other++;
  }
  return Math.ceil(cjk + other / 4);
}

export function truncate(text: string, maxChars: number, suffix = "\n\n…（已截斷，完整內容見事件帳本）"): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
}

/** Short single-line clip for tables and CLI lists. */
export function clip(text: string, maxChars: number, suffix = "…"): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, Math.max(0, maxChars - suffix.length)).trimEnd() + suffix;
}

export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor((maxChars - 20) / 2);
  return text.slice(0, half) + "\n…（省略）…\n" + text.slice(-half);
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

const TOOL_MARKUP_TAG_RE = /<\/?[^\w<>\n]{0,5}DSML[^\w<>\n]{0,5}[^\n>]{0,200}>?/gi;
const TOOL_MARKUP_BAR_RE = /[^\w<>\s]{1,5}DSML[^\w<>\s]{1,5}[ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*>?/gi;
const REDACTED_TOOL_MARKUP = "[redacted tool-call markup]";

/**
 * Neutralises leaked provider tool-call markup (DeepSeek DSML tokens in any
 * bar form) in prompt-facing text. The ledger keeps the raw event; derived
 * views and tool results must not replay the token or the model imitates it.
 */
export function defangToolMarkup(text: string): string {
  if (!text || !/DSML/i.test(text)) return text;
  return text
    .replace(TOOL_MARKUP_TAG_RE, REDACTED_TOOL_MARKUP)
    .replace(TOOL_MARKUP_BAR_RE, REDACTED_TOOL_MARKUP);
}

export function defangToolMarkupDeep<T>(value: T): T {
  if (typeof value === "string") return defangToolMarkup(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => defangToolMarkupDeep(item)) as unknown as T;
  if (value && typeof value === "object") {
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = defangToolMarkupDeep(item);
    }
    return out as T;
  }
  return value;
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function compact<T>(values: Array<T | null | undefined>): T[] {
  return values.filter((v): v is T => v !== null && v !== undefined);
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

export interface TimeRange {
  from: string;
  to: string;
  fromMs: number;
  toMs: number;
}

/**
 * Parse a user supplied time range. Date-only values use the local timezone:
 * from = local 00:00:00.000, to = local 23:59:59.999. Values with a time or
 * timezone are parsed as-is. Everything is stored as UTC ISO strings.
 */
export function parseTimeRange(fromInput: string, toInput: string): TimeRange {
  const from = parseEndpoint(fromInput, "start");
  const to = parseEndpoint(toInput, "end");
  if (!from || !to) {
    throw new Error(`Invalid time range: ${fromInput} .. ${toInput}`);
  }
  if (from.getTime() > to.getTime()) {
    throw new Error(`Time range is reversed: ${fromInput} .. ${toInput}`);
  }
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    fromMs: from.getTime(),
    toMs: to.getTime(),
  };
}

export function parseEndpoint(value: string, edge: "start" | "end"): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isDateOnly(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    if (!y || !m || !d) return null;
    const date = new Date(y, m - 1, d);
    if (y < 100) date.setFullYear(y);
    if (
      date.getFullYear() !== y ||
      date.getMonth() !== m - 1 ||
      date.getDate() !== d
    ) {
      return null;
    }
    if (edge === "start") date.setHours(0, 0, 0, 0);
    else date.setHours(23, 59, 59, 999);
    return date;
  }
  const iso = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:[zZ]|[+-]\d{2}:?\d{2})?$/,
  );
  if (iso) {
    const [y, m, d] = iso.slice(1, 4).map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    check.setUTCFullYear(y);
    if (
      check.getUTCFullYear() !== y ||
      check.getUTCMonth() !== m - 1 ||
      check.getUTCDate() !== d
    ) {
      return null;
    }
    if (iso[4] !== undefined) {
      const hour = Number(iso[4]);
      const minute = Number(iso[5]);
      const second = iso[6] === undefined ? 0 : Number(iso[6]);
      if (hour > 23 || minute > 59 || second > 59) return null;
    }
  } else if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return null;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

/**
 * Resolve optional user-supplied endpoints for search/context. A missing
 * "from" means the beginning of time; a missing "to" means now. Date-only
 * values expand to the whole local day.
 */
export function resolveTimeRangeInputs(
  fromInput?: string,
  toInput?: string,
): { from?: string; to?: string } {
  const from = fromInput?.trim() ? parseEndpoint(fromInput, "start") : undefined;
  const to = toInput?.trim() ? parseEndpoint(toInput, "end") : undefined;
  if (fromInput?.trim() && !from) throw new Error(`Invalid start time: ${fromInput}`);
  if (toInput?.trim() && !to) throw new Error(`Invalid end time: ${toInput}`);
  if (from && to && from.getTime() > to.getTime()) {
    throw new Error(`Time range is reversed: ${fromInput} .. ${toInput}`);
  }
  return { from: from?.toISOString(), to: to?.toISOString() };
}

export function sleepSync(ms: number): void {
  const shared = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(shared), 0, 0, ms);
}

type LockOwnerLiveness = "alive" | "dead" | "unknown";

function lockOwnerAlive(lockFile: string): LockOwnerLiveness {
  let first: string | undefined;
  try {
    first = fs.readFileSync(lockFile, "utf8").split(/\r?\n/)[0]?.trim();
  } catch {
    return "unknown";
  }
  const pid = Number(first);
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "dead";
    if (code === "EPERM") return "alive";
    return "unknown";
  }
}

const MAX_LOCK_REAP_DEPTH = 8;
const MAX_LOCK_CANDIDATE_SWEEP = 64;
const LOCK_RELEASE_REAP_TIMEOUT_MS = 3000;
const LOCK_RELEASE_REAP_STALE_MS = 1000;

function removeLockIfSame(lockFile: string, identity: fs.Stats): boolean {
  return removeFileIfSame(lockFile, identity);
}

function sweepStaleLockCandidates(lockFile: string, staleMs: number): void {
  const dir = path.dirname(lockFile);
  const prefix = `${path.basename(lockFile)}.init.`;
  const candidateStaleMs = Math.max(1000, staleMs);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  let examined = 0;
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) continue;
    if (!/^\d+\.[a-f0-9]{12}$/.test(entry.name.slice(prefix.length))) continue;
    if (examined++ >= MAX_LOCK_CANDIDATE_SWEEP) break;
    const candidate = path.join(dir, entry.name);
    try {
      const before = fs.lstatSync(candidate);
      if (!before.isFile() || Date.now() - before.mtimeMs <= candidateStaleMs) continue;
      if (lockOwnerAlive(candidate) !== "dead") continue;
      const after = fs.lstatSync(candidate);
      if (
        !sameFileIdentity(before, after) ||
        before.mtimeMs !== after.mtimeMs ||
        before.size !== after.size
      ) {
        continue;
      }
      // Re-check immediately before removal so a reused PID or a candidate
      // that became readable/live is never treated as garbage.
      if (lockOwnerAlive(candidate) !== "dead") continue;
      removeLockIfSame(candidate, before);
    } catch {
      // A candidate that cannot be proven stale and dead is left untouched.
    }
  }
}

interface InternalLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  reapDepth?: number;
  serializeRelease?: boolean;
}

function releasePublishedLock(
  lockFile: string,
  identity: fs.Stats,
  reapDepth: number,
  serializeRelease: boolean,
): void {
  if (!serializeRelease) {
    if (!removeLockIfSame(lockFile, identity)) {
      throw new Error(`Failed to release lock: ${lockFile}`);
    }
    return;
  }
  // A reaper may be between its identity check and unlink. Wait for that guard
  // instead of returning early and leaking the published lock. The guard's own
  // release is deliberately non-serialized to avoid recursive .reap locking.
  const releaseReap = acquireLockInternal(`${lockFile}.reap`, {
    timeoutMs: LOCK_RELEASE_REAP_TIMEOUT_MS,
    staleMs: LOCK_RELEASE_REAP_STALE_MS,
    reapDepth: reapDepth + 1,
    serializeRelease: false,
  });
  try {
    if (!removeLockIfSame(lockFile, identity)) {
      throw new Error(`Failed to release lock: ${lockFile}`);
    }
  } finally {
    releaseReap();
  }
}

function reapStaleLock(lockFile: string, staleMs: number, reapDepth: number): boolean {
  if (reapDepth >= MAX_LOCK_REAP_DEPTH) return false;
  const reapFile = `${lockFile}.reap`;
  let releaseReap: (() => void) | undefined;
  try {
    releaseReap = acquireLockInternal(reapFile, {
      timeoutMs: 0,
      staleMs: Math.max(1000, staleMs),
      reapDepth: reapDepth + 1,
      serializeRelease: false,
    });
  } catch {
    return false;
  }
  try {
    const before = fs.statSync(lockFile);
    if (Date.now() - before.mtimeMs <= staleMs || lockOwnerAlive(lockFile) !== "dead") {
      return false;
    }
    const after = fs.statSync(lockFile);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeMs !== after.mtimeMs
    ) {
      return false;
    }
    if (!removeLockIfSame(lockFile, before)) return false;
    return !fs.existsSync(lockFile);
  } catch {
    return false;
  } finally {
    releaseReap();
  }
}

function tryPublishLock(
  lockFile: string,
  reapDepth: number,
  serializeRelease: boolean,
  epermRetries = 3,
): (() => void) | null {
  const candidate = `${lockFile}.init.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const metadata = `${process.pid}\n${Date.now()}\n`;
  const bytes = Buffer.from(metadata, "utf8");
  let fd: number | undefined;
  let candidateIdentity: fs.Stats | undefined;
  try {
    fd = fs.openSync(candidate, "wx+");
    candidateIdentity = fs.fstatSync(fd);
    if (!candidateIdentity.isFile()) {
      throw new Error(`Invalid lock candidate: ${lockFile}`);
    }
    writeAllSync(fd, bytes, `publishing lock: ${lockFile}`);
    const writtenIdentity = fs.fstatSync(fd);
    if (
      !sameFileIdentity(candidateIdentity, writtenIdentity) ||
      writtenIdentity.size !== bytes.length
    ) {
      throw new Error(`Incomplete lock metadata: ${lockFile}`);
    }
    const pathIdentity = fs.statSync(candidate);
    if (!sameFileIdentity(candidateIdentity, pathIdentity)) {
      throw new Error(`Lock candidate identity changed before publication: ${lockFile}`);
    }
    if (!readExactlySync(fd, bytes.length).equals(bytes)) {
      throw new Error(`Incomplete lock metadata: ${lockFile}`);
    }
    fs.closeSync(fd);
    fd = undefined;
    fs.linkSync(candidate, lockFile);
    let publishedIdentity: fs.Stats | undefined;
    try {
      publishedIdentity = fs.statSync(lockFile);
    } catch {
      // Publication succeeded. If the path cannot currently be statted, the
      // candidate identity still lets release avoid unlinking a replacement.
    }
    if (publishedIdentity && !sameFileIdentity(candidateIdentity, publishedIdentity)) {
      throw new Error(`Lock publication identity changed: ${lockFile}`);
    }
    const identity = publishedIdentity ?? candidateIdentity;
    return () => releasePublishedLock(lockFile, identity, reapDepth, serializeRelease);
  } catch (error) {
    // linkSync can succeed and then fail during acknowledgement. Remove only a
    // public path that still has our candidate inode; never a competing owner.
    if (candidateIdentity) {
      try {
        const publishedIdentity = fs.statSync(lockFile);
        if (sameFileIdentity(candidateIdentity, publishedIdentity)) {
          removeLockIfSame(lockFile, candidateIdentity);
        }
      } catch {
        // The public path is absent or cannot be proven to be ours.
      }
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || (code === "EPERM" && fs.existsSync(lockFile))) return null;
    if (code === "EPERM" && epermRetries > 0) {
      sleepSync(1);
      return tryPublishLock(lockFile, reapDepth, serializeRelease, epermRetries - 1);
    }
    throw error;
  } finally {
    if (candidateIdentity === undefined && fd !== undefined) {
      try {
        candidateIdentity = fs.fstatSync(fd);
      } catch {
        // Without an inode identity, cleanup could delete another process's
        // replacement candidate, so leave it for the conservative sweeper.
      }
    }
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort cleanup after a failed write.
      }
    }
    if (candidateIdentity) removeLockIfSame(candidate, candidateIdentity);
  }
}

function acquireLockInternal(lockFile: string, options: InternalLockOptions): () => void {
  const timeoutMs = options.timeoutMs ?? 3000;
  const staleMs = options.staleMs ?? 15_000;
  const reapDepth = options.reapDepth ?? 0;
  const serializeRelease = options.serializeRelease ?? true;
  ensureDir(path.dirname(lockFile));
  sweepStaleLockCandidates(lockFile, staleMs);
  const started = Date.now();
  for (;;) {
    const release = tryPublishLock(lockFile, reapDepth, serializeRelease);
    if (release) return release;
    if (reapStaleLock(lockFile, staleMs, reapDepth)) continue;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for lock: ${lockFile}`);
    }
    sleepSync(8 + Math.floor(Math.random() * 24));
  }
}

/**
 * A tiny cross-process lock based on atomic hard-link publication. It is used
 * around ledger appends so the plugin, the MCP server, and the CLI can write
 * to the same session without corrupting the hash chain.
 */
export function acquireLock(
  lockFile: string,
  options: { timeoutMs?: number; staleMs?: number } = {},
): () => void {
  return acquireLockInternal(lockFile, options);
}

export function isWithin(ts: string | undefined, fromMs: number, toMs: number): boolean {
  if (!ts) return false;
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return false;
  return ms >= fromMs && ms <= toMs;
}

export function formatLocal(ts: string | undefined): string {
  if (!ts) return "—";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function homeDir(): string {
  return os.homedir();
}

export function isBinaryBuffer(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000));
  for (const byte of sample) {
    if (byte === 0) return true;
  }
  return false;
}

export function readFileSafe(file: string, workspaceRoot?: string): string | null {
  try {
    const target = path.resolve(file);
    const root = workspaceRoot ? path.resolve(workspaceRoot) : path.parse(target).root;
    const relative = path.relative(root, target);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative) ||
      !relative
    ) return null;

    let current = root;
    for (const component of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) return null;
      if (current !== target && !stat.isDirectory()) return null;
    }

    const expected = fs.lstatSync(target);
    if (!expected.isFile() || expected.size > 8 * 1024 * 1024) return null;
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fs.fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.size > 8 * 1024 * 1024 ||
        opened.dev !== expected.dev ||
        opened.ino !== expected.ino
      ) {
        return null;
      }
      const buf = fs.readFileSync(fd);
      const after = fs.fstatSync(fd);
      if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size) return null;
      if (isBinaryBuffer(buf)) return null;
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function writeJsonlAtomic(file: string, values: unknown[]): void {
  atomicWrite(file, values.map((v) => JSON.stringify(v)).join("\n") + (values.length ? "\n" : ""));
}

export function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      out[key] &&
      typeof out[key] === "object" &&
      !Array.isArray(out[key])
    ) {
      out[key] = deepMerge(out[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function logToStderr(...args: unknown[]): void {
  // stdout is reserved for MCP JSON-RPC and CLI machine output.
  process.stderr.write(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
}
