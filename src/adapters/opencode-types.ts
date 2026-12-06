export interface PluginInput {
  worktree?: string;
  directory?: string;
}

export interface Plugin {
  (input: PluginInput, options?: Record<string, unknown>): Hooks | Promise<Hooks>;
}

export interface SessionInfo {
  id: string;
  title?: string;
  parentID?: string;
}

export type Session = SessionInfo;

export interface MessageTime {
  created: number;
  completed?: number;
}

export interface MessageBase {
  id: string;
  sessionID: string;
  agent?: string;
  model?: string;
  time: MessageTime;
  summary?: { title?: string };
  error?: { name?: string; message?: string; [key: string]: unknown };
}

export interface UserMessage extends MessageBase {
  role: "user";
}

export interface AssistantMessage extends MessageBase {
  role: "assistant";
  providerID: string;
  modelID: string;
  mode?: string;
  tokens?: unknown;
  cost?: unknown;
  finish?: string;
}

interface ToolStateBase {
  input?: unknown;
  metadata?: unknown;
  time: { start: number; end?: number };
}

export type ToolState =
  | (ToolStateBase & { status: "pending" | "running" })
  | (ToolStateBase & { status: "completed"; output?: string; title?: string; time: { start: number; end: number } })
  | (ToolStateBase & { status: "error"; error?: string; time: { start: number; end: number } });

interface PartBase {
  messageID: string;
  sessionID?: string;
}

export type Part =
  | (PartBase & { type: "text"; text: string; synthetic?: boolean; ignored?: boolean })
  | (PartBase & { type: "reasoning"; text: string })
  | (PartBase & { type: "tool"; tool: string; callID: string; state: ToolState })
  | (PartBase & { type: "patch"; id: string; hash: string; files: string[] })
  | (PartBase & {
      type: "file";
      filename?: string;
      mime?: string;
      url?: string;
      source?: unknown;
    });

export type OpenCodeEvent =
  | { type: "session.created" | "session.updated"; properties: { info: SessionInfo } }
  | { type: "session.deleted"; properties: { info: SessionInfo } }
  | { type: "session.idle" | "session.compacted"; properties: { sessionID: string } }
  | { type: "session.error"; properties: { sessionID?: string; error?: unknown } }
  | { type: "message.updated"; properties: { info: AssistantMessage | UserMessage } }
  | { type: "message.part.updated"; properties: { part: Part } }
  | { type: "file.edited"; properties: { file: string; sessionID?: string } }
  | { type: "todo.updated"; properties: { sessionID: string; todos: unknown[] } }
  | {
      type: "command.executed";
      properties: { sessionID: string; name: string; arguments: string; messageID: string };
    }
  | {
      type: "session.status";
      properties: {
        sessionID: string;
        status: { type: string; message?: string; attempt?: number };
      };
    };

export interface ChatMessageInput {
  sessionID: string;
  agent?: string;
  model?: { providerID: string; modelID: string };
}

export interface ToolHookInput {
  sessionID: string;
  tool: string;
  callID: string;
  args?: unknown;
}

export interface ToolHookOutput {
  title?: string;
  output?: string;
  metadata?: unknown;
}

export interface Hooks {
  event?: (input: { event: OpenCodeEvent }) => void | Promise<void>;
  "chat.message"?: (
    input: ChatMessageInput,
    output: { message: UserMessage; parts: Part[] },
  ) => void | Promise<void>;
  "tool.execute.before"?: (
    input: ToolHookInput,
    output: { args?: unknown },
  ) => void | Promise<void>;
  "tool.execute.after"?: (
    input: ToolHookInput,
    output: ToolHookOutput,
  ) => void | Promise<void>;
  "experimental.chat.system.transform"?: (
    input: { sessionID?: string },
    output: { system: string[] },
  ) => void | Promise<void>;
  "experimental.session.compacting"?: (
    input: { sessionID: string },
    output: { context: string[] },
  ) => void | Promise<void>;
  dispose?: () => void | Promise<void>;
}
