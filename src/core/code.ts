import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import type { CodeSnapshot, FonsConfig } from "./types.js";
import { SessionLedger, assertRecordingEnabled } from "./ledger.js";
import {
  acquireLock,
  appendJsonl,
  ensureDir,
  fileExists,
  newId,
  nowIso,
  parseEndpoint,
  readJson,
  readJsonl,
  toPosix,
  unique,
} from "./util.js";

interface GitResult {
  stdout: string;
  stderr: string;
  status: number;
}

export interface SnapshotResult {
  snapshot: CodeSnapshot | null;
  skipped: boolean;
  reason?: string;
}

export interface RestoreResult {
  ok: boolean;
  mode: "as-of" | "undo";
  from: string;
  to: string;
  target_commit?: string;
  safety_commit?: string;
  files: string[];
  conflicts?: string;
  message: string;
}

const PRIVATE_EXCLUDES = ["READMe", "opencode.json", "opencode.json.*", ".env*"];

const HARD_EXCLUDES = [
  ".fons-mnemosyne/",
  ".git/",
  "node_modules/",
  "dist/",
  "build/",
  ".next/",
  ".nuxt/",
  ".cache/",
  "coverage/",
  "*.log",
  "*.tmp",
  "*.bak",
  "*.bak-*",
  ".DS_Store",
  "Thumbs.db",
  "*.sqlite",
  "*.sqlite-wal",
  "*.sqlite-shm",
  ...PRIVATE_EXCLUDES,
];

const LINK_SCAN_SKIP_DIRS = new Set([
  ".fons-mnemosyne",
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".cache",
  "coverage",
]);
const LINK_SCAN_SKIP_FILE_RE =
  /^(?:READMe|Thumbs\.db|\.DS_Store|\.env.*|opencode\.json(?:\..*)?|.*\.(?:log|tmp|bak|sqlite|sqlite-wal|sqlite-shm))$/i;

function containsPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function findLinkedPaths(config: FonsConfig): string[] {
  const root = path.resolve(config.workspaceRoot);
  const dataRoot = path.resolve(config.dataRoot);
  const links: string[] = [];
  const walk = (dir: string, relDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (full === dataRoot || LINK_SCAN_SKIP_DIRS.has(entry.name.toLowerCase())) {
        continue;
      }
      if (LINK_SCAN_SKIP_FILE_RE.test(entry.name)) continue;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) {
        links.push(toPosix(rel));
        continue;
      }
      if (stat.isDirectory()) walk(full, rel);
    }
  };
  walk(root, "");
  return unique(links).sort();
}

interface TreeBlob {
  mode: string;
  content: Buffer;
}

interface TreeBlobs {
  blobs: Map<string, TreeBlob>;
  links: string[];
}

interface GitBufferResult {
  stdout: Buffer;
  stderr: string;
  status: number;
}

function readTreeBlobs(
  config: FonsConfig,
  commit: string,
  spec: string[],
  only?: ReadonlySet<string>,
): { status: number; stderr: string; contents: TreeBlobs } {
  const result = runGit(config, ["ls-tree", "-r", "-z", commit, "--", ...spec], true);
  const contents: TreeBlobs = { blobs: new Map(), links: [] };
  if (result.status !== 0) {
    return { status: result.status, stderr: result.stderr, contents };
  }
  for (const entry of result.stdout.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const file = toPosix(entry.slice(tab + 1));
    if (type !== "blob" || mode === "120000") {
      contents.links.push(file);
      continue;
    }
    if (only && !only.has(file)) continue;
    const blob = runGitBuffer(config, ["cat-file", "blob", oid]);
    if (blob.status !== 0) {
      return { status: blob.status, stderr: blob.stderr, contents };
    }
    contents.blobs.set(file, { mode, content: blob.stdout });
  }
  return { status: 0, stderr: "", contents };
}

function linkedTreeError(label: string, links: string[]): string | null {
  if (!links.length) return null;
  return `${label} contains linked paths that cannot be restored safely: ${links
    .slice(0, 5)
    .join(", ")}${links.length > 5 ? " …" : ""}`;
}

