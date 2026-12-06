import path from "node:path";
import type {
  Hooks,
  Plugin,
  PluginInput,
  OpenCodeEvent,
} from "./adapters/opencode-types.js";
export type { Hooks, Plugin, PluginInput, OpenCodeEvent } from "./adapters/opencode-types.js";
import type { FonsConfig } from "./core/types.js";
import { getConfig } from "./core/config.js";
import {
  createRecorderManager,
  logRecorderError,
  type AssistantMessage,
  type MessagePart,
  type ProviderSession,
  type RecorderManager,
  type TodoItem,
  type UserMessage,
} from "./recorder.js";

export interface FonsMnemosynePluginOptions {
  workspace?: string;
  dataRoot?: string;
  disabled?: boolean;
}

function makeConfig(input: PluginInput, options: FonsMnemosynePluginOptions): FonsConfig {
  const workspaceRoot = path.resolve(
    options.workspace ?? input.worktree ?? input.directory ?? process.cwd(),
  );
  return getConfig({
    workspaceRoot,
    dataRoot: options.dataRoot,
    disabled: options.disabled ?? process.env.FONS_MNEMOSYNE_DISABLE === "1",
  });
}

function safe(config: FonsConfig, fn: () => void): void {
  try {
    fn();
  } catch (error) {
    logRecorderError(config, error);
  }
}

function modelLabel(input: { model?: { providerID: string; modelID: string } }): string | undefined {
  return input.model ? `${input.model.providerID}/${input.model.modelID}` : undefined;
}

export const FonsMnemosynePlugin: Plugin = async (input, options = {}) => {
  let config: FonsConfig;
  try {
    config = makeConfig(input, options as FonsMnemosynePluginOptions);
  } catch (error) {
    // Never break OpenCode because memory could not initialize.
    process.stderr.write(
      `[fons-mnemosyne] initialization failed: ${
        error instanceof Error ? error.stack ?? error.message : String(error)
      }\n`,
    );
    return {};
  }
  if (config.disabled) return {};

  let manager: RecorderManager | null = null;
  const ensureManager = (): RecorderManager | null => {
    if (manager) return manager;
    try {
      manager = createRecorderManager(config, "opencode");
    } catch (error) {
      // Fail open, but keep retrying: a transient recovery failure must not
      // disable recording for the rest of the process.
      logRecorderError(config, error);
    }
    return manager;
  };
  ensureManager();

  const hooks: Hooks = {
    event: async ({ event }: { event: OpenCodeEvent }) => {
      safe(config, () => {
        const active = ensureManager();
        if (active) handleEvent(active, event);
      });
    },

    "chat.message": async (messageInput, output) => {
      safe(config, () => {
        const active = ensureManager();
        const recorder = active?.get(messageInput.sessionID, {
          agent: messageInput.agent,
          model: modelLabel(messageInput),
        });
        recorder?.recordUser(
          output.message as unknown as UserMessage,
          output.parts as unknown as MessagePart[],
        );
      });
    },

    "tool.execute.before": async (toolInput, output) => {
      safe(config, () => {
        const recorder = ensureManager()?.get(toolInput.sessionID);
        recorder?.beforeTool(
          toolInput.tool,
          toolInput.callID,
          (output.args ?? {}) as Record<string, unknown>,
        );
      });
    },

    "tool.execute.after": async (toolInput, output) => {
      safe(config, () => {
        const recorder = ensureManager()?.get(toolInput.sessionID);
        recorder?.afterTool(
          toolInput.tool,
          toolInput.callID,
          (toolInput.args ?? {}) as Record<string, unknown>,
          {
            title: output?.title,
            output: output?.output,
            metadata: output?.metadata as Record<string, unknown> | undefined,
          },
        );
        if (toolInput.tool === "fons_mnemosyne_checkpoint") {
          // The memory tool itself may have advanced the ledger; refresh the
          // derived Markdown on the next idle.
          recorder?.idle();
        }
      });
    },

    "experimental.chat.system.transform": async (transformInput, output) => {
      safe(config, () => {
        if (!transformInput.sessionID) return;
        const contract = ensureManager()?.systemContract(transformInput.sessionID);
        if (contract?.trim()) output.system.push(contract);
      });
    },

    "experimental.session.compacting": async (compactionInput, output) => {
      safe(config, () => {
        const recorder = ensureManager()?.get(compactionInput.sessionID);
        if (!recorder) return;
        const context = recorder.onCompactionStart();
        if (context.trim()) output.context.push(context);
      });
    },

    dispose: async () => {
      try {
        manager?.dispose();
      } catch (error) {
        logRecorderError(config, error);
      }
      manager = null;
    },
  };

  return hooks;
};

function handleEvent(manager: RecorderManager, event: OpenCodeEvent): void {
  switch (event.type) {
    case "session.created": {
      manager.get(event.properties.info.id, {
        title: event.properties.info.title,
        parentId: event.properties.info.parentID,
      });
      return;
    }
    case "session.updated": {
      manager.get(event.properties.info.id, {
        title: event.properties.info.title,
        parentId: event.properties.info.parentID,
      });
      return;
    }
    case "session.deleted": {
      manager.get(event.properties.info.id)?.deleted(
        event.properties.info as unknown as ProviderSession,
        "OpenCode session deleted",
      );
      return;
    }
    case "session.idle": {
      manager.get(event.properties.sessionID)?.idle();
      return;
    }
    case "session.compacted": {
      manager.get(event.properties.sessionID)?.onCompacted();
      return;
    }
    case "session.error": {
      const sessionID = event.properties.sessionID;
      const recorder = sessionID ? manager.get(sessionID) : manager.getLast();
      recorder?.onError(event.properties.error ?? "unknown session error");
      return;
    }
    case "message.updated": {
      manager.get(event.properties.info.sessionID)?.onMessageUpdated(
        event.properties.info as unknown as AssistantMessage | UserMessage,
      );
      return;
    }
    case "message.part.updated": {
      manager.get(event.properties.part.sessionID)?.onPart(
        event.properties.part as unknown as MessagePart,
      );
      return;
    }
    case "file.edited": {
      const sessionID = event.properties.sessionID;
      const recorder = sessionID ? manager.get(sessionID) : manager.getLast();
      recorder?.onFileEdited(event.properties.file);
      return;
    }
    case "todo.updated": {
      manager.get(event.properties.sessionID)?.onTodoUpdated(
        event.properties.todos as unknown as TodoItem[],
      );
      return;
    }
    case "command.executed": {
      manager.get(event.properties.sessionID)?.recordCommand(
        event.properties.name,
        event.properties.arguments,
        event.properties.messageID,
      );
      return;
    }
    case "session.status": {
      const status = event.properties.status;
      if (status.type === "retry") {
        manager.get(event.properties.sessionID)?.onError({
          name: "Retry",
          message: status.message,
          attempt: status.attempt,
        });
      }
      return;
    }
    default:
      return;
  }
}

export default FonsMnemosynePlugin;
