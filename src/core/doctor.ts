import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { FonsConfig } from "./types.js";
import { listCoreFiles, sessionFile } from "./config.js";
import { verifyAllSessions } from "./ledger.js";
import { listSessions } from "./sessions.js";
import { listTombstones } from "./tombstones.js";
import { listSnapshots, shadowGitDir } from "./code.js";
import { isPageRecord, pagesChecksum } from "./pages.js";
import {
  dirExists,
  fileExists,
  formatLocal,
  readJson,
  readJsonl,
  readTextFile,
} from "./util.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  generated_at: string;
  workspace: string;
  data_root: string;
  checks: DoctorCheck[];
  issues: string[];
  stats: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export interface DoctorOptions {
  integration?: "none" | "opencode";
}

export function runDoctor(config: FonsConfig, options: DoctorOptions = {}): DoctorReport {
  const checks: DoctorCheck[] = [];
  const issues: string[] = [];
  const add = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail });
    if (!ok) issues.push(`${name}: ${detail}`);
  };

  const nodeMajor = Number(process.versions.node.split(".")[0] ?? 0);
  const nodeMinor = Number(process.versions.node.split(".")[1] ?? 0);
  add(
    "node",
    nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 5),
    `Node ${process.versions.node} (requires >=22.5)`,
  );

  let gitVersion = "";
  try {
    gitVersion = execFileSync("git", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    add("git", true, gitVersion);
  } catch {
    add("git", false, "git is not available on PATH; shadow snapshots are disabled");
  }

  add("workspace", dirExists(config.workspaceRoot), config.workspaceRoot);
  add("data_root", dirExists(config.dataRoot), config.dataRoot);
  try {
    fs.accessSync(config.dataRoot, fs.constants.W_OK);
    add("data_writable", true, "data root is writable");
  } catch {
    add("data_writable", false, "data root is not writable");
  }

  const core = listCoreFiles(config);
  const requiredCore = ["profile.md", "project.md", "active.md", "rules.md"];
  const missingCore = requiredCore.filter((name) => !core.includes(name));
  add(
    "core_memory",
    missingCore.length === 0,
    missingCore.length
      ? `missing: ${missingCore.join(", ")}`
      : `files: ${core.join(", ")}`,
  );

  let sessions: ReturnType<typeof listSessions> = [];
  let verifications: ReturnType<typeof verifyAllSessions> = [];
  try {
    sessions = listSessions(config);
    verifications = verifyAllSessions(config);
    add("session_store", true, `${sessions.length} session(s) readable`);
  } catch (error) {
    add(
      "session_store",
      false,
      error instanceof Error ? error.message : String(error),
    );
  }
  const broken = verifications.filter((v) => !v.ok);
  add(
    "ledger",
    broken.length === 0,
    broken.length
      ? `${broken.length} broken session(s): ${broken
          .map((v) => `${v.session_id} (${v.issues[0] ?? "unknown"})`)
          .join("; ")}`
      : `${verifications.length} session ledger(s) verified`,
  );

  let eventMismatch = 0;
  let futureEvents = 0;
  let staleOpen = 0;
  const now = Date.now();
  for (const meta of sessions) {
    if (meta.status === "open" && now - Date.parse(meta.last_event_at) > config.recoveryGapMs) {
      staleOpen++;
    }
    if (Date.parse(meta.last_event_at) > now + 5 * 60 * 1000) futureEvents++;
    try {
      const rawEvents = readJsonl<unknown>(sessionFile(config, meta.id, "events.jsonl"));
      const events = rawEvents.filter(
        (event): event is { event_id: string } =>
          isRecord(event) && typeof event.event_id === "string",
      );
      if (
        rawEvents.length !== meta.event_count ||
        events.length !== rawEvents.length
      ) {
        eventMismatch++;
      }
    } catch {
      eventMismatch++;
    }
  }
  add(
    "session_meta",
    eventMismatch === 0 && futureEvents === 0,
    `${sessions.length} session(s), ${eventMismatch} event-count mismatch(es), ${futureEvents} future timestamp(s)`,
  );
  if (staleOpen) {
    add(
      "recovery",
      true,
      `${staleOpen} open session(s) look stale; run "fons-mnemosyne session recover" to generate recovery views`,
    );
  } else {
    add("recovery", true, "no stale open sessions");
  }

  let pageCount = 0;
  let badPages = 0;
  let unverifiedPages = 0;
  const pageProblems: string[] = [];
  for (const meta of sessions) {
    try {
      const rawPages = readJsonl<unknown>(sessionFile(config, meta.id, "pages.jsonl"), {
        strict: true,
      });
      const pages = rawPages.filter(isPageRecord);
      const invalidPageIndexes = new Set<number>();
      pageCount += pages.length;
      const rawEvents = readJsonl<unknown>(sessionFile(config, meta.id, "events.jsonl"));
      const ledgerEvents = new Set(
        rawEvents
          .filter(
            (event): event is { event_id: string } =>
              isRecord(event) && typeof event.event_id === "string",
          )
          .map((event) => event.event_id),
      );
      rawPages.forEach((page, index) => {
        if (!isPageRecord(page)) {
          invalidPageIndexes.add(index);
          return;
        }
        if (page.session_id !== meta.id) invalidPageIndexes.add(index);
        if (page.event_ids.some((id) => !ledgerEvents.has(id))) invalidPageIndexes.add(index);
        if (!page.title || !page.summary) invalidPageIndexes.add(index);
      });
      const cacheMetadataPresent =
        typeof meta.pages_built_seq === "number" &&
        typeof meta.pages_built_hash === "string" &&
        typeof meta.pages_built_checksum === "string";
      let cacheInvalid = false;
      if (!cacheMetadataPresent) {
        cacheInvalid = true;
        unverifiedPages += Math.max(1, pages.length);
      } else if (
        meta.pages_built_seq !== meta.last_seq ||
        meta.pages_built_hash !== meta.last_hash ||
        meta.pages_built_checksum !== pagesChecksum(pages)
      ) {
        cacheInvalid = true;
      }
      if (cacheInvalid && rawPages.length) {
        for (let index = 0; index < rawPages.length; index++) {
          invalidPageIndexes.add(index);
        }
      }
      badPages += invalidPageIndexes.size + (cacheInvalid && !rawPages.length ? 1 : 0);
    } catch (error) {
      badPages++;
      pageProblems.push(error instanceof Error ? error.message : String(error));
    }
  }
  add(
    "pages",
    badPages === 0,
    `${pageCount} page(s) across ${sessions.length} session(s)` +
      `${badPages ? `, ${badPages} invalid` : ""}` +
      `${unverifiedPages ? `, ${unverifiedPages} unverified` : ""}` +
      `${pageProblems.length ? `: ${pageProblems[0]}` : ""}`,
  );

  let tombstones: ReturnType<typeof listTombstones> = [];
  try {
    tombstones = listTombstones(config);
    const applied = tombstones.filter((t) => t.status === "applied");
    add(
      "tombstones",
      tombstones.every((t) => Boolean(t.id) && Boolean(t.from) && Boolean(t.to)),
      `${tombstones.length} manifest(s), ${applied.length} applied`,
    );
  } catch (error) {
    add(
      "tombstones",
      false,
      error instanceof Error ? error.message : String(error),
    );
  }

  let snapshots: ReturnType<typeof listSnapshots> = [];
  try {
    snapshots = listSnapshots(config);
    if (snapshots.length) {
      const gitDir = shadowGitDir(config);
      const headFile = path.join(gitDir, "HEAD");
      let repoOk = fileExists(headFile);
      if (repoOk) {
        try {
          execFileSync("git", ["--git-dir", gitDir, "rev-parse", "HEAD"], {
            encoding: "utf8",
            stdio: ["ignore", "ignore", "ignore"],
            windowsHide: true,
          });
        } catch {
          repoOk = false;
        }
      }
      add(
        "code_history",
        repoOk,
        repoOk
          ? `${snapshots.length} snapshot(s), shadow repo OK`
          : `${snapshots.length} snapshot(s) indexed but shadow repo is unreadable`,
      );
    } else {
      add("code_history", true, "no code snapshots yet");
    }
  } catch (error) {
    add(
      "code_history",
      false,
      error instanceof Error ? error.message : String(error),
    );
  }

  if (options.integration === "opencode") {
    const pluginFile = path.join(config.workspaceRoot, ".opencode", "plugins", "fons-mnemosyne.js");
    const skillFile = path.join(
      config.workspaceRoot,
      ".opencode",
      "skills",
      "fons-mnemosyne",
      "SKILL.md",
    );
    const configFile = path.join(config.workspaceRoot, "opencode.json");
    const configJsonc = path.join(config.workspaceRoot, "opencode.jsonc");
    const mcpConfigured = hasMcpEntry(configFile) || hasMcpEntry(configJsonc);
    add(
      "install",
      fileExists(pluginFile) && fileExists(skillFile) && mcpConfigured,
      [
        fileExists(pluginFile) ? "plugin ok" : "plugin missing",
        fileExists(skillFile) ? "skill ok" : "skill missing",
        mcpConfigured ? "mcp ok" : "mcp missing",
      ].join(", "),
    );
  }

  const workspaceFile = path.join(config.dataRoot, "workspace.json");
  if (fileExists(workspaceFile)) {
    const info = readJson<{ id?: string; path?: string }>(workspaceFile, {});
    add(
      "workspace_id",
      info.id === config.workspaceId,
      info.id === config.workspaceId
        ? info.id ?? "unknown"
        : `expected ${config.workspaceId}, found ${info.id ?? "none"}`,
    );
  } else {
    add("workspace_id", false, "workspace.json is missing; run \"fons-mnemosyne init\"");
  }

  const rules = readTextFile(path.join(config.paths.core, "rules.md"));
  add(
    "rules",
    rules.includes("ledger") || rules.includes("帳本"),
    rules.trim() ? "core/rules.md present" : "core/rules.md is empty",
  );

  return {
    ok: issues.length === 0,
    generated_at: new Date().toISOString(),
    workspace: config.workspaceRoot,
    data_root: config.dataRoot,
    checks,
    issues,
    stats: {
      sessions: sessions.length,
      open_sessions: sessions.filter((s) => s.status === "open").length,
      events: sessions.reduce((sum, s) => sum + s.event_count, 0),
      pages: pageCount,
      tombstones: tombstones.length,
      snapshots: snapshots.length,
      last_session: sessions[0]
        ? {
            id: sessions[0].id,
            title: sessions[0].title,
            last_event_at: sessions[0].last_event_at,
            local: formatLocal(sessions[0].last_event_at),
          }
        : null,
    },
  };
}

function hasMcpEntry(file: string): boolean {
  if (!fileExists(file)) return false;
  const raw = readTextFile(file);
  if (!raw.trim()) return false;
  try {
    const parsed = JSON.parse(stripJsonc(raw)) as {
      mcp?: Record<string, unknown>;
      mcpServers?: Record<string, unknown>;
    };
    return Boolean(
      parsed.mcp?.["fons-mnemosyne"] || parsed.mcpServers?.["fons-mnemosyne"],
    );
  } catch {
    return /"fons-mnemosyne"\s*:/.test(raw);
  }
}

export function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    const next = raw[i + 1];
    if (lineComment) {
      if (char === "\n") {
        lineComment = false;
        out += char;
      }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    out += char;
  }
  return out;
}