function unsafeWorktreePaths(config: FonsConfig, files: string[]): string[] {
  const root = path.resolve(config.workspaceRoot);
  let rootReal = root;
  try {
    rootReal = fs.realpathSync.native(root);
  } catch {
    // The workspace root is created before snapshots; keep the lexical path.
  }
  const unsafe: string[] = [];
  for (const file of files) {
    const parts = toPosix(file).split("/");
    const unsafeWindowsName =
      process.platform === "win32" &&
      parts.some(
        (part) =>
          part.includes("\\") ||
          part.includes(":") ||
          /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(part),
      );
    if (!file || path.isAbsolute(file) || parts.includes("..") || unsafeWindowsName) {
      unsafe.push(`${file} (invalid path)`);
      continue;
    }
    let current = root;
    let blocked = false;
    for (let index = 0; index < parts.length; index++) {
      current = path.join(current, parts[index]);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(current);
      } catch {
        break;
      }
      if (stat.isSymbolicLink()) {
        unsafe.push(`${file} (linked component ${parts.slice(0, index + 1).join("/")})`);
        blocked = true;
        break;
      }
      try {
        if (!containsPath(rootReal, fs.realpathSync.native(current))) {
          unsafe.push(`${file} (resolves outside the workspace)`);
          blocked = true;
          break;
        }
      } catch {
        unsafe.push(`${file} (path cannot be resolved)`);
        blocked = true;
        break;
      }
      if (index === parts.length - 1 && stat.isDirectory()) {
        unsafe.push(`${file} (a directory currently occupies this file path)`);
        blocked = true;
        break;
      }
    }
    if (!blocked && current === root) unsafe.push(`${file} (invalid path)`);
  }
  return unique(unsafe);
}

function changedPathsZ(stdout: string): string[] {
  return unique(
    stdout
      .split("\0")
      .filter(Boolean)
      .map(toPosix),
  );
}

function literalPathspec(file: string): string {
  return file === "." ? "." : `:(literal)${file}`;
}

function assertPathScope(paths: string[]): void {
  for (const file of paths) {
    if (typeof file !== "string") throw new Error("Invalid path scope: non-string path");
    if (file.length === 0) throw new Error("Invalid path scope: empty path");
  }
}

function stagedSymlinkPaths(config: FonsConfig): string[] {
  const staged = runGit(config, ["ls-files", "-s", "-z"], true);
  if (staged.status !== 0) return [];
  const links: string[] = [];
  for (const entry of staged.stdout.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const mode = entry.slice(0, tab).split(" ")[0];
    if (mode === "120000") links.push(toPosix(entry.slice(tab + 1)));
  }
  return unique(links);
}

export function shadowGitDir(config: FonsConfig): string {
  return path.join(config.paths.snapshots, "git");
}

export function snapshotIndexFile(config: FonsConfig): string {
  return path.join(config.paths.snapshots, "index.jsonl");
}

function excludesFile(config: FonsConfig): string {
  return path.join(config.paths.snapshots, "excludes");
}

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function runGit(config: FonsConfig, args: string[], allowFailure = false): GitResult {
  try {
    const stdout = execFileSync(
      "git",
      ["--git-dir", shadowGitDir(config), "--work-tree", config.workspaceRoot, ...args],
      {
        cwd: config.workspaceRoot,
        env: gitEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
    );
    return { stdout, stderr: "", status: 0 };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      status?: number;
      stdout?: string;
      stderr?: string;
    };
    const result = {
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? err.message,
      status: typeof err.status === "number" ? err.status : 1,
    };
    if (!allowFailure) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
    }
    return result;
  }
}

