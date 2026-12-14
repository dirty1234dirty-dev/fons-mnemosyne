import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FonsConfig } from "./core/types.js";
import { ensureWorkspace } from "./core/config.js";
import { atomicWrite, atomicWriteJson, ensureDir, fileExists, readTextFile, toPosix } from "./core/util.js";
import { stripJsonc } from "./core/doctor.js";

export interface InstallOptions {
  global?: boolean;
  writeConfig?: boolean;
}

export interface InstallResult {
  ok: boolean;
  message: string;
  workspace: string;
  data_root: string;
  target: string;
  files: string[];
  notes: string[];
  mcp_command: string[];
}

export const SKILL_CONTENT = `---
name: fons-mnemosyne
description: Persistent, event-sourced project memory. Use before continuing interrupted work, before answering questions about earlier decisions or changes, when the user asks to remember/forget a time range, or when you need to restore code from history. Triggers on "上次", "之前", "remember", "forget", "recover", "what did we decide", "restore", "rollback".
---

# Fons-Mnemosyne's

This workspace has a local, event-sourced memory. A plugin records user/assistant messages, reasoning, tool calls/results, file edits, checkpoints, and code snapshots automatically. The ledger is append-only and the timestamps/IDs are written by the system. Markdown files are generated views, never the source of truth.

## Mandatory session protocol

- Never write, guess, or backdate a timestamp or event ID. The system writes \`ts_utc\`, IDs, sequence numbers, and hashes.
- Do not manually duplicate messages, tool results, or diffs; the plugin records them.
- At every turn end and session end the plugin regenerates the complete \`session.md\`. If a session is interrupted, core CLI/HTTP/MCP startup regenerates its full \`session.md\` and \`recovery/<id>.md\` before accepting new work and stops on recovery failure. The optional OpenCode adapter fails open so it cannot break its host, but it reports the error, retries on later activity, and never claims recovery succeeded.
- When the user asks to end the session, call \`fons_mnemosyne_session_close\`; it writes the final Markdown and a shadow Git snapshot.
- All code additions/modifications are captured as \`file.edit\` / \`file.changed\` events plus \`code.snapshot\` commits. Never claim a file changed or a task completed unless the ledger or tool result confirms it.
- At decisions, plan changes, sets of edits, or before compaction, call \`fons_mnemosyne_checkpoint\` with a short factual note.

## When to use it

Memory is pull-only and relevance-gated: retrieve it only when the current task or user question actually depends on earlier work. Never dump all memories, full transcripts, or broad context bundles into the conversation.

1. **Starting or resuming work**
   - Do not call memory tools by default. If the task is new or self-contained, skip memory entirely.
   - Only when the current request depends on earlier work (interrupted task, earlier decisions, changes, or an explicit request to recall), call \`fons_mnemosyne_search\` with specific keywords or \`fons_mnemosyne_context\` with a short task description and a small budget (600–1200 tokens).
   - Call \`fons_mnemosyne_recover\` with \`latest: true\` only when resuming an interrupted session; do not request \`full_markdown\` or call \`fons_mnemosyne_session_markdown\` unless the user explicitly asks for the complete transcript.

2. **Before relying on earlier details**
   - Call \`fons_mnemosyne_search\` with keywords, a file name, an error message, or a question.
   - Search returns pages and raw events with source event IDs. Read a page or event only when that specific detail matters.
   - Never invent a timestamp, event ID, file change, or completed action.

3. **Recording judgment**
   - At a decision, plan change, set of edits, or before compaction, call \`fons_mnemosyne_checkpoint\`:
     \`\`\`json
     { "note": "Decided to use JSONL ledger; SQLite rejected for portability.", "summary": "Optional longer summary" }
     \`\`\`
   - Use \`fons_mnemosyne_record\` for a single factual note that is not part of a checkpoint.
   - Do not record secrets, tokens, or passwords.

4. **Time-range deletion**
   - First run \`fons_mnemosyne_forget\` with \`from\`, \`to\`, and no \`apply\` to get an impact report.
   - Show the impact to the user. Only set \`apply: true\` after the user confirms.
   - The result includes a manifest id. Undo with \`fons_mnemosyne_restore\` and that id.

5. **Finding work by time and work type**
   - \`fons_mnemosyne_catalog\` groups visible pages into hour/day/week/month buckets with work-type summaries and lists \`work_type_switch\` compaction segments.
   - Pass \`work_type\` (coding, debugging, planning, research, writing, product, operations, data) together with \`from\`/\`to\` when the user asks what happened in a field or period.
   - \`fons_mnemosyne_search\`, \`context\`, \`memory\`, and \`consolidate\` also accept \`work_type\`.
   - When a switch compaction appears, treat its summary as a pointer: confirm details through the listed source event IDs before relying on them.

6. **Code history**
   - \`fons_mnemosyne_code_history\` lists shadow Git snapshots.
   - \`fons_mnemosyne_code_restore\` with \`mode: "as-of"\` and \`at\` restores files as of a time.
   - \`mode: "undo"\` with \`from\`/\`to\` reverse-applies the changes in that range.
   - Always inspect the result; a safety snapshot is taken first, and conflicts are reported instead of guessed.

6. **Ending a session**
   - When the user says the work is done, call \`fons_mnemosyne_session_close\`. It writes the final \`session.md\`, rebuilds pages, and takes a code snapshot.
   - Do not write your own "session end" timestamp; the system records it.
   - If the session was interrupted, core CLI/HTTP/MCP startup regenerates the missing Markdown before accepting new work. The optional OpenCode adapter instead reports the failure and retries on later activity without claiming recovery succeeded.

## Rules

- Core memory (\`profile.md\`, \`project.md\`, \`active.md\`, \`rules.md\`) is for stable facts, not transcripts. Use \`fons_mnemosyne_core_get\` / \`fons_mnemosyne_core_set\` sparingly; it is not injected automatically.
- Prefer one good checkpoint over many noisy notes.
- Keep memory output focused: small budgets, specific queries, and only the sections relevant to the current task.
- The complete session Markdown is available through \`fons_mnemosyne_session_markdown\`; it is regenerated at idle, close, dispose, and the next startup after an interruption.
- If the optional OpenCode adapter or its memory tools fail, continue the coding task and tell the user; retry on later activity, and never claim recovery succeeded or fabricate memory contents or timestamps.

## CLI equivalents

\`\`\`bash
fons-mnemosyne status
fons-mnemosyne session list
fons-mnemosyne session recover --latest
fons-mnemosyne search "query"
fons-mnemosyne context "task" --budget 1000
fons-mnemosyne catalog --granularity week --work-type coding
fons-mnemosyne checkpoint "note" --summary "summary"
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply
fons-mnemosyne restore --latest
fons-mnemosyne code list
fons-mnemosyne code restore --mode as-of --at 2026-11-24T12:00:00Z
fons-mnemosyne doctor
\`\`\`
`;

