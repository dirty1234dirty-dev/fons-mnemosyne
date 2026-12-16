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
description: Persistent, event-sourced project memory with pull-only, relevance-gated recall. Trigger proactively when resuming or continuing earlier/interrupted work, editing existing project files whose design or decisions are not in the current context, asking what/why something was decided or changed earlier, referencing a previous session ("上次", "之前", "接續", "繼續上次", "last time", "before", "continue", "resume"), or when the user asks to remember, forget, recover, restore, or roll back. Make one small targeted lookup (600-1200 tokens) instead of dumping memory. Skip only brand-new self-contained tasks.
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

Memory is pull-only and relevance-gated: retrieve only what the current task depends on. Never dump all memories, full transcripts, or broad context bundles. A trigger match means at least one small targeted recall call; it does not mean loading everything.

**Trigger conditions — check at the start of a task:**
- **Resume or continue earlier work:** interrupted task, "continue", "where were we", "resume", "接續", "繼續", "繼續上次", "之前", "上次", or any reference to prior session state. Make one targeted \`fons_mnemosyne_search\` or \`fons_mnemosyne_context\` call with concrete terms (file, feature, symbol, error) and budget 600–1200. Call \`fons_mnemosyne_recover { latest: true }\` only when actually resuming an interrupted session.
- **Existing project files, features, or decisions:** before modifying code or behavior that came from earlier sessions, call \`fons_mnemosyne_search\` or \`fons_mnemosyne_context\` with the path/symbol/feature; before relying on details of old edits, call \`fons_mnemosyne_change_log\` and \`fons_mnemosyne_change_show\`.
- **Questions about earlier choices/changes:** "what did we decide", "why did we change", "remember when": search or context with specific terms and verify source event IDs.
- **Stored preferences, rules, or project facts:** use \`fons_mnemosyne_memories\` with specific tags/category/query rather than listing everything.
- **Forget, restore, or rollback:** run \`fons_mnemosyne_forget\` as a dry run first, or use \`fons_mnemosyne_code_restore\` for code history.
- **Skip memory entirely only when the request is new and self-contained** with no dependency on earlier work, or the user explicitly says not to use memory. When a trigger matches, do not default to zero recall calls just because recall was not explicitly requested.

1. **Starting or resuming work**
   - If any trigger above matches, make one focused lookup first (search/context with concrete terms, or recover for an interrupted session).
   - If the task is new or self-contained, skip memory entirely.
   - Prefer several specific terms (file, feature, error) over one vague word: results are ranked by BM25 with morphology normalization (deploy/deployed/deploying match), and multi-term queries require coverage so unrelated entries are excluded.
   - Stop after 1–2 focused calls if results are empty; refine with concrete identifiers instead of repeating vague broad queries. A query with no searchable terms returns no hits.

2. **Before relying on earlier details**
   - Call \`fons_mnemosyne_search\` with keywords, a file name, an error message, or a question; call \`fons_mnemosyne_memories\` for stored preferences, rules, and project facts.
   - Prefer several specific terms (file, feature, error) over one vague word: results are ranked by BM25 with morphology normalization (deploy/deployed/deploying match), and multi-term queries require coverage so unrelated entries are excluded.
   - Search returns pages and raw events with source event IDs. Read a page or event only when that specific detail matters. A query with no searchable terms returns no hits.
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
   - \`fons_mnemosyne_catalog\` groups visible pages into hour/day/week/month buckets with work-type summaries and lists \`work_type_switch\` and \`proactive_size\` compaction segments.
   - Pass \`work_type\` (coding, debugging, planning, research, writing, product, operations, data) together with \`from\`/\`to\` when the user asks what happened in a field or period.
   - \`fons_mnemosyne_search\`, \`context\`, \`memory\`, and \`consolidate\` also accept \`work_type\`.
   - When a switch compaction appears, treat its summary as a pointer: confirm details through the listed source event IDs before relying on them.

6. **Proactive checkpoint and compaction**
   - Write a short factual \`fons_mnemosyne_checkpoint\` at decisions, plan changes, sets of edits, after unusually large tool outputs, and when switching topic or work type. Do this before the host context window fills or compacts.
   - Let automatic reversible segment compaction handle long conversations: it appends a \`compaction\` when the work type switches or when the current segment reaches its proactive budget (\`FONS_MNEMOSYNE_SEGMENT_PROACTIVE_TOKENS\`, default 8000; \`FONS_MNEMOSYNE_SEGMENT_PROACTIVE_EVENTS\`, default 40), checked at user-message boundaries and at recorder idle. Set a threshold to \`0\` to disable that trigger, or \`FONS_MNEMOSYNE_SEGMENT_COMPACTION=0\` to disable all segment compaction.
   - Never paste a whole transcript into a reply or hand-write a compaction summary. Treat stored compactions as pointers: verify details through their source event IDs before relying on them.

7. **Code history**
   - \`fons_mnemosyne_code_history\` lists shadow Git snapshots.
   - \`fons_mnemosyne_code_restore\` with \`mode: "as-of"\` and \`at\` restores files as of a time.
   - \`mode: "undo"\` with \`from\`/\`to\` reverse-applies the changes in that range.
   - Always inspect the result; a safety snapshot is taken first, and conflicts are reported instead of guessed.

8. **Ending a session**
   - When the user says the work is done, call \`fons_mnemosyne_session_close\`. It writes the final \`session.md\`, rebuilds pages, and takes a code snapshot.
   - Do not write your own "session end" timestamp; the system records it.
   - If the session was interrupted, core CLI/HTTP/MCP startup regenerates the missing Markdown before accepting new work. The optional OpenCode adapter instead reports the failure and retries on later activity without claiming recovery succeeded.

## Rules

- Core memory (\`profile.md\`, \`project.md\`, \`active.md\`, \`rules.md\`) is for stable facts, not transcripts. Use \`fons_mnemosyne_core_get\` / \`fons_mnemosyne_core_set\` sparingly; it is not injected automatically.
- Prefer one good checkpoint over many noisy notes.
- Keep memory output focused: small budgets, specific queries, and only the sections relevant to the current task. Do not retry a query that returned no hits with a broader vague word; add concrete identifiers instead.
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
- Before continuing or modifying earlier work, make one targeted recall: memory is pull-only and relevance-gated. On a continuation/resume/interrupted task, existing-file edit, "previous/earlier/上次/之前/接續/繼續上次" reference, or explicit recall request, call \`fons_mnemosyne_search\` or \`fons_mnemosyne_context\` with concrete keywords, file names, symbols, or error text and a small budget (600–1200 tokens), and use \`fons_mnemosyne_memories\` for stored preferences/rules/facts. Use \`fons_mnemosyne_recover { latest: true }\` only when resuming an interrupted session. Skip memory only for brand-new self-contained tasks; when a trigger matches, do not stop at zero recall calls just because recall was not explicitly requested. Do not dump all memories, full \`session.md\`, or full transcripts.
- To find work by period or field: \`fons_mnemosyne_catalog\` with \`from\`/\`to\`, \`work_type\`, and \`granularity\`; \`search\`/\`context\`/\`memory\` also accept \`work_type\`.
- Segment compactions (\`work_type_switch\` or proactive size thresholds: 8000 tokens / 40 events by default, checked at user-message boundaries and recorder idle) are derived, reversible summaries. Treat them as pointers to their source event IDs; verify details before relying on them, and never fabricate or backdate one.
- Proactive checkpointing: at decisions, plan changes, large tool outputs, or before a topic/work-type switch or host compaction, call \`fons_mnemosyne_checkpoint\` with a short factual note/summary; do not wait for the context window to fill.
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