function runGitBuffer(config: FonsConfig, args: string[], allowFailure = false): GitBufferResult {
  try {
    const stdout = execFileSync(
      "git",
      ["--git-dir", shadowGitDir(config), "--work-tree", config.workspaceRoot, ...args],
      {
        cwd: config.workspaceRoot,
        env: gitEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
    );
    return { stdout: stdout as Buffer, stderr: "", status: 0 };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      status?: number;
      stdout?: Buffer | string;
      stderr?: Buffer | string;
    };
    const result = {
      stdout: Buffer.isBuffer(err.stdout) ? err.stdout : Buffer.from(err.stdout ?? ""),
      stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString("utf8") : err.stderr ?? err.message,
      status: typeof err.status === "number" ? err.status : 1,
    };
    if (!allowFailure) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout.toString("utf8")}`);
    }
    return result;
  }
}

export function ensureShadowGit(config: FonsConfig): void {
  ensureDir(config.paths.snapshots);
  const gitDir = shadowGitDir(config);
  ensureDir(gitDir);
  const excludes = excludesFile(config);
  const patterns = [...HARD_EXCLUDES];
  // If the memory data dir lives inside the workspace, exclude it explicitly.
  const relData = path.relative(config.workspaceRoot, config.dataRoot);
  if (relData && relData !== ".." && !relData.startsWith(`..${path.sep}`) && !path.isAbsolute(relData)) {
    patterns.push(`${toPosix(relData)}/`);
  }
  const envPatterns = (process.env.FONS_MNEMOSYNE_SNAPSHOT_EXCLUDES ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  patterns.push(...envPatterns);
  fs.writeFileSync(excludes, unique(patterns).join("\n") + "\n", "utf8");
  ensureDir(path.join(gitDir, "info"));
  fs.writeFileSync(path.join(gitDir, "info", "exclude"), unique(patterns).join("\n") + "\n", "utf8");

  if (!fileExists(path.join(gitDir, "HEAD"))) {
    execFileSync("git", ["init", "--bare", gitDir], {
      cwd: config.workspaceRoot,
      env: gitEnv(),
      stdio: "ignore",
      windowsHide: true,
    });
  }
  runGit(config, ["config", "core.bare", "false"], true);
  runGit(config, ["config", "core.excludesFile", excludes], true);
  runGit(config, ["config", "user.name", "Fons-Mnemosyne's"], true);
  runGit(config, ["config", "user.email", "fons-mnemosyne@localhost"], true);
}

function lock(config: FonsConfig): () => void {
  const lockFile = path.join(config.paths.snapshots, ".lock");
  ensureDir(config.paths.snapshots);
  try {
    return acquireLock(lockFile, { timeoutMs: 3000 });
  } catch {
    throw new Error("Another snapshot is in progress");
  }
}

export function snapshot(
  config: FonsConfig,
  options: { sessionId?: string; message?: string; force?: boolean } = {},
): SnapshotResult {
  assertRecordingEnabled(config);
  if (!config.snapshotEnabled) {
    return { snapshot: null, skipped: true, reason: "snapshots disabled" };
  }
  const release = lock(config);
  try {
    ensureShadowGit(config);
    const last = readJson<{ ts_utc?: string }>(
      path.join(config.paths.state, "last-snapshot.json"),
      {},
    );
    if (
      !options.force &&
      last.ts_utc &&
      Date.now() - Date.parse(last.ts_utc) < config.minSnapshotIntervalMs
    ) {
      return { snapshot: null, skipped: true, reason: "minimum interval not reached" };
    }

    runGit(
      config,
      ["rm", "-r", "--cached", "--ignore-unmatch", "--", ...PRIVATE_EXCLUDES],
      true,
    );
    const linkedPaths = findLinkedPaths(config);
    if (linkedPaths.length) {
      runGit(
        config,
        [
          "rm",
          "-r",
          "--cached",
          "--ignore-unmatch",
          "--",
          ...linkedPaths.map((file) => `:(literal)${file}`),
        ],
        true,
      );
    }
    const add = runGit(
      config,
      [
        "add",
        "-A",
        "--",
        ".",
        ...linkedPaths.map((file) => `:(exclude,literal)${file}`),
      ],
      true,
    );
    if (add.status !== 0) {
      return { snapshot: null, skipped: true, reason: `git add failed: ${add.stderr}` };
    }
    const stagedLinks = stagedSymlinkPaths(config);
    if (stagedLinks.length) {
      runGit(
        config,
        [
          "rm",
          "-r",
          "--cached",
          "--ignore-unmatch",
          "--",
          ...stagedLinks.map((file) => `:(literal)${file}`),
        ],
        true,
      );
      return {
        snapshot: null,
        skipped: true,
        reason: `linked paths are excluded from snapshots: ${stagedLinks.slice(0, 5).join(", ")}`,
      };
    }
    const diff = runGit(config, ["diff", "--cached", "--quiet"], true);
    if (diff.status === 0) {
      return { snapshot: null, skipped: true, reason: "no changes" };
    }

    const ts = nowIso();
    const message = `fons-mnemosyne snapshot ${ts}${options.sessionId ? ` session=${options.sessionId}` : ""}${
      options.message ? ` ${options.message}` : ""
    }`;
    const commitResult = runGit(config, ["commit", "-m", message], true);
    if (commitResult.status !== 0) {
      return { snapshot: null, skipped: true, reason: `git commit failed: ${commitResult.stderr}` };
    }
    const commit = runGit(config, ["rev-parse", "HEAD"]).stdout.trim();
    const files = listChangedFilesInCommit(config, commit);
    const numstat = runGit(config, ["show", "--numstat", "--format=", "HEAD"]).stdout;
    let additions = 0;
    let deletions = 0;
    for (const line of numstat.split(/\r?\n/)) {
      const [add, del] = line.split("\t");
      if (add && add !== "-") additions += Number(add) || 0;
      if (del && del !== "-") deletions += Number(del) || 0;
    }
    const record: CodeSnapshot = {
      schema: 1,
      id: newId("snap"),
      ts_utc: ts,
      commit,
      session_id: options.sessionId,
      message,
      files,
      additions,
      deletions,
    };
    appendJsonl(snapshotIndexFile(config), record, true);
    fs.writeFileSync(
      path.join(config.paths.state, "last-snapshot.json"),
      JSON.stringify(record, null, 2) + "\n",
      "utf8",
    );
    linkSnapshotToLedger(config, options.sessionId, record);
    return { snapshot: record, skipped: false };
  } finally {
    release();
  }
}

function linkSnapshotToLedger(
  config: FonsConfig,
  sessionId: string | undefined,
  record: CodeSnapshot,
): void {
  if (!sessionId) return;
  try {
    const ledger = SessionLedger.open(config, sessionId);
    if (ledger.meta.status !== "open") return;
    ledger.append(
      "code.snapshot",
      {
        snapshot_id: record.id,
        snapshot_ts_utc: record.ts_utc,
        commit: record.commit,
        message: record.message,
        files: record.files,
        additions: record.additions,
        deletions: record.deletions,
      },
      { dedupeKey: `code.snapshot:${record.id}`, internal: true },
    );
    ledger.updateMeta({ git_head: record.commit });
  } catch (error) {
    // A snapshot is still valid even if the session ledger cannot link it
    // (for example, an old closed session or a damaged chain). Never let
    // bookkeeping break the code-history safety net.
    process.stderr.write(
      `[fons-mnemosyne] could not link snapshot ${record.id} to ${sessionId}: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

function isCodeSnapshot(value: unknown): value is CodeSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  return (
    snapshot.schema === 1 &&
    typeof snapshot.id === "string" &&
    typeof snapshot.ts_utc === "string" &&
    Number.isFinite(Date.parse(snapshot.ts_utc)) &&
    typeof snapshot.commit === "string" &&
    (snapshot.session_id === undefined || typeof snapshot.session_id === "string") &&
    typeof snapshot.message === "string" &&
    Array.isArray(snapshot.files) &&
    snapshot.files.every((file) => typeof file === "string") &&
    typeof snapshot.additions === "number" &&
    Number.isSafeInteger(snapshot.additions) &&
    snapshot.additions >= 0 &&
    typeof snapshot.deletions === "number" &&
    Number.isSafeInteger(snapshot.deletions) &&
    snapshot.deletions >= 0
  );
}

