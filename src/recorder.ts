import fs from "node:fs";
import path from "node:path";
import type { SessionMeta, FonsConfig, FonsEvent } from "./core/types.js";
import { ensureWorkspace, getConfig } from "./core/config.js";
import {
  closeSession,
  ensureSessionForExternal,
  getSession,
  recoverOpenSessions,
  regenerateSessionMarkdown,
} from "./core/sessions.js";
import { ensurePagesForSession } from "./core/pages.js";
import { buildHybridMemory } from "./core/memory.js";
import { snapshot } from "./core/code.js";
import { diffStats, unifiedDiff } from "./core/diff.js";
import { isBlobRef, resolveBlob } from "./core/blob.js";
import { assertRecordingEnabled } from "./core/ledger.js";
import { compactSegmentOnTurn } from "./core/segment.js";
import {
  defangToolMarkup,
  ensureDir,
  formatLocal,
  logToStderr,
  nowIso,
  readFileSafe,
  sha256,
  truncate,
} from "./core/util.js";

export type SourceTimestamp = string | number | Date;

export interface SessionHints {
  title?: string;
  agent?: string;
  model?: string;
  parentId?: string;
  source?: string;
}

export interface ProviderSession {
  id: string;
  title?: string;
  parentId?: string;
}

export interface ProviderError {
  name?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ProviderMessageBase {
  id: string;
  sessionID?: string;
  agent?: string;
  model?: string;
  time: {
    created: number;
    completed?: number;
  };
  summary?: { title?: string };
  error?: ProviderError;
}

export interface UserMessage extends ProviderMessageBase {
  role: "user";
}

export interface AssistantMessage extends ProviderMessageBase {
  role: "assistant";
  providerID?: string;
  modelID?: string;
  mode?: string;
  tokens?: unknown;
  cost?: unknown;
  finish?: string;
}

export interface UserAttachment {
  filename?: string;
  mime?: string;
  url?: string;
  source?: unknown;
}

export interface ToolStateBase {
  input?: unknown;
  metadata?: unknown;
  time: { start: number; end?: number };
}

export type ToolState =
  | (ToolStateBase & { status: "pending" | "running" })
  | (ToolStateBase & {
      status: "completed";
      output?: unknown;
      title?: string;
      time: { start: number; end: number };
    })
  | (ToolStateBase & {
      status: "error";
      error?: unknown;
      time: { start: number; end: number };
    });

export interface ToolResult {
  output?: unknown;
  title?: string;
  metadata?: unknown;
  sourceCreatedAt?: SourceTimestamp;
  sourceCompletedAt?: SourceTimestamp;
}

export interface MessagePartBase {
  id?: string;
  messageID: string;
  sessionID?: string;
}

export type MessagePart =
  | (MessagePartBase & {
      type: "text";
      text: string;
      synthetic?: boolean;
      ignored?: boolean;
    })
  | (MessagePartBase & { type: "reasoning"; text: string })
  | (MessagePartBase & {
      type: "tool";
      tool: string;
      callID: string;
      state: ToolState;
    })
  | (MessagePartBase & {
      type: "patch";
      id: string;
      hash: string;
      files: string[];
    })
  | (MessagePartBase & {
      type: "file";
      filename?: string;
      mime?: string;
      url?: string;
      source?: unknown;
    });

export interface TodoItem {
  id?: string;
  content?: string;
  status?: string;
  priority?: string;
  [key: string]: unknown;
}

interface RecordingMessageFields {
  messageId?: string;
  partId?: string;
  agent?: string;
  model?: string;
  sourceCreatedAt?: SourceTimestamp;
  sourceCompletedAt?: SourceTimestamp;
}

export interface UserMessageInput extends RecordingMessageFields {
  type: "user_message";
  text?: string;
  attachments?: UserAttachment[];
  title?: string;
}

export interface AssistantOutputInput extends RecordingMessageFields {
  type: "assistant_output";
  text: string;
  mode?: string;
  tokens?: unknown;
  cost?: unknown;
  finish?: string;
}

export interface AssistantReasoningInput extends RecordingMessageFields {
  type: "assistant_reasoning";
  text: string;
}

interface RecordingToolFields {
  callId: string;
  tool?: string;
  input?: unknown;
  messageId?: string;
  sourceCreatedAt?: SourceTimestamp;
  sourceCompletedAt?: SourceTimestamp;
  metadata?: unknown;
}

export interface ToolCallInput extends RecordingToolFields {
  type: "tool_call";
  tool: string;
  input: unknown;
}

export interface ToolResultInput extends RecordingToolFields {
  type: "tool_result";
  output: unknown;
  title?: string;
}

export interface ToolErrorInput extends RecordingToolFields {
  type: "tool_error";
  error: unknown;
}

interface RecordingFileFields {
  path: string;
  tool?: string;
  callId?: string;
  messageId?: string;
  sourceCreatedAt?: SourceTimestamp;
}

export interface FileAddInput extends RecordingFileFields {
  type: "file_add";
  content: string;
}

export interface FileModifyInput extends RecordingFileFields {
  type: "file_modify";
  before?: string;
  after?: string;
  diff?: string;
  content?: string;
}

export interface FileDeleteInput extends RecordingFileFields {
  type: "file_delete";
  before: string;
}

export interface CheckpointInput {
  type: "checkpoint";
  note: string;
  summary?: string;
}

export interface CommandInput {
  type: "command";
  name: string;
  arguments: string;
  output?: unknown;
  exitCode?: number;
  cwd?: string;
  callId?: string;
  messageId?: string;
  sourceCreatedAt?: SourceTimestamp;
}

export interface TodoInput {
  type: "todo";
  todos: TodoItem[];
}

export interface CompactionInput {
  type: "compaction";
  reason: string;
  context?: string;
}

export interface SessionErrorInput {
  type: "session_error";
  error: unknown;
}

export type RecordingInput =
  | UserMessageInput
  | AssistantOutputInput
  | AssistantReasoningInput
  | ToolCallInput
  | ToolResultInput
  | ToolErrorInput
  | FileAddInput
  | FileModifyInput
  | FileDeleteInput
  | CheckpointInput
  | CommandInput
  | TodoInput
  | CompactionInput
  | SessionErrorInput;

interface PendingContentPart {
  kind: "text" | "reasoning";
  text: string;
}

interface PendingMessage {
  info?: AssistantMessage;
  parts: Map<string, PendingContentPart>;
  updatedAt: number;
}

interface FileBefore {
  path: string;
  content: string | null;
}

const FILE_TOOLS = new Set([
  "edit",
  "write",
  "patch",
  "multiedit",
  "multi-edit",
  "apply_patch",
  "apply-patch",
  "notebookedit",
  "notebook-edit",
]);
const PRIVATE_PATH_TOOLS = new Set([
  ...FILE_TOOLS,
  "read",
  "readfile",
  "read-file",
  "read_file",
]);
const PRIVATE_PATH_ARG_KEYS = ["filePath", "file_path", "path", "file", "filename", "files", "paths", "filePaths"];

const REDACTED = "[REDACTED]";
const REDACTED_PRIVATE_FILE = "[REDACTED_PRIVATE_FILE]";
const PRIVATE_SEGMENT_RE =
  /^(?:\.env.*|opencode\.json(?:\..*)?|\.npmrc|\.pypirc|\.ssh|\.aws|\.gnupg|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials.*|secrets.*|auth\.json|token\.json)$/i;
const PRIVATE_EXTENSION_RE = /\.(?:pem|key|p12|pfx)$/i;
const SENSITIVE_KEYS = new Set([
  "auth",
  "authorization",
  "clientsecret",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "password",
  "passwd",
  "privatekey",
  "secret",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
]);

function redactSecretText(text: string): string {
  return text
    .replace(/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g, REDACTED)
    .replace(/\b(https?:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
    .replace(/([?&](?:access_token|token|api_key|apikey|sig|signature)=)[^&\s]+/gi, `$1${REDACTED}`)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED)
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/\b(?:sk[-_](?:(?:live|test)[-_])?|pk[-_](?:(?:live|test)[-_])?)[A-Za-z0-9_-]{12,}\b|\b(?:rk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,})\b/g, REDACTED)
    .replace(/(\b["']?(?:password|passwd|client[_-]?secret|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|authorization|credentials?)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1${REDACTED}`)
    .replace(/(^|\s)(--(?:password|passwd|client[_-]?secret|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|authorization|credentials?)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1$2${REDACTED}`);
}

function redactSensitive(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactSecretText(value);
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value)) return REDACTED;
  if (value instanceof Error) {
    return {
      name: redactSecretText(value.name),
      message: redactSecretText(value.message),
      stack: value.stack ? redactSecretText(value.stack) : undefined,
    };
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => redactSensitive(entry, seen));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    out[key] = SENSITIVE_KEYS.has(normalized) ? REDACTED : redactSensitive(entry, seen);
  }
  return out;
}

function isPrivateWorkspacePath(abs: string, workspaceRoot: string): boolean {
  const rel = path.relative(workspaceRoot, abs).replace(/\\/g, "/");
  if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return true;
  if (rel.toLowerCase() === "readme") return true;
  return rel
    .split("/")
    .some((segment) => PRIVATE_SEGMENT_RE.test(segment) || PRIVATE_EXTENSION_RE.test(segment));
}

function hasSymlinkComponent(abs: string, workspaceRoot: string): boolean {
  const root = path.resolve(workspaceRoot);
  const target = path.resolve(abs);
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return true;
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      return true;
    }
  }
  return false;
}

const MEMORY_CONTRACT = `## Fons-Mnemosyne's contract (system-injected)

This workspace has a persistent, event-sourced memory. A provider-neutral recorder writes the ledger automatically; the ledger is the source of truth and Markdown is derived from it.

### Mandatory session protocol

- The system owns every \`ts_utc\`, event ID, sequence number, and hash. Never generate, guess, or backdate them. Provider-created times are source metadata only (for example \`source_created_at\` / \`source_completed_at\`) and must never be used as \`ts_utc\`.
- Record every user message and every AI output and reasoning block, every tool call/result/error, and every added/modified/deleted file. File events must include actual content, before/after content, or a real diff; a path and time alone are not a file record.
- Commands, todos, checkpoints, compaction, errors, and code snapshots are also recorded. Do not duplicate automatic events with manual ledger writes, and never claim a change is recorded unless the tool result or ledger confirms it.
- At every turn end and session end, regenerate the pages and complete \`session.md\` from the current ledger. They are derived views, not hand-written transcripts.
- If a session is interrupted, its full \`session.md\` and \`recovery/<id>.md\` must exist. Core CLI/HTTP/MCP initialization must stop on recovery failure (fails closed); the optional OpenCode adapter fails open, reports the error, retries later, and never claims recovery succeeded. Read the recovery view only when resuming that interrupted work; never inject recovery or memory views by default.
- When the user asks to end the session, call \`fons_mnemosyne_session_close\` (or \`fons-mnemosyne session close\`); it writes the final Markdown and a code snapshot.
- At a decision, plan change, set of edits, or before compaction, call \`fons_mnemosyne_checkpoint\` with a short factual note. Do not invent facts, timestamps, IDs, file contents, or completed actions.
- Memory is pull-only and relevance-gated. Trigger one small targeted recall when the task continues, resumes, or modifies earlier work: interrupted task, existing file/feature/decision not in current context, explicit recall request, or references like "last time"/"before"/"上次"/"之前"/"接續"/"continue". Call \`fons_mnemosyne_search\` or \`fons_mnemosyne_context\`/\`fons_mnemosyne_memory\` with concrete keywords, file names, symbols, or error text and a small budget (600–1200 tokens); use \`fons_mnemosyne_memories\` for stored preferences, rules, and project facts, and \`fons_mnemosyne_search\` for past events and file history. Call \`fons_mnemosyne_recover { latest: true }\` only for an interrupted session. Skip memory only for brand-new self-contained tasks; when a trigger matches, do not stop at zero recall calls just because recall was not explicitly requested. Never dump all memories or full transcripts; do not call \`fons_mnemosyne_session_markdown\` or request \`full_markdown\` unless the user explicitly asks for the complete transcript.
- Proactive compaction: at decisions, plan changes, large tool outputs, or a topic/work-type switch, call \`fons_mnemosyne_checkpoint\` before the host context fills. Automatic reversible segment compaction runs on work-type switches and when the current segment reaches 8000 tokens or 40 events (checked at user-message boundaries and recorder idle); treat summaries as pointers and verify details through their source event IDs.
- Before changing code that came from an earlier conversation, call \`fons_mnemosyne_change_log\` (filter by path or topic) and \`fons_mnemosyne_change_show\` for the exact diff, before/after content, and hunk lines. Each file change carries session, message, call, and event anchors; \`superseded\` and \`current_state\` reveal stale records or unrecorded drift. Never edit from memory alone.
- Time-range deletion: \`fons_mnemosyne_forget\` is a dry run unless \`apply: true\`; show the impact first. Undo with \`fons_mnemosyne_restore\` and the manifest id. Code restoration uses \`fons_mnemosyne_code_restore\` (as-of or undo).

### Problem-triggered adaptation

- Stay idle: never onboard, infer preferences, scan every message, or call adaptation tools proactively.
- Only on an explicit problem/correction, propose one short candidate from the recorded \`user.message\`; show it and require explicit approval before \`confirm: true\`. Never auto-change code/config; update/delete only on request.
`;

export class RecorderManager {
  readonly config: FonsConfig;
  readonly defaultSource: string;
  private recorders = new Map<string, SessionRecorder>();
  lastRecorderKey?: string;

  constructor(config: FonsConfig, defaultSource = "generic") {
    assertRecordingEnabled(config);
    this.config = config;
    this.defaultSource = defaultSource.trim() || "generic";
    ensureWorkspace(config);
    // A provider may exit without a delete/dispose event. Materialize every
    // open session's full Markdown and recovery view before new work starts.
    // Initialization errors deliberately propagate to the adapter boundary.
    recoverOpenSessions(config, { force: true });
  }

  get(sessionID: string | undefined, hints: SessionHints = {}): SessionRecorder | null {
    if (!sessionID) return null;
    const source = hints.source?.trim() || this.defaultSource;
    const key = `${source}:${sessionID}`;
    let recorder = this.recorders.get(key);
    if (!recorder) {
      recorder = new SessionRecorder(this, source, sessionID, hints);
      this.recorders.set(key, recorder);
    } else {
      recorder.mergeHints(hints);
    }
    this.lastRecorderKey = key;
    return recorder;
  }

  getLast(): SessionRecorder | null {
    return this.lastRecorderKey ? this.recorders.get(this.lastRecorderKey) ?? null : null;
  }

  async flushAll(): Promise<void> {
    for (const recorder of this.recorders.values()) {
      recorder.flush();
    }
  }

  systemContract(sessionID: string | undefined): string {
    const recorder = this.get(sessionID);
    if (!recorder) return "";
    return recorder.systemContract();
  }

  compactionContext(sessionID: string): string {
    const recorder = this.get(sessionID);
    if (!recorder) return "";
    return recorder.compactionContext();
  }

  dispose(): void {
    for (const recorder of this.recorders.values()) {
      recorder.dispose();
    }
  }
}

export class SessionRecorder {
  private readonly manager: RecorderManager;
  readonly config: FonsConfig;
  readonly source: string;
  readonly sourceSessionID: string;
  readonly externalId: string;
  private hints: SessionHints;
  private ledger: ReturnType<typeof getSession> | null = null;
  private pending = new Map<string, PendingMessage>();
  private recordedMessages = new Set<string>();
  private recordedTools = new Set<string>();
  private knownToolCalls = new Set<string>();
  private toolCallInputs = new Map<string, unknown>();
  private privateToolCalls = new Set<string>();
  private fileBefore = new Map<string, FileBefore[]>();
  private fileContent = new Map<string, string | null>();
  private patchText = new Map<string, string>();
  private recordedFiles = new Map<string, number>();
  private lastCheckpointSeq = 0;
  private lastCheckpointAt = 0;
  private lastSnapshotAt = 0;
  private lastUserText = "";
  private lastAssistantText = "";
  private todosHash = "";
  private injected = false;

  constructor(
    manager: RecorderManager,
    source: string,
    sourceSessionID: string,
    hints: SessionHints,
  ) {
    this.manager = manager;
    this.config = manager.config;
    this.source = source;
    this.sourceSessionID = sourceSessionID;
    this.externalId = `${source}:${sourceSessionID}`;
    this.hints = hints;
    this.ensureLedger();
  }

  mergeHints(hints: SessionHints): void {
    const next = { ...this.hints };
    let changed = false;
    for (const key of ["title", "agent", "model", "parentId"] as const) {
      const value = hints[key];
      if (value && value !== next[key]) {
        next[key] = value;
        changed = true;
      }
    }
    this.hints = next;
    if (changed && this.ledger) {
      const patch: Partial<SessionMeta> = {};
      if (next.title && next.title !== this.ledger.meta.title) patch.title = next.title;
      if (next.agent && next.agent !== this.ledger.meta.agent) patch.agent = next.agent;
      if (next.model && next.model !== this.ledger.meta.model) patch.model = next.model;
      if (Object.keys(patch).length) {
        try {
          this.ledger.updateMeta(patch);
        } catch (error) {
          this.logError(error);
        }
      }
    }
  }

  private ensureLedger() {
    if (this.ledger) return this.ledger;
    ensureWorkspace(this.config);
    this.ledger = ensureSessionForExternal(this.config, this.externalId, {
      title: this.hints.title,
      agent: this.hints.agent,
      model: this.hints.model,
      parentId: this.hints.parentId,
    });
    for (const event of this.ledger.events) {
      if (event.type !== "tool.call") continue;
      const payload = event.payload as Record<string, unknown> | undefined;
      if (typeof payload?.call_id !== "string") continue;
      this.knownToolCalls.add(payload.call_id);
      if (payload.input === REDACTED_PRIVATE_FILE) {
        this.privateToolCalls.add(payload.call_id);
      } else {
        this.toolCallInputs.set(payload.call_id, payload.input);
      }
    }
    this.lastCheckpointSeq = this.ledger.meta.last_seq;
    return this.ledger;
  }

  record(input: RecordingInput): FonsEvent | null {
    switch (input.type) {
      case "user_message": {
        const ledger = this.ensureLedger();
        const key = input.messageId ? this.dedupeKey("user", input.messageId) : undefined;
        if (key && this.recordedMessages.has(key)) return null;
        const text = redactSecretText(input.text ?? "");
        if (text) this.lastUserText = text;
        compactSegmentOnTurn(this.config, ledger, text);
        const event = ledger.append(
          "user.message",
          {
            text,
            attachments: input.attachments?.length ? redactSensitive(input.attachments) : undefined,
            message_id: input.messageId,
            agent: input.agent,
            model: input.model,
            source_created_at: sourceTimestamp(input.sourceCreatedAt),
            title: input.title,
          },
          key ? { dedupeKey: key } : {},
        );
        if (key) this.recordedMessages.add(key);
        return event;
      }
      case "assistant_output": {
        const ledger = this.ensureLedger();
        const key = this.messageDedupeKey("assistant", input.messageId, input.partId);
        if (key && this.recordedMessages.has(key)) return null;
        this.lastAssistantText = redactSecretText(input.text);
        const event = ledger.append(
          "assistant.message",
          {
            text: redactSecretText(input.text),
            message_id: input.messageId,
            part_id: input.partId,
            agent: input.agent,
            model: input.model,
            mode: input.mode,
            tokens: input.tokens,
            cost: input.cost,
            finish: input.finish,
            source_created_at: sourceTimestamp(input.sourceCreatedAt),
            source_completed_at: sourceTimestamp(input.sourceCompletedAt),
          },
          key ? { dedupeKey: key } : {},
        );
        if (key) this.recordedMessages.add(key);
        return event;
      }
      case "assistant_reasoning": {
        const ledger = this.ensureLedger();
        const key = this.messageDedupeKey("reasoning", input.messageId, input.partId);
        if (key && this.recordedMessages.has(key)) return null;
        const event = ledger.append(
          "assistant.reasoning",
          {
            text: redactSecretText(input.text),
            message_id: input.messageId,
            part_id: input.partId,
            source_created_at: sourceTimestamp(input.sourceCreatedAt),
          },
          key ? { dedupeKey: key } : {},
        );
        if (key) this.recordedMessages.add(key);
        return event;
      }
      case "tool_call":
        return this.recordToolCall(
          input.tool,
          input.callId,
          input.input,
          input.messageId,
          input.sourceCreatedAt,
        );
      case "tool_result":
        return this.recordToolResult(
          input.tool,
          input.callId,
          {
            output: input.output,
            title: input.title,
            metadata: input.metadata,
            sourceCreatedAt: input.sourceCreatedAt,
            sourceCompletedAt: input.sourceCompletedAt,
          },
          input.messageId,
          input.input,
        );
      case "tool_error":
        return this.recordToolError(
          input.tool,
          input.callId,
          input.error,
          input.metadata,
          input.messageId,
          input.sourceCreatedAt,
          input.sourceCompletedAt,
          input.input,
        );
      case "file_add":
      case "file_modify":
      case "file_delete":
        return this.recordFile(input);
      case "checkpoint":
        return this.checkpoint(input.note, input.summary);
      case "command":
        return this.recordCommand(input.name, input.arguments, input.messageId ?? "", {
          output: input.output,
          exitCode: input.exitCode,
          cwd: input.cwd,
          callId: input.callId,
          sourceCreatedAt: input.sourceCreatedAt,
        });
      case "todo":
        return this.onTodoUpdated(input.todos);
      case "compaction":
        return this.ensureLedger().append("compaction", {
          reason: redactSecretText(input.reason),
          context: input.context === undefined ? undefined : redactSecretText(input.context),
        });
      case "session_error":
        return this.onError(input.error);
      default: {
        const exhaustive: never = input;
        throw new Error(`Unsupported recording input: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  private dedupeKey(kind: string, identity: string): string {
    return `${this.source}:${kind}:${identity}`;
  }

  private messageDedupeKey(
    kind: "assistant" | "reasoning",
    messageID: string | undefined,
    partID: string | undefined,
  ): string | undefined {
    if (!messageID) return undefined;
    return this.dedupeKey(kind, partID ? `${messageID}:${partID}` : messageID);
  }

  private hasPrivateToolInput(tool: string | undefined, input: unknown): boolean {
    if (!tool) return false;
    const args = input && typeof input === "object" && !Array.isArray(input)
      ? input as Record<string, unknown>
      : {};
    return (
      PRIVATE_PATH_TOOLS.has(tool.toLowerCase()) ||
      PRIVATE_PATH_ARG_KEYS.some((key) => key in args)
    ) && extractPaths(args, this.config.workspaceRoot, true).some((file) => (
      isPrivateWorkspacePath(file, this.config.workspaceRoot) ||
      hasSymlinkComponent(file, this.config.workspaceRoot)
    ));
  }

  private isPrivateToolPayload(tool: string | undefined, callID: string, input: unknown): boolean {
    const restoredInput = this.toolCallInputs.get(callID);
    const effectiveInput = input === undefined ? restoredInput : input;
    if (this.privateToolCalls.has(callID) || this.hasPrivateToolInput(tool, effectiveInput)) return true;
    if (this.knownToolCalls.has(callID) || !tool || !PRIVATE_PATH_TOOLS.has(tool.toLowerCase())) return false;
    const args = effectiveInput && typeof effectiveInput === "object" && !Array.isArray(effectiveInput)
      ? effectiveInput as Record<string, unknown>
      : {};
    return extractPaths(args, this.config.workspaceRoot, true).length === 0;
  }

  private recordToolCall(
    tool: string,
    callID: string,
    input: unknown,
    messageID?: string,
    sourceCreatedAt?: SourceTimestamp,
  ): FonsEvent | null {
    const key = this.dedupeKey("toolcall", callID);
    if (this.recordedTools.has(key)) return null;
    const privateCall = this.hasPrivateToolInput(tool, input);
    if (privateCall) this.privateToolCalls.add(callID);
    const event = this.ensureLedger().append(
      "tool.call",
      {
        tool,
        call_id: callID,
        input: privateCall ? REDACTED_PRIVATE_FILE : redactSensitive(input),
        message_id: messageID,
        source_created_at: sourceTimestamp(sourceCreatedAt),
      },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    this.knownToolCalls.add(callID);
    if (!privateCall) this.toolCallInputs.set(callID, input);
    return event;
  }

  private recordToolResult(
    tool: string | undefined,
    callID: string,
    result: ToolResult,
    messageID?: string,
    input?: unknown,
  ): FonsEvent | null {
    const key = this.dedupeKey("toolresult", callID);
    if (this.recordedTools.has(key)) return null;
    const privateCall = this.isPrivateToolPayload(tool, callID, input);
    const event = this.ensureLedger().append(
      "tool.result",
      {
        tool,
        call_id: callID,
        message_id: messageID,
        output: privateCall
          ? REDACTED_PRIVATE_FILE
          : result.output === undefined ? "" : redactSensitive(result.output),
        title: privateCall ? REDACTED_PRIVATE_FILE : redactSensitive(result.title),
        metadata: privateCall ? REDACTED_PRIVATE_FILE : redactSensitive(result.metadata),
        source_created_at: sourceTimestamp(result.sourceCreatedAt),
        source_completed_at: sourceTimestamp(result.sourceCompletedAt),
      },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    return event;
  }

  private recordToolError(
    tool: string | undefined,
    callID: string,
    error: unknown,
    metadata: unknown,
    messageID?: string,
    sourceCreatedAt?: SourceTimestamp,
    sourceCompletedAt?: SourceTimestamp,
    input?: unknown,
  ): FonsEvent | null {
    const key = this.dedupeKey("toolerror", callID);
    if (this.recordedTools.has(key)) return null;
    const privateCall = this.isPrivateToolPayload(tool, callID, input);
    const event = this.ensureLedger().append(
      "tool.error",
      {
        tool,
        call_id: callID,
        message_id: messageID,
        error: privateCall ? REDACTED_PRIVATE_FILE : redactSensitive(error),
        metadata: privateCall ? REDACTED_PRIVATE_FILE : redactSensitive(metadata),
        source_created_at: sourceTimestamp(sourceCreatedAt),
        source_completed_at: sourceTimestamp(sourceCompletedAt),
      },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    return event;
  }

  private recordFile(input: FileAddInput | FileModifyInput | FileDeleteInput): FonsEvent | null {
    const rel = this.relativeFilePath(input.path);
    const abs = path.resolve(this.config.workspaceRoot, rel);
    if (this.isIgnoredPath(abs)) return null;
    let before: string | undefined;
    let after: string | undefined;
    let suppliedDiff: string | undefined;
    if (input.type === "file_add") {
      before = "";
      after = redactSecretText(input.content);
    } else if (input.type === "file_delete") {
      before = redactSecretText(input.before);
      after = "";
    } else {
      before = input.before === undefined ? undefined : redactSecretText(input.before);
      after = input.after === undefined
        ? input.content === undefined ? undefined : redactSecretText(input.content)
        : redactSecretText(input.after);
      suppliedDiff = input.diff === undefined ? undefined : redactSecretText(input.diff);
      if (
        suppliedDiff === undefined &&
        input.after === undefined &&
        input.content === undefined
      ) {
        throw new Error("file_modify requires after content, before/after content, or an actual diff");
      }
    }

    const computed =
      before !== undefined && after !== undefined
        ? unifiedDiff(before, after, rel)
        : undefined;
    const diff = suppliedDiff ?? computed?.diff ?? "";
    if (input.type === "file_modify" && !diff && before === undefined && after === undefined) {
      throw new Error("file_modify requires actual content or a non-empty diff");
    }
    const stats = suppliedDiff !== undefined
      ? { ...diffStats(suppliedDiff), truncated: false }
      : computed ?? { additions: 0, deletions: 0, truncated: false };
    const identity = input.callId
      ? `${input.callId}:${input.type}:${rel}`
      : sha256(JSON.stringify({
          type: input.type,
          path: rel,
          before,
          after,
          diff,
        }));
    const key = this.dedupeKey("file", identity);
    if (this.recordedTools.has(key)) return null;
    const event = this.ensureLedger().append(
      "file.edit",
      {
        path: rel,
        change: input.type === "file_add" ? "added" : input.type === "file_delete" ? "deleted" : "modified",
        before_hash: input.type !== "file_add" && before !== undefined ? sha256(before) : undefined,
        after_hash: input.type !== "file_delete" && after !== undefined ? sha256(after) : undefined,
        before_content: input.type !== "file_add" ? before : undefined,
        after_content: input.type !== "file_delete" ? after : undefined,
        diff,
        additions: stats.additions,
        deletions: stats.deletions,
        truncated: stats.truncated,
        tool: input.tool,
        call_id: input.callId,
        message_id: input.messageId,
        source_created_at: sourceTimestamp(input.sourceCreatedAt),
      },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    this.fileContent.set(rel, input.type === "file_delete" ? null : after ?? null);
    this.recordedFiles.set(rel, Date.now());
    return event;
  }

  private relativeFilePath(file: string): string {
    const abs = path.isAbsolute(file) ? path.normalize(file) : path.resolve(this.config.workspaceRoot, file);
    if (!insideWorkspace(abs, this.config.workspaceRoot)) {
      throw new Error(`Refusing to record a file outside the workspace: ${file}`);
    }
    if (hasSymlinkComponent(abs, this.config.workspaceRoot)) {
      throw new Error(`Refusing to record a linked workspace path: ${file}`);
    }
    const rel = path.relative(this.config.workspaceRoot, abs).replace(/\\/g, "/");
    if (!rel) throw new Error(`Refusing to record the workspace root as a file: ${file}`);
    return rel;
  }

  recordUser(message: UserMessage, parts: MessagePart[]): void {
    const ledger = this.ensureLedger();
    const key = this.dedupeKey("user", message.id);
    if (this.recordedMessages.has(key)) return;

    const texts: string[] = [];
    const attachments: UserAttachment[] = [];
    for (const part of parts) {
      if (part.type === "text" && !part.synthetic && !part.ignored) {
        if (part.text.trim()) texts.push(part.text);
      } else if (part.type === "file") {
        attachments.push({
          filename: part.filename,
          mime: part.mime,
          url: part.url,
          source: part.source,
        });
      }
    }
    const text = redactSecretText(texts.join("\n\n").trim());
    if (!text && !attachments.length) return;
    if (text) this.lastUserText = text;
    compactSegmentOnTurn(this.config, ledger, text);

    ledger.append(
      "user.message",
      {
        text,
        attachments: attachments.length ? redactSensitive(attachments) : undefined,
        message_id: message.id,
        agent: message.agent,
        model: message.model,
        source_created_at: sourceTimestamp(message.time.created),
        title: message.summary?.title,
      },
      { dedupeKey: key },
    );
    this.recordedMessages.add(key);
  }

  onPart(part: MessagePart): void {
    if (part.type === "text") {
      if (part.synthetic || part.ignored) return;
      const pending = this.pendingFor(part.messageID);
      const key = part.id ?? "text";
      pending.parts.set(key, { kind: "text", text: part.text });
      pending.updatedAt = Date.now();
      return;
    }
    if (part.type === "reasoning") {
      const pending = this.pendingFor(part.messageID);
      const key = part.id ?? "reasoning";
      pending.parts.set(key, { kind: "reasoning", text: part.text });
      pending.updatedAt = Date.now();
      return;
    }
    if (part.type === "tool") {
      this.recordToolPart(part);
      return;
    }
    if (part.type === "patch") {
      const key = this.dedupeKey("patch", part.id);
      if (this.recordedMessages.has(key)) return;
      const ledger = this.ensureLedger();
      const privatePatch = part.files.some((file) => {
        const abs = path.isAbsolute(file)
          ? path.normalize(file)
          : path.resolve(this.config.workspaceRoot, file);
        return isPrivateWorkspacePath(abs, this.config.workspaceRoot) ||
          hasSymlinkComponent(abs, this.config.workspaceRoot);
      });
      const files = privatePatch ? [] : part.files.map((file) => redactSecretText(file));
      ledger.append(
        "note",
        {
          kind: "patch",
          hash: redactSecretText(part.hash),
          files: privatePatch ? [REDACTED_PRIVATE_FILE] : files,
          message_id: part.messageID,
          text: privatePatch
            ? `Patch touched ${part.files.length} file(s); private paths redacted`
            : redactSecretText(`Patch touched ${part.files.length} file(s): ${files.join(", ")}`),
        },
        { dedupeKey: key },
      );
      this.recordedMessages.add(key);
      if (!privatePatch) {
        for (const file of part.files) {
          this.recordedFiles.set(file, Date.now());
        }
      }
      return;
    }
  }

  onMessageUpdated(message: AssistantMessage | UserMessage): void {
    if (message.role !== "assistant") return;
    const pending = this.pendingFor(message.id);
    pending.info = message;
    if (message.error) {
      this.recordAssistantError(message);
    }
    if (message.time.completed) {
      this.flushAssistant(message.id);
    }
  }

  flushAssistant(messageID: string): void {
    const pending = this.pending.get(messageID);
    if (!pending) return;
    const info = pending.info;
    const contentParts = [...pending.parts.entries()];
    const textParts = contentParts.filter(([, part]) => part.kind === "text");
    const reasoningParts = contentParts.filter(([, part]) => part.kind === "reasoning");
    if (!textParts.length && !reasoningParts.length) {
      this.pending.delete(messageID);
      return;
    }
    const ledger = this.ensureLedger();
    const model = info?.model ??
      (info?.providerID && info.modelID ? `${info.providerID}/${info.modelID}` : undefined);

    for (const [partKey, part] of textParts) {
      const text = redactSecretText(part.text.trim());
      if (!text) continue;
      const key = this.messageDedupeKey(
        "assistant",
        messageID,
        partKey === "text" ? undefined : partKey,
      );
      if (key && this.recordedMessages.has(key)) continue;
      ledger.append(
        "assistant.message",
        {
          text,
          message_id: messageID,
          part_id: partKey === "text" ? undefined : partKey,
          model,
          mode: info?.mode,
          tokens: info?.tokens,
          cost: info?.cost,
          finish: info?.finish,
          source_created_at: sourceTimestamp(info?.time.created),
          source_completed_at: sourceTimestamp(info?.time.completed),
        },
        key ? { dedupeKey: key } : {},
      );
      if (key) this.recordedMessages.add(key);
    }
    const assistantText = redactSecretText(textParts
      .map(([, part]) => part.text.trim())
      .filter(Boolean)
      .join("\n\n"));
    if (assistantText) this.lastAssistantText = assistantText;

    for (const [partKey, part] of reasoningParts) {
      const text = redactSecretText(part.text.trim());
      if (!text) continue;
      const key = this.messageDedupeKey(
        "reasoning",
        messageID,
        partKey === "reasoning" ? undefined : partKey,
      );
      if (key && this.recordedMessages.has(key)) continue;
      ledger.append(
        "assistant.reasoning",
        {
          text,
          message_id: messageID,
          part_id: partKey === "reasoning" ? undefined : partKey,
          source_created_at: sourceTimestamp(info?.time.created),
        },
        key ? { dedupeKey: key } : {},
      );
      if (key) this.recordedMessages.add(key);
    }
    this.pending.delete(messageID);
  }

  flushPending(): void {
    for (const [messageID, pending] of this.pending) {
      if ([...pending.parts.values()].some((part) => part.text.trim())) {
        this.flushAssistant(messageID);
      }
    }
  }

  private recordAssistantError(message: AssistantMessage): void {
    const key = this.dedupeKey("assistant-error", message.id);
    if (this.recordedMessages.has(key)) return;
    this.ensureLedger().append(
      "error",
      {
        kind: "assistant",
        message_id: message.id,
        error: redactSensitive(message.error),
        text: redactSecretText(message.error?.name ?? message.error?.message ?? "assistant error"),
      },
      { dedupeKey: key },
    );
    this.recordedMessages.add(key);
  }

  private recordToolPart(part: Extract<MessagePart, { type: "tool" }>): void {
    const state = part.state;
    this.recordToolCall(
      part.tool,
      part.callID,
      state.input,
      part.messageID,
      state.time?.start,
    );
    if (state.status === "completed") {
      this.recordToolResult(
        part.tool,
        part.callID,
        {
          output: state.output,
          title: state.title,
          metadata: state.metadata,
          sourceCreatedAt: state.time?.start,
          sourceCompletedAt: state.time?.end,
        },
        part.messageID,
        state.input,
      );
      return;
    }
    if (state.status === "error") {
      this.recordToolError(
        part.tool,
        part.callID,
        state.error,
        state.metadata,
        part.messageID,
        state.time?.start,
        state.time?.end,
        state.input,
      );
    }
  }

  beforeTool(tool: string, callID: string, args: Record<string, unknown>): void {
    // Record the call before execution. If the session is interrupted while
    // the tool is running, the ledger still contains the intent and input.
    this.recordToolCall(tool, callID, args);

    if (!FILE_TOOLS.has(tool.toLowerCase()) || this.privateToolCalls.has(callID)) return;
    const paths = extractPaths(args, this.config.workspaceRoot);
    const before: FileBefore[] = [];
    for (const file of paths) {
      before.push({ path: file, content: readFileSafe(file, this.config.workspaceRoot) });
    }
    if (before.length) this.fileBefore.set(callID, before);
    const patch = typeof args.patchText === "string" ? args.patchText : undefined;
    if (patch) this.patchText.set(callID, patch);
  }

  afterTool(
    tool: string,
    callID: string,
    args: Record<string, unknown>,
    output: ToolResult = {},
  ): void {
    // Record the result immediately, without waiting for the message part to
    // stream back. This closes the crash window between tool execution and
    // the next message.updated event.
    this.recordToolResult(tool, callID, output, undefined, args);

    if (!FILE_TOOLS.has(tool.toLowerCase()) || this.privateToolCalls.has(callID)) return;
    const before = this.fileBefore.get(callID) ?? [];
    this.fileBefore.delete(callID);
    const patch = this.patchText.get(callID);
    this.patchText.delete(callID);

    for (const entry of before) {
      const after = readFileSafe(entry.path, this.config.workspaceRoot);
      if (after === null && entry.content === null) continue;
      const beforeText = entry.content ?? "";
      const afterText = after ?? "";
      if (entry.content !== null && after !== null && beforeText === afterText) continue;
      const rel = path.relative(this.config.workspaceRoot, entry.path).replace(/\\/g, "/");
      if (entry.content === null) {
        this.recordFile({
          type: "file_add",
          path: rel,
          content: after ?? "",
          tool,
          callId: callID,
        });
      } else if (after === null) {
        this.recordFile({
          type: "file_delete",
          path: rel,
          before: entry.content,
          tool,
          callId: callID,
        });
      } else {
        this.recordFile({
          type: "file_modify",
          path: rel,
          before: entry.content,
          after,
          tool,
          callId: callID,
        });
      }
    }

    if (patch && patch.trim()) {
      const patchPaths = extractPatchPaths(patch, this.config.workspaceRoot);
      for (const file of patchPaths) {
        const rel = path.relative(this.config.workspaceRoot, file).replace(/\\/g, "/");
        this.recordFile({
          type: "file_modify",
          path: rel,
          diff: patch,
          tool,
          callId: callID,
        });
        this.fileContent.set(rel.replace(/\\/g, "/"), readFileSafe(file, this.config.workspaceRoot));
        this.recordedFiles.set(rel.replace(/\\/g, "/"), Date.now());
      }
    }
  }

  onFileEdited(file: string): void {
    const abs = path.isAbsolute(file) ? file : path.resolve(this.config.workspaceRoot, file);
    if (!insideWorkspace(abs, this.config.workspaceRoot)) return;
    if (this.isIgnoredPath(abs) || hasSymlinkComponent(abs, this.config.workspaceRoot)) return;
    const rel = path.relative(this.config.workspaceRoot, abs).replace(/\\/g, "/");
    const content = readFileSafe(abs, this.config.workspaceRoot);
    const safeContent = content === null ? null : redactSecretText(content);
    const hasPrevious = this.fileContent.has(rel);
    const previous = this.fileContent.get(rel);
    if (hasPrevious && previous === safeContent) return;
    const before = typeof previous === "string" ? previous : undefined;
    const after = safeContent ?? undefined;
    const diff = before !== undefined && safeContent !== null
      ? unifiedDiff(before, safeContent, rel).diff
      : undefined;
    const change = safeContent === null
      ? "deleted"
      : previous === undefined || previous === null
        ? "added"
        : "modified";

    // Keep the actual body (or the actual deletion diff) in the event. Large
    // text is safely moved to a blob by the ledger instead of being omitted.
    // A deletion observed before content was ever captured is still an
    // authoritative observation: record it without inventing missing bytes.
    this.ensureLedger().append(
      "file.changed",
      {
        path: rel,
        source: "file.watcher",
        change,
        before_hash: before !== undefined ? sha256(before) : undefined,
        after_hash: safeContent === null ? undefined : sha256(safeContent),
        before_content: before,
        content: after,
        content_omitted:
          safeContent === null && before === undefined
            ? "deleted before the watcher captured its content"
            : undefined,
        diff,
        bytes: safeContent === null ? undefined : Buffer.byteLength(safeContent, "utf8"),
      },
    );
    this.fileContent.set(rel, safeContent);
    this.recordedFiles.set(rel, Date.now());
  }

  private isIgnoredPath(abs: string): boolean {
    const rel = path.relative(this.config.workspaceRoot, abs).replace(/\\/g, "/");
    if (!rel || rel === ".." || rel.startsWith("../")) return true;
    if (rel === ".fons-mnemosyne" || rel.startsWith(".fons-mnemosyne/")) return true;
    if (rel === ".git" || rel.startsWith(".git/")) return true;
    if (rel === "node_modules" || rel.startsWith("node_modules/")) return true;
    if (rel === "dist" || rel.startsWith("dist/")) return true;
    if (rel.endsWith(".log") || rel.endsWith(".tmp") || rel.includes(".bak-")) return true;
    if (isPrivateWorkspacePath(abs, this.config.workspaceRoot)) return true;
    return false;
  }

  recordCommand(
    name: string,
    args: string,
    messageID: string,
    options: {
      output?: unknown;
      exitCode?: number;
      cwd?: string;
      callId?: string;
      sourceCreatedAt?: SourceTimestamp;
    } = {},
  ): FonsEvent | null {
    const safeName = redactSecretText(name);
    const safeArgs = redactSecretText(args);
    const identity = options.callId ?? sha256(`${messageID}:${safeName}:${safeArgs}`);
    const key = this.dedupeKey("command", identity);
    if (this.recordedTools.has(key)) return null;
    const event = this.ensureLedger().append(
      "note",
      {
        kind: "command",
        name: safeName,
        arguments: safeArgs,
        output: options.output === undefined ? undefined : redactSensitive(options.output),
        exit_code: options.exitCode,
        cwd: options.cwd === undefined ? undefined : redactSecretText(options.cwd),
        call_id: options.callId,
        message_id: messageID,
        source_created_at: sourceTimestamp(options.sourceCreatedAt),
        text: redactSecretText(`Command /${safeName} ${safeArgs}`.trim()),
      },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    return event;
  }

  onTodoUpdated(todos: TodoItem[]): FonsEvent | null {
    if (!Array.isArray(todos) || !todos.length) return null;
    const safeTodos = redactSensitive(todos) as TodoItem[];
    const hash = sha256(JSON.stringify(safeTodos)).slice(0, 16);
    if (hash === this.todosHash) return null;
    this.todosHash = hash;
    const key = this.dedupeKey("todos", hash);
    if (this.recordedTools.has(key)) return null;
    const event = this.ensureLedger().append(
      "note",
      { kind: "todos", todos: safeTodos, text: `Todo list updated (${safeTodos.length} items)` },
      { dedupeKey: key },
    );
    this.recordedTools.add(key);
    return event;
  }

  idle(): void {
    this.flushPending();
    const ledger = this.ensureLedger();
    try {
      compactSegmentOnTurn(this.config, ledger);
    } catch (error) {
      this.logError(error);
    }
    const now = Date.now();
    const newEvents = ledger.meta.last_seq > this.lastCheckpointSeq;
    if (newEvents && now - this.lastCheckpointAt >= 30_000) {
      this.checkpoint("auto checkpoint after assistant turn");
      return;
    }
    // Even when the checkpoint throttle suppresses a new checkpoint, the
    // complete session Markdown must reflect the latest flushed message.
    // This is the normal provider-neutral "end of turn" path.
    this.refreshViews();
  }

  private refreshViews(options: { forcePages?: boolean } = {}): void {
    try {
      this.ledger?.reload();
    } catch (error) {
      this.logError(error);
    }
    const ledger = this.ensureLedger();
    try {
      ensurePagesForSession(this.config, ledger.meta, { force: options.forcePages });
    } catch (error) {
      this.logError(error);
    }
    try {
      regenerateSessionMarkdown(this.config, ledger.meta.id);
    } catch (error) {
      this.logError(error);
    }
  }

  flush(): void {
    this.flushPending();
    const ledger = this.ensureLedger();
    ledger.reload();
    ensurePagesForSession(this.config, ledger.meta, { force: true });
    regenerateSessionMarkdown(this.config, ledger.meta.id);
  }

  checkpoint(note?: string, summary?: string): FonsEvent | null {
    const ledger = this.ensureLedger();
    const now = Date.now();
    const text = redactSecretText(
      note ??
      `Auto checkpoint · ${truncate(
        this.lastUserText.replace(/\s+/g, " ").trim() || "assistant turn complete",
        180,
      )}`,
    );
    const derivedSummary = redactSecretText(
      summary ??
      (this.lastAssistantText
        ? truncate(this.lastAssistantText.replace(/\s+/g, " ").trim(), 800)
        : ""),
    ) || undefined;
    const event = ledger.checkpoint(text, derivedSummary);
    this.lastCheckpointSeq = ledger.meta.last_seq;
    this.lastCheckpointAt = now;
    try {
      ensurePagesForSession(this.config, ledger.meta, { force: true });
    } catch (error) {
      this.logError(error);
    }
    if (now - this.lastSnapshotAt >= this.config.minSnapshotIntervalMs) {
      const result = snapshot(this.config, {
        sessionId: ledger.meta.id,
        message: "auto checkpoint",
      });
      if (!result.skipped) {
        this.lastSnapshotAt = now;
        try {
          ledger.reload();
        } catch (error) {
          this.logError(error);
        }
      }
    }
    // Render after pages and the code snapshot event so session.md contains
    // the latest insights and the exact commit that was just created.
    try {
      regenerateSessionMarkdown(this.config, ledger.meta.id);
    } catch (error) {
      this.logError(error);
    }
    return event;
  }

  onCompactionStart(): string {
    const ledger = this.ensureLedger();
    let context = "";
    try {
      context = this.compactionContext();
      ledger.append("compaction", {
        reason: "before context compaction",
        context: truncate(context, 12_000),
        session_id: ledger.meta.id,
      });
    } catch (error) {
      this.logError(error);
    }
    return context;
  }

  onCompacted(): void {
    this.flushPending();
    try {
      this.ensureLedger().append("compaction", {
        reason: "context compaction completed",
      });
      this.refreshViews({ forcePages: true });
    } catch (error) {
      this.logError(error);
    }
  }

  onError(error: unknown): FonsEvent | null {
    try {
      return this.ensureLedger().append("error", {
        kind: "session",
        message: redactSecretText(error instanceof Error ? error.message : String(error)),
        stack: error instanceof Error && error.stack ? redactSecretText(error.stack) : undefined,
      });
    } catch (inner) {
      this.logError(inner);
      return null;
    }
  }

  close(
    options: {
      summary?: string;
      reason?: string;
      status?: "closed" | "interrupted";
    } = {},
  ): ReturnType<typeof closeSession> {
    this.flushPending();
    const ledger = this.ensureLedger();
    const summary = redactSecretText(
      options.summary ??
      (this.lastAssistantText
        ? truncate(this.lastAssistantText.replace(/\s+/g, " ").trim(), 1200)
        : ""),
    ) || undefined;
    // Snapshot while the session is still open so the final code state is
    // linked to the ledger as a code.snapshot event before session.end.
    try {
      const snap = snapshot(this.config, {
        sessionId: ledger.meta.id,
        message: `${this.source} session close`,
        force: true,
      });
      if (!snap.skipped) this.lastSnapshotAt = Date.now();
    } catch (error) {
      this.logError(error);
    }
    return closeSession(this.config, ledger.meta.id, {
      summary,
      reason: options.reason ?? `${this.source} session closed`,
      status: options.status ?? "closed",
    });
  }

  deleted(
    session?: ProviderSession,
    reason?: string,
  ): ReturnType<typeof closeSession> {
    if (session?.title) this.ensureLedger().updateMeta({ title: session.title });
    return this.close({
      reason: reason ?? `${this.source} session deleted`,
      status: "closed",
    });
  }

  dispose(): void {
    this.flushPending();
    try {
      const ledger = this.ensureLedger();
      if (ledger.meta.status === "open") {
        if (ledger.meta.last_seq > this.lastCheckpointSeq) {
          this.checkpoint("recorder disposed; session may resume", undefined);
        }
        try {
          const snap = snapshot(this.config, {
            sessionId: ledger.meta.id,
            message: "recorder dispose",
            force: true,
          });
          if (!snap.skipped) this.lastSnapshotAt = Date.now();
        } catch (error) {
          this.logError(error);
        }
        try {
          ledger.reload();
        } catch (error) {
          this.logError(error);
        }
        try {
          ensurePagesForSession(this.config, ledger.meta, { force: true });
        } catch (error) {
          this.logError(error);
        }
        try {
          regenerateSessionMarkdown(this.config, ledger.meta.id);
        } catch (error) {
          this.logError(error);
        }
        recoverOpenSessions(this.config, {
          sessionId: ledger.meta.id,
          force: true,
        });
      } else {
        regenerateSessionMarkdown(this.config, ledger.meta.id);
      }
    } catch (error) {
      this.logError(error);
    }
  }

  systemContract(): string {
    if (this.injected) return "";
    this.injected = true;
    try {
      return defangToolMarkup(
        [
          MEMORY_CONTRACT.trim(),
          `_Ledger: \`${this.config.dataRoot}\` · session: \`${this.externalId}\` · ${formatLocal(
            nowIso(),
          )}_`,
        ].join("\n\n"),
      );
    } catch (error) {
      this.logError(error);
      return MEMORY_CONTRACT.trim();
    }
  }

  compactionContext(): string {
    const ledger = this.ensureLedger();
    try {
      const query = this.lastUserText.replace(/\s+/g, " ").trim().slice(0, 400);
      if (!query) {
        return defangToolMarkup(
          [
            "## Fons-Mnemosyne's context preserved across compaction",
            "",
            "No task-relevant memory injected. Use `fons_mnemosyne_search` with a specific query if earlier context is needed.",
          ].join("\n"),
        );
      }
      const bundle = buildHybridMemory(this.config, query, {
        budget: 800,
        sessionId: ledger.meta.id,
        ensurePages: false,
      });
      return defangToolMarkup(
        [
          "## Fons-Mnemosyne's context preserved across compaction",
          "",
          bundle.markdown,
          "",
          "Use `fons_mnemosyne_search` for older details; do not invent facts that are not in the ledger.",
        ].join("\n"),
      );
    } catch (error) {
      this.logError(error);
      return "## Fons-Mnemosyne's\n\nMemory context could not be generated; search the ledger before relying on prior details.";
    }
  }

  private pendingFor(messageID: string): PendingMessage {
    let pending = this.pending.get(messageID);
    if (!pending) {
      pending = { parts: new Map(), updatedAt: Date.now() };
      this.pending.set(messageID, pending);
    }
    return pending;
  }

  private logError(error: unknown): void {
    logRecorderError(this.config, error);
  }
}

export function createRecorderManager(
  config: FonsConfig,
  defaultSource = "generic",
): RecorderManager {
  return new RecorderManager(config, defaultSource);
}

export function recorderConfig(workspaceRoot: string): FonsConfig {
  return getConfig({ workspaceRoot });
}

export function logRecorderError(config: FonsConfig, error: unknown): void {
  try {
    const dir = path.join(config.paths.logs);
    ensureDir(dir);
    const file = path.join(dir, "recorder.log");
    const message = redactSecretText(error instanceof Error ? `${error.stack ?? error.message}` : String(error));
    fs.appendFileSync(file, `[${nowIso()}] ${message}\n`, "utf8");
  } catch {
    // Last resort: stderr, never stdout (MCP uses it).
    logToStderr("fons-mnemosyne recorder error", redactSensitive(error));
  }
}

function sourceTimestamp(value: SourceTimestamp | undefined): string | undefined {
  if (value === undefined) return undefined;
  const ms = value instanceof Date
    ? value.getTime()
    : typeof value === "number"
      ? value
      : Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`Invalid source-created timestamp: ${String(value)}`);
  return new Date(ms).toISOString();
}

function extractPaths(
  args: Record<string, unknown>,
  workspaceRoot: string,
  includePrivate = false,
): string[] {
  const candidates: string[] = [];
  for (const key of ["filePath", "file_path", "path", "file", "filename"]) {
    const value = args[key];
    if (typeof value === "string") candidates.push(value);
  }
  for (const key of ["files", "paths", "filePaths"]) {
    const value = args[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") candidates.push(item);
        else if (item && typeof item === "object") {
          const p = (item as Record<string, unknown>).path;
          if (typeof p === "string") candidates.push(p);
        }
      }
    }
  }
  for (const key of ["patchText", "patch", "diff"]) {
    const value = args[key];
    if (typeof value === "string") candidates.push(...extractPatchPaths(value, workspaceRoot, includePrivate));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const abs = path.isAbsolute(candidate)
      ? path.normalize(candidate)
      : path.resolve(workspaceRoot, candidate);
    if (!insideWorkspace(abs, workspaceRoot) && !includePrivate) continue;
    if (!includePrivate && (
      isPrivateWorkspacePath(abs, workspaceRoot) || hasSymlinkComponent(abs, workspaceRoot)
    )) continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

function extractPatchPaths(
  patch: string,
  workspaceRoot: string,
  includePrivate = false,
): string[] {
  const paths: string[] = [];
  const patterns = [
    /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm,
    /^\+\+\+ b\/(.+)$/gm,
    /^diff --git a\/(.+?) b\/(.+)$/gm,
    /^--- a\/(.+)$/gm,
  ];
  for (const pattern of patterns) {
    for (const match of patch.matchAll(pattern)) {
      const value = match[1]?.trim();
      if (value) paths.push(value);
      const second = match[2]?.trim();
      if (second) paths.push(second);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of paths) {
    const abs = path.isAbsolute(candidate)
      ? path.normalize(candidate)
      : path.resolve(workspaceRoot, candidate);
    if (!insideWorkspace(abs, workspaceRoot) && !includePrivate) continue;
    if (!includePrivate && (
      isPrivateWorkspacePath(abs, workspaceRoot) || hasSymlinkComponent(abs, workspaceRoot)
    )) continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

function insideWorkspace(abs: string, workspaceRoot: string): boolean {
  const root = path.resolve(workspaceRoot);
  const target = path.resolve(abs);
  return target === root || target.startsWith(root + path.sep);
}

export function readBlobText(config: FonsConfig, value: unknown): string {
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