const AGENTS_SECTION = `<!-- fons-mnemosyne:begin -->
## Fons-Mnemosyne's

This project uses Fons-Mnemosyne's for persistent, event-sourced memory. The plugin records the session automatically; timestamps and event IDs are system-generated.

**Mandatory session protocol**

- Never write, guess, or backdate a timestamp or event ID. The ledger writes them.
- Every message, reasoning block, tool call/result, file diff, checkpoint, and code snapshot is recorded automatically when the optional adapter is healthy.
- At every turn end and session end the system regenerates \`session.md\`. If a session is interrupted, core CLI/HTTP/MCP startup regenerates its full \`session.md\` and recovery view before accepting new work and fails closed. The optional OpenCode adapter fails open, reports the error, retries later, and never claims recovery succeeded.
- When the user asks to end the session, call \`fons_mnemosyne_session_close\`; it writes the final Markdown and a code snapshot.
- Before continuing earlier work: memory is pull-only and relevance-gated. Only when the current task depends on earlier work, call \`fons_mnemosyne_search\` or \`fons_mnemosyne_context\` with a specific query and a small budget (600–1200 tokens); use \`fons_mnemosyne_recover { latest: true }\` only when resuming an interrupted session. Do not dump all memories, full \`session.md\`, or full transcripts into the conversation.
- To find work by period or field: \`fons_mnemosyne_catalog\` with \`from\`/\`to\`, \`work_type\`, and \`granularity\`; \`search\`/\`context\`/\`memory\` also accept \`work_type\`.
- A \`work_type_switch\` compaction is a derived, reversible summary. Treat it as a pointer to its source event IDs; verify details before relying on them, and never fabricate or backdate one.
- At decisions, plan changes, and before compaction, call \`fons_mnemosyne_checkpoint\` with a short factual note.
- Time-range deletion is a dry run unless \`apply: true\` is passed; show the impact report first. Restore with the manifest id. Code restore uses \`fons_mnemosyne_code_restore\`.
- Never claim a file changed or a task completed unless the ledger or tool result confirms it.
<!-- fons-mnemosyne:end -->
`;