export function listSnapshots(
  config: FonsConfig,
  fromMs?: number,
  toMs?: number,
): CodeSnapshot[] {
  const all = readJsonl<unknown>(snapshotIndexFile(config), { strict: true });
  if (!all.every(isCodeSnapshot)) {
    throw new Error("Invalid code snapshot index record");
  }
  return all
    .filter((s) => {
      const ms = Date.parse(s.ts_utc);
      if (fromMs !== undefined && ms < fromMs) return false;
      if (toMs !== undefined && ms > toMs) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.ts_utc) - Date.parse(b.ts_utc));
}

export function findSnapshotAtOrBefore(
  config: FonsConfig,
  atMs: number,
): CodeSnapshot | null {
  const snapshots = listSnapshots(config).filter((s) => Date.parse(s.ts_utc) <= atMs);
  return snapshots[snapshots.length - 1] ?? null;
}

function safetyMismatches(
  config: FonsConfig,
  files: string[],
  safetyBlobs: Map<string, TreeBlob>,
): string[] {
  const mismatches: string[] = [];
  for (const file of files) {
    const target = path.join(config.workspaceRoot, file);
    const expected = safetyBlobs.get(file);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (expected) mismatches.push(`${file}: missing from the worktree`);
      } else {
        mismatches.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    if (!expected) {
      mismatches.push(`${file}: not present in the safety snapshot`);
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      mismatches.push(`${file}: not a regular file`);
      continue;
    }
    let actual: Buffer;
    try {
      actual = fs.readFileSync(target);
    } catch (error) {
      mismatches.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!actual.equals(expected.content)) {
      mismatches.push(`${file}: content differs from the safety snapshot`);
    }
  }
  return mismatches;
}

