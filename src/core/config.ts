import path from "node:path";
import fs from "node:fs";
import type { FonsConfig, FonsPaths } from "./types.js";
import { atomicWrite as atomicWriteFile, atomicWriteJson, ensureDir, fileExists, readJson, sha256 } from "./util.js";

const CORE_TEMPLATES: Record<string, string> = {
  "profile.md": [
    "# User profile",
    "",
    "<!-- Stable facts about the user: name, role, preferences, constraints. -->",
    "- (not recorded yet)",
    "",
  ].join("\n"),
  "project.md": [
    "# Project memory",
    "",
    "<!-- Stable facts about this project: stack, architecture, conventions, commands. -->",
    "- (not recorded yet)",
    "",
  ].join("\n"),
  "active.md": [
    "# Active work",
    "",
    "<!-- Current goals, decisions, open loops. Keep this short and update it. -->",
    "- (no active task)",
    "",
  ].join("\n"),
  "rules.md": [
    "# Memory rules",
    "",
    "- The ledger is the source of truth. Markdown summaries are derived views.",
    "- Never invent timestamps, event IDs, or claim a record exists without a tool result.",
    "- Record decisions, constraints, changed files, and open loops at every checkpoint.",
    "",
  ].join("\n"),
  "adaptation.md": [
    "# Adaptation profile",
    "",
    "<!-- fons-mnemosyne:adaptation:start -->",
    "_No confirmed preferences._",
    "<!-- fons-mnemosyne:adaptation:end -->",
    "",
  ].join("\n"),
};

export function getConfig(overrides: Partial<FonsConfig> = {}): FonsConfig {
  const envValue = (name: string): string | undefined =>
    process.env[`FONS_MNEMOSYNE_${name}`];
  const workspaceRoot = path.resolve(
    overrides.workspaceRoot ?? envValue("WORKSPACE") ?? process.cwd(),
  );
  const workspaceName = path.basename(workspaceRoot) || "workspace";
  const homeEnv = envValue("HOME");
  const dataRoot = path.resolve(
    workspaceRoot,
    overrides.dataRoot ?? (homeEnv && homeEnv.trim() ? homeEnv : ".fons-mnemosyne"),
  );
  const workspaceId = `ws_${sha256(workspaceRoot).slice(0, 12)}`;
  const paths: FonsPaths = {
    sessions: path.join(dataRoot, "sessions"),
    index: path.join(dataRoot, "index"),
    core: path.join(dataRoot, "core"),
    tombstones: path.join(dataRoot, "tombstones"),
    recovery: path.join(dataRoot, "recovery"),
    snapshots: path.join(dataRoot, "snapshots"),
    state: path.join(dataRoot, "state"),
    blobs: path.join(dataRoot, "blobs"),
    logs: path.join(dataRoot, "logs"),
  };

  const envNumber = (name: string, fallback: number): number => {
    const raw = envValue(name);
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };

  const config: FonsConfig = {
    workspaceRoot,
    workspaceName,
    dataRoot,
    workspaceId,
    paths,
    disabled: envValue("DISABLE") === "1",
    snapshotEnabled: envValue("SNAPSHOT") !== "0",
    fsync: envValue("FSYNC") !== "0",
    maxEventBytes: envNumber("MAX_EVENT_BYTES", 2 * 1024 * 1024),
    minSnapshotIntervalMs: envNumber("MIN_SNAPSHOT_INTERVAL_MS", 120_000),
    recoveryGapMs: envNumber("RECOVERY_GAP_MS", 60_000),
    blobThresholdBytes: envNumber("BLOB_THRESHOLD_BYTES", 64 * 1024),
    segmentCompaction: envValue("SEGMENT_COMPACTION") !== "0",
    segmentMinEvents: envNumber("SEGMENT_MIN_EVENTS", 6),
    segmentMinTokens: envNumber("SEGMENT_MIN_TOKENS", 300),
    segmentMinConfidence: Math.min(1, envNumber("SEGMENT_MIN_CONFIDENCE", 0.55)),
    segmentProactiveTokens: envNumber("SEGMENT_PROACTIVE_TOKENS", 8000),
    segmentProactiveEvents: envNumber("SEGMENT_PROACTIVE_EVENTS", 40),
  };
  // Do not let an explicit `undefined` in a Partial<FonsConfig> clobber a
  // computed default (e.g. the plugin passes dataRoot: undefined).
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      (config as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return config;
}

export function ensureWorkspace(config: FonsConfig): void {
  for (const dir of Object.values(config.paths)) {
    ensureDir(dir);
  }
  ensureDir(path.join(config.paths.state, "external"));
  ensureDir(path.join(config.paths.snapshots, "git"));

  const workspaceFile = path.join(config.dataRoot, "workspace.json");
  if (!fileExists(workspaceFile)) {
    atomicWriteJson(workspaceFile, {
      schema: 1,
      id: config.workspaceId,
      name: config.workspaceName,
      path: config.workspaceRoot,
      created_at: new Date().toISOString(),
    });
  }

  // If the data directory lives inside the workspace, keep it out of Git.
  const gitignore = path.join(config.dataRoot, ".gitignore");
  if (!fileExists(gitignore)) {
    atomicWriteFile(gitignore, "*\n!.gitignore\n");
  }

  for (const [name, content] of Object.entries(CORE_TEMPLATES)) {
    const file = path.join(config.paths.core, name);
    if (!fileExists(file)) {
      atomicWriteFile(file, content);
    }
  }
}

export function readWorkspaceInfo(config: FonsConfig): {
  id: string;
  name: string;
  path: string;
  created_at?: string;
} {
  return readJson(path.join(config.dataRoot, "workspace.json"), {
    id: config.workspaceId,
    name: config.workspaceName,
    path: config.workspaceRoot,
  });
}

export function externalSessionFile(config: FonsConfig, externalId: string): string {
  return path.join(config.paths.state, "external", `${sha256(externalId).slice(0, 24)}.json`);
}

export function sessionDir(config: FonsConfig, sessionId: string): string {
  if (!/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) {
    throw new Error(`Invalid session id: ${sessionId}`);
  }
  return path.join(config.paths.sessions, sessionId);
}

export function sessionFile(config: FonsConfig, sessionId: string, name: string): string {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    !/^[A-Za-z0-9._-]+$/.test(name) ||
    path.isAbsolute(name) ||
    path.basename(name) !== name
  ) {
    throw new Error(`Invalid session file name: ${name}`);
  }
  return path.join(sessionDir(config, sessionId), name);
}

export function coreFile(config: FonsConfig, name: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error(`Invalid core memory name: ${name}`);
  return path.join(config.paths.core, name.endsWith(".md") ? name : `${name}.md`);
}

export function listCoreFiles(config: FonsConfig): string[] {
  try {
    return fs
      .readdirSync(config.paths.core)
      .filter((f) => f.endsWith(".md"))
      .sort();
  } catch {
    return [];
  }
}

export function isEmptyAdaptationCore(content: string): boolean {
  return content.trim() === CORE_TEMPLATES["adaptation.md"].trim();
}

export function describeConfig(config: FonsConfig): Record<string, unknown> {
  return {
    workspaceRoot: config.workspaceRoot,
    workspaceName: config.workspaceName,
    dataRoot: config.dataRoot,
    workspaceId: config.workspaceId,
    disabled: config.disabled,
    snapshotEnabled: config.snapshotEnabled,
    fsync: config.fsync,
    recoveryGapMs: config.recoveryGapMs,
    minSnapshotIntervalMs: config.minSnapshotIntervalMs,
  };
}