export async function install(
  config: FonsConfig,
  options: InstallOptions = {},
): Promise<InstallResult> {
  ensureWorkspace(config);
  const files: string[] = [];
  const notes: string[] = [];
  const global = Boolean(options.global);
  const target = global ? globalConfigRoot() : config.workspaceRoot;
  const opencodeDir = global ? target : path.join(target, ".opencode");
  const pluginDir = path.join(opencodeDir, "plugins");
  const skillDir = path.join(opencodeDir, "skills", "fons-mnemosyne");
  ensureDir(pluginDir);
  ensureDir(skillDir);

  const root = packageRoot();
  const distPlugin = path.join(root, "dist", "plugin.js");
  const distMcp = path.join(root, "dist", "mcp.js");
  if (!fileExists(distPlugin) || !fileExists(distMcp)) {
    notes.push("dist/ is incomplete. Run \"npm run build\" before restarting OpenCode.");
  }

  const pluginFile = path.join(pluginDir, "fons-mnemosyne.js");
  const importSpec = global
    ? pathToFileURL(distPlugin).href
    : relativeImport(path.dirname(pluginFile), distPlugin);
  atomicWrite(
    pluginFile,
    `// Generated by "fons-mnemosyne install". Re-run after upgrading Fons-Mnemosyne's.\n` +
      `export { FonsMnemosynePlugin as default } from ${JSON.stringify(importSpec)};\n`,
  );
  files.push(pluginFile);

  const skillFile = path.join(skillDir, "SKILL.md");
  atomicWrite(skillFile, SKILL_CONTENT);
  files.push(skillFile);

  const mcpCommand = [process.execPath, distMcp];
  const mcpEntry = {
    type: "local",
    command: mcpCommand,
    environment: global
      ? undefined
      : {
          FONS_MNEMOSYNE_WORKSPACE: config.workspaceRoot,
        },
    enabled: true,
    timeout: 10_000,
  };

  if (options.writeConfig !== false) {
    const configFile = chooseConfigFile(target);
    if (configFile) {
      const result = mergeMcpConfig(configFile, mcpEntry);
      files.push(configFile);
      if (result.backup) notes.push(`Backup written to ${result.backup}`);
      if (result.lostComments) {
        notes.push(
          `Comments in ${path.basename(configFile)} were not preserved; the backup has the original.`,
        );
      }
    } else {
      const snippetFile = path.join(target, "fons-mnemosyne-mcp.json");
      atomicWriteJson(snippetFile, {
        mcp: { "fons-mnemosyne": mcpEntry },
      });
      files.push(snippetFile);
      notes.push(
        `No opencode.json/opencode.jsonc found. Merge ${snippetFile} into your OpenCode config manually.`,
      );
    }
  }

  if (!global) {
    const agentsFile = path.join(target, "AGENTS.md");
    const existing = readTextFile(agentsFile);
    const currentBlock = /<!-- fons-mnemosyne:begin -->[\s\S]*?<!-- fons-mnemosyne:end -->/;
    if (currentBlock.test(existing)) {
      const next = existing.replace(currentBlock, AGENTS_SECTION.trim());
      atomicWrite(agentsFile, next.endsWith("\n") ? next : next + "\n");
    } else {
      const next = existing.trim()
        ? `${existing.trimEnd()}\n\n${AGENTS_SECTION}`
        : `# Agent instructions\n\n${AGENTS_SECTION}`;
      atomicWrite(agentsFile, next.endsWith("\n") ? next : next + "\n");
    }
    files.push(agentsFile);
  }

  notes.push("Restart OpenCode (or reload the project) to load the plugin and MCP server.");
  notes.push("Run \"fons-mnemosyne doctor\" to verify the installation.");

  return {
    ok: true,
    message: global
      ? "Installed Fons-Mnemosyne's globally (plugin, skill, MCP config)."
      : "Installed Fons-Mnemosyne's in this project (plugin, skill, MCP config, AGENTS.md).",
    workspace: config.workspaceRoot,
    data_root: config.dataRoot,
    target,
    files,
    notes,
    mcp_command: mcpCommand,
  };
}

export function globalConfigRoot(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim()) return path.join(xdg, "opencode");
  return path.join(os.homedir(), ".config", "opencode");
}

function chooseConfigFile(target: string): string | null {
  const json = path.join(target, "opencode.json");
  const jsonc = path.join(target, "opencode.jsonc");
  if (fileExists(json)) return json;
  if (fileExists(jsonc)) return jsonc;
  return json;
}

function mergeMcpConfig(
  file: string,
  entry: Record<string, unknown>,
): { backup?: string; lostComments: boolean } {
  let raw = "";
  let parsed: Record<string, unknown> = {};
  let lostComments = false;
  if (fileExists(file)) {
    raw = readTextFile(file);
    if (raw.trim()) {
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        parsed = JSON.parse(stripJsonc(raw)) as Record<string, unknown>;
        lostComments = /\/\/|\/\*/.test(raw);
      }
    }
  }
  const mcp = (parsed.mcp && typeof parsed.mcp === "object"
    ? (parsed.mcp as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  mcp["fons-mnemosyne"] = entry;
  parsed.mcp = mcp;
  parsed.$schema = parsed.$schema ?? "https://opencode.ai/config.json";

  let backup: string | undefined;
  if (fileExists(file)) {
    backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
  }
  atomicWriteJson(file, parsed);
  return { backup, lostComments };
}

function relativeImport(fromDir: string, targetFile: string): string {
  const raw = path.relative(fromDir, targetFile);
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    return pathToFileURL(targetFile).href;
  }
  const rel = toPosix(raw);
  if (rel.startsWith(".")) return rel;
  return `./${rel}`;
}

function packageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const base = path.basename(here);
  if (base === "dist" || base === "src") return path.dirname(here);
  return path.resolve(here, "..");
}