const WORKTREE_MUTATION_SCRIPT = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const payload = JSON.parse(fs.readFileSync(0, "utf8"));
const errors = [];
const root = fs.lstatSync(".");
if (root.dev !== payload.root_dev || root.ino !== payload.root_ino) {
  process.stdout.write(JSON.stringify({ errors: ["workspace root identity changed before mutation"] }));
  process.exit(0);
}
function safeParts(file) {
  if (typeof file !== "string" || !file || file.includes("\0")) throw new Error("invalid path");
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) throw new Error("absolute path refused");
  const parts = file.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("unsafe path component");
  if (process.platform === "win32" && parts.some((part) => part.includes("\\") || part.includes(":") || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(part))) {
    throw new Error("unsafe Windows path component");
  }
  const resolved = path.resolve(".", ...parts);
  const relative = path.relative(process.cwd(), resolved);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new Error("path escapes workspace");
  return parts;
}
function inspect(parts) {
  let current = ".";
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === "ENOENT") return { current, missing: true, index };
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error("linked path component refused");
    if (index < parts.length - 1 && !stat.isDirectory()) throw new Error("parent path is not a directory");
    if (index === parts.length - 1 && stat.isDirectory()) throw new Error("directory occupies file path");
  }
  return { current, missing: false, index: parts.length - 1 };
}
function ensureParents(parts) {
  let current = ".";
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      fs.mkdirSync(current);
      stat = fs.lstatSync(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("unsafe parent directory");
  }
}
function removeFile(file) {
  const found = inspect(safeParts(file));
  if (found.missing) return;
  fs.rmSync(found.current, { force: true });
}
function writeFile(file, mode, encoded) {
  const parts = safeParts(file);
  ensureParents(parts);
  const found = inspect(parts);
  const parent = parts.length > 1 ? parts.slice(0, -1).join(path.sep) : ".";
  const temp = path.join(parent, ".fons-mnemosyne-" + process.pid + "-" + crypto.randomUUID() + ".tmp");
  const permissions = mode === "100755" ? 0o755 : 0o666;
  let fd;
  try {
    fd = fs.openSync(temp, "wx", permissions);
    fs.writeFileSync(fd, Buffer.from(encoded, "base64"));
    if (mode === "100755") fs.fchmodSync(fd, 0o755);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, found.current);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}
for (const mutation of payload.mutations) {
  try {
    if (mutation.content === undefined) removeFile(mutation.file);
    else writeFile(mutation.file, mutation.mode, mutation.content);
  } catch (error) {
    errors.push(mutation.file + ": " + (error instanceof Error ? error.message : String(error)));
    if (payload.stop_on_error) break;
  }
}
process.stdout.write(JSON.stringify({ errors }));
`;

function mutateWorktree(
  config: FonsConfig,
  files: string[],
  desiredBlobs: Map<string, TreeBlob>,
  stopOnError: boolean,
): string[] {
  let root: fs.Stats;
  try {
    root = fs.lstatSync(config.workspaceRoot);
  } catch (error) {
    return [`workspace root: ${error instanceof Error ? error.message : String(error)}`];
  }
  const mutations = [...files]
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .map((file) => {
      const blob = desiredBlobs.get(file);
      return blob
        ? { file, mode: blob.mode, content: blob.content.toString("base64") }
        : { file };
    });
  const child = spawnSync(process.execPath, ["-e", WORKTREE_MUTATION_SCRIPT], {
    cwd: config.workspaceRoot,
    env: { ...process.env },
    input: JSON.stringify({ root_dev: root.dev, root_ino: root.ino, mutations, stop_on_error: stopOnError }),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (child.error) {
    return [`worktree mutation process: ${child.error.message}`];
  }
  if (child.status !== 0) {
    return [`worktree mutation process exited with ${child.status}: ${child.stderr.trim() || "no error output"}`];
  }
  try {
    const result = JSON.parse(child.stdout) as { errors?: unknown };
    if (!Array.isArray(result.errors) || !result.errors.every((entry) => typeof entry === "string")) {
      return ["worktree mutation process returned an invalid result"];
    }
    return result.errors;
  } catch {
    return ["worktree mutation process returned invalid JSON"];
  }
}

export interface RestoreOptions {
  sessionId?: string;
}

export function restoreAsOf(
  config: FonsConfig,
  atIso: string,
  paths: string[] = [],
  options: RestoreOptions = {},
): RestoreResult {
  assertPathScope(paths);
  const atDate = parseEndpoint(atIso, "end");
  if (!atDate) throw new Error(`Invalid timestamp: ${atIso}`);
  const atMs = atDate.getTime();
  const target = findSnapshotAtOrBefore(config, atMs);
  if (!target) throw new Error(`No snapshot at or before ${atIso}`);
  const safety = snapshot(config, {
    message: `before restore-as-of ${atIso}`,
    force: true,
    sessionId: options.sessionId,
  });
  if (!safety.snapshot && safety.reason !== "no changes") {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      files: [],
      conflicts: safety.reason ?? "safety snapshot unavailable",
      message: "Restore refused: no safety snapshot could be created; no files were changed.",
    };
  }
  ensureShadowGit(config);
  const spec = paths.length ? paths.map(literalPathspec) : ["."];
  const safetyCommit = safety.snapshot?.commit ?? "HEAD";
  const changedResult = runGit(
    config,
    ["diff", "--name-only", "--no-renames", "-z", safetyCommit, target.commit, "--", ...spec],
    true,
  );
  if (changedResult.status !== 0) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files: [],
      conflicts: changedResult.stderr,
      message: "Restore refused: the snapshot diff could not be read; no files were changed.",
    };
  }
  const files = changedPathsZ(changedResult.stdout);
  const targetTree = readTreeBlobs(config, target.commit, spec, new Set(files));
  if (targetTree.status !== 0) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: targetTree.stderr,
      message: "Restore refused: the target snapshot tree could not be read; no files were changed.",
    };
  }
  const safetyTree = readTreeBlobs(config, safetyCommit, spec, new Set(files));
  if (safetyTree.status !== 0) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: safetyTree.stderr,
      message: "Restore refused: the safety snapshot tree could not be read; no files were changed.",
    };
  }
  const linkedTree = linkedTreeError("target or safety snapshot", [
    ...targetTree.contents.links,
    ...safetyTree.contents.links,
  ]);
  if (linkedTree) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: linkedTree,
      message: "Restore refused: snapshots contain linked paths; no files were changed.",
    };
  }
  const safetyBlobs = safetyTree.contents.blobs;
  const unsafe = unsafeWorktreePaths(config, files);
  if (unsafe.length) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: unsafe.join("; "),
      message: "Restore refused: linked or conflicting paths were found; no files were changed.",
    };
  }
  const mismatches = safetyMismatches(config, files, safetyBlobs);
  if (mismatches.length) {
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: mismatches.join("; "),
      message: "Restore refused: the worktree differs from the safety snapshot; no files were changed.",
    };
  }
  const mutationErrors = mutateWorktree(config, files, targetTree.contents.blobs, true);
  if (mutationErrors.length) {
    const rollbackErrors = mutateWorktree(config, files, safetyBlobs, false);
    return {
      ok: false,
      mode: "as-of",
      from: atIso,
      to: atIso,
      target_commit: target.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: [...mutationErrors, ...rollbackErrors].join("; "),
      message: rollbackErrors.length
        ? "Restore failed and rollback also failed; recover from the safety commit."
        : "Restore failed; the safety snapshot was restored.",
    };
  }
  const after = snapshot(config, {
    message: `restore-as-of ${atIso}`,
    force: true,
    sessionId: options.sessionId,
  });
  return {
    ok: true,
    mode: "as-of",
    from: atIso,
    to: atIso,
    target_commit: target.commit,
    safety_commit: safety.snapshot?.commit,
    files,
    message: `Restored ${files.length} file(s) from ${target.commit.slice(0, 12)}. Safety snapshot: ${safety.snapshot?.commit?.slice(0, 12) ?? "none"}; post-restore snapshot: ${after.snapshot?.commit?.slice(0, 12) ?? "none"}.`,
  };
}

export function undoRange(
  config: FonsConfig,
  fromIso: string,
  toIso: string,
  paths: string[] = [],
  options: RestoreOptions = {},
): RestoreResult {
  assertRecordingEnabled(config);
  assertPathScope(paths);
  const fromDate = parseEndpoint(fromIso, "start");
  const toDate = parseEndpoint(toIso, "end");
  if (!fromDate || !toDate) {
    throw new Error(`Invalid range: ${fromIso} .. ${toIso}`);
  }
  const fromMs = fromDate.getTime();
  const toMs = toDate.getTime();
  if (fromMs > toMs) {
    throw new Error(`Invalid range: ${fromIso} .. ${toIso} (start is after end)`);
  }
  const before = findSnapshotAtOrBefore(config, fromMs);
  const after = findSnapshotAtOrBefore(config, toMs);
  if (!before || !after) {
    throw new Error(
      `Need snapshots at or before both ends of the range. before=${before?.ts_utc ?? "none"} after=${after?.ts_utc ?? "none"}`,
    );
  }
  if (before.commit === after.commit) {
    return {
      ok: true,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      files: [],
      message: "No code changes were recorded in this range.",
    };
  }
  const treeSpec = paths.length ? paths.map(literalPathspec) : ["."];
  const changedResult = runGit(
    config,
    ["diff", "--name-only", "--no-renames", "-z", after.commit, before.commit, "--", ...treeSpec],
    true,
  );
  if (changedResult.status !== 0) {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      files: [],
      conflicts: changedResult.stderr,
      message: "Undo refused: the snapshot diff could not be read; no files were changed.",
    };
  }
  const files = changedPathsZ(changedResult.stdout);
  const onlyChanged = new Set(files);
  const afterTree = readTreeBlobs(config, after.commit, treeSpec, onlyChanged);
  const beforeTree = readTreeBlobs(config, before.commit, treeSpec, onlyChanged);
  const treeReadError = afterTree.status !== 0
    ? afterTree.stderr
    : beforeTree.status !== 0
      ? beforeTree.stderr
      : linkedTreeError("range snapshots", [
          ...afterTree.contents.links,
          ...beforeTree.contents.links,
        ]);
  if (treeReadError) {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      files: [],
      conflicts: treeReadError,
      message: "Undo refused: the range snapshots contain unreadable or linked paths; no files were changed.",
    };
  }
  const safety = snapshot(config, {
    message: `before undo ${fromIso}..${toIso}`,
    force: true,
    sessionId: options.sessionId,
  });
  if (!safety.snapshot && safety.reason !== "no changes") {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      files: [],
      conflicts: safety.reason ?? "safety snapshot unavailable",
      message: "Undo refused: no safety snapshot could be created; no files were changed.",
    };
  }
  const safetyCommit = safety.snapshot?.commit ?? "HEAD";
  const safetyTree = readTreeBlobs(config, safetyCommit, treeSpec, onlyChanged);
  const safetyLinked = safetyTree.status !== 0
    ? safetyTree.stderr
    : linkedTreeError("safety snapshot", safetyTree.contents.links);
  if (safetyLinked) {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      safety_commit: safety.snapshot?.commit,
      files: [],
      conflicts: safetyLinked,
      message: "Undo refused: the safety snapshot tree could not be verified; no files were changed.",
    };
  }
  const unsafe = unsafeWorktreePaths(config, files);
  if (unsafe.length) {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: unsafe.join("; "),
      message: "Undo refused: linked or conflicting paths were found; no files were changed.",
    };
  }
  const mismatches = safetyMismatches(config, files, safetyTree.contents.blobs);
  if (mismatches.length) {
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: mismatches.join("; "),
      message: "Undo refused: the worktree differs from the safety snapshot; no files were changed.",
    };
  }
  const mutationErrors = mutateWorktree(config, files, beforeTree.contents.blobs, true);
  if (mutationErrors.length) {
    const rollbackErrors = mutateWorktree(config, files, safetyTree.contents.blobs, false);
    return {
      ok: false,
      mode: "undo",
      from: fromIso,
      to: toIso,
      target_commit: after.commit,
      safety_commit: safety.snapshot?.commit,
      files,
      conflicts: [...mutationErrors, ...rollbackErrors].join("; "),
      message: rollbackErrors.length
        ? "Undo failed and rollback also failed; recover from the safety commit."
        : "Undo failed; the safety snapshot was restored.",
    };
  }

  const post = snapshot(config, {
    message: `undo ${fromIso}..${toIso}`,
    force: true,
    sessionId: options.sessionId,
  });
  return {
    ok: true,
    mode: "undo",
    from: fromIso,
    to: toIso,
    target_commit: after.commit,
    safety_commit: safety.snapshot?.commit,
    files,
    message: `Restored ${files.length} file(s) to the state before the range. Safety snapshot: ${safety.snapshot?.commit ?? "none"}; post-undo snapshot: ${post.snapshot?.commit ?? "none"}.`,
  };
}

function listChangedFilesInCommit(config: FonsConfig, commit: string): string[] {
  const out = runGit(
    config,
    ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--root", commit],
    true,
  ).stdout;
  return changedPathsZ(out);
}

export function projectGitHead(workspaceRoot: string): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function codeSnapshotStats(config: FonsConfig): Record<string, unknown> {
  const snapshots = listSnapshots(config);
  const last = snapshots[snapshots.length - 1];
  return {
    snapshots: snapshots.length,
    last: last
      ? {
          id: last.id,
          commit: last.commit,
          ts_utc: last.ts_utc,
          files: last.files.length,
          additions: last.additions,
          deletions: last.deletions,
        }
      : null,
  };
}
