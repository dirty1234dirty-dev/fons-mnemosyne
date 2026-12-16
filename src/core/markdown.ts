import type { SessionMeta, FonsConfig, FonsEvent } from "./types.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { extractInsights, type Insights } from "./insights.js";
import {
  defangToolMarkup,
  formatDuration,
  formatLocal,
  truncate,
  truncateMiddle,
} from "./util.js";
import { sessionFile } from "./config.js";
import { isSegmentCompactionPayload } from "./segment.js";

interface RenderOptions {
  maxToolOutput?: number;
  maxDiff?: number;
  maxText?: number;
  maxReasoning?: number;
  maxToolInput?: number;
  maxFileContent?: number;
  complete?: boolean;
}

const DEFAULT_RENDER: Required<RenderOptions> = {
  maxToolOutput: Number.POSITIVE_INFINITY,
  maxDiff: Number.POSITIVE_INFINITY,
  maxText: Number.POSITIVE_INFINITY,
  maxReasoning: Number.POSITIVE_INFINITY,
  maxToolInput: Number.POSITIVE_INFINITY,
  maxFileContent: Number.POSITIVE_INFINITY,
  complete: false,
};

export function renderSessionMarkdown(
  config: FonsConfig,
  meta: SessionMeta,
  events: FonsEvent[],
): string {
  const lines: string[] = [];
  const lastEvent = events[events.length - 1];
  const end = meta.ended_at ?? lastEvent?.ts_utc;
  const statusLabel =
    meta.status === "closed" ? "closed" : meta.status === "interrupted" ? "interrupted" : "open";

  lines.push(`# Session · ${escapeMd(meta.title)}`);
  lines.push("");
  lines.push(
    `> 由 Fons-Mnemosyne's 從不可變事件帳本生成。這是完整視圖；時間戳與事件 ID 由系統寫入，不依賴 AI 生成。`,
  );
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Session ID | \`${meta.id}\` |`);
  lines.push(`| Status | **${statusLabel}** |`);
  lines.push(`| Workspace | \`${meta.workspace_root}\` |`);
  lines.push(`| External session | ${meta.external_id ? `\`${meta.external_id}\`` : "—"} |`);
  lines.push(`| Agent / model | ${escapeMd([meta.agent, meta.model].filter(Boolean).join(" / ") || "—")} |`);
  lines.push(`| Started (UTC) | \`${meta.started_at}\` (${formatLocal(meta.started_at)}) |`);
  if (meta.status === "open") {
    lines.push(`| Last event (UTC) | ${end ? `\`${end}\` (${formatLocal(end)})` : "—"} |`);
    if (end) {
      lines.push(
        `| Elapsed | ${formatDuration(Date.parse(end) - Date.parse(meta.started_at))} |`,
      );
    }
  } else {
    lines.push(`| Ended (UTC) | ${end ? `\`${end}\` (${formatLocal(end)})` : "—"} |`);
    if (end) {
      lines.push(
        `| Duration | ${formatDuration(Date.parse(end) - Date.parse(meta.started_at))} |`,
      );
    }
  }
  lines.push(`| Events | ${events.length} |`);
  lines.push(`| Checkpoints | ${meta.checkpoints} |`);
  lines.push(`| Git HEAD | ${meta.git_head ? `\`${meta.git_head}\`` : "—"} |`);
  lines.push(`| Ledger | \`${sessionFile(config, meta.id, "events.jsonl")}\` |`);
  lines.push("");
  lines.push(
    "> 大型欄位完整保存於 `events.jsonl` 與資料根目錄的 `blobs/`；本 Markdown 是完整視圖，不截斷內容。",
  );
  lines.push("");
  if (meta.summary) {
    lines.push("## Summary");
    lines.push("");
    lines.push(meta.summary);
    lines.push("");
  }

  lines.push("## Timeline");
  lines.push("");
  for (const event of events) {
    const block = renderEventBlock(config, event, { complete: true });
    if (block.trim()) {
      lines.push(block);
      lines.push("");
    }
  }

  lines.push("## Code changes");
  lines.push("");
  lines.push(renderCodeChanges(config, events));
  lines.push("");

  lines.push("## Decisions and open loops");
  lines.push("");
  lines.push(renderPageInsights(config, events));
  lines.push("");

  lines.push("## Checkpoints");
  lines.push("");
  const checkpoints = events.filter((e) => e.type === "checkpoint");
  if (!checkpoints.length) {
    lines.push("_No checkpoints._");
  } else {
    for (const event of checkpoints) {
      const p = payloadRecord(config, event);
      lines.push(`- \`${event.ts_utc}\` — ${escapeMd(asString(p.note) || "(no note)")}`);
    }
  }
  lines.push("");

  return defangToolMarkup(lines.join("\n"));
}

export function renderRecoveryMarkdown(
  config: FonsConfig,
  meta: SessionMeta,
  events: FonsEvent[],
  options: { stale?: boolean } = {},
): string {
  const lines: string[] = [];
  const last = events[events.length - 1];
  const stale = options.stale ?? true;
  const gapMs = Date.now() - Date.parse(meta.last_event_at);

  lines.push(`# Recovery · ${escapeMd(meta.title)}`);
  lines.push("");
  lines.push(
    `> 這份恢復視圖由系統從事件帳本生成，不是 AI 憑記憶重建。請先讀完再繼續；需要更多細節時使用 \`fons_mnemosyne_search\` / \`fons-mnemosyne search\`。`,
  );
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Session ID | \`${meta.id}\` |`);
  lines.push(`| Status | **${meta.status}**${stale ? " · stale" : ""} |`);
  lines.push(`| Started (UTC) | \`${meta.started_at}\` |`);
  lines.push(`| Last event (UTC) | \`${meta.last_event_at}\` |`);
  lines.push(`| Since last event | ${formatDuration(gapMs)} |`);
  lines.push(`| Events | ${events.length} |`);
  lines.push(`| Full transcript | \`${sessionFile(config, meta.id, "session.md")}\` |`);
  lines.push(`| Ledger | \`${sessionFile(config, meta.id, "events.jsonl")}\` |`);
  lines.push("");

  lines.push("## How to continue");
  lines.push("");
  lines.push("1. Treat the last checkpoint and the recent timeline below as the current state.");
  lines.push("2. Do not invent timestamps, event IDs, file contents, or completed actions.");
  lines.push("3. If you need an older decision or file, search the archive before acting.");
  lines.push("4. Record a new checkpoint after you re-establish the task state.");
  lines.push("");

  const checkpoints = events.filter((e) => e.type === "checkpoint");
  const lastCheckpoint = checkpoints[checkpoints.length - 1];
  lines.push("## Last checkpoint");
  lines.push("");
  if (lastCheckpoint) {
    const p = payloadRecord(config, lastCheckpoint);
    lines.push(`- \`${lastCheckpoint.ts_utc}\` — ${escapeMd(asString(p.note) || "(no note)")}`);
    if (p.summary) {
      lines.push("");
      lines.push(asString(p.summary) ?? "");
    }
  } else {
    lines.push("_No checkpoint was written before the interruption._");
  }
  lines.push("");

  lines.push("## Recent timeline");
  lines.push("");
  const contentEvents = events.filter(
    (e) =>
      e.type !== "session.start" &&
      e.type !== "heartbeat" &&
      e.type !== "file.changed",
  );
  const recent = contentEvents.slice(-16);
  if (!recent.length) {
    lines.push("_No content events recorded._");
  } else {
    for (const event of recent) {
      const block = renderEventBlock(config, event, {
        maxToolOutput: 6_000,
        maxDiff: 12_000,
        maxText: 12_000,
        maxReasoning: 12_000,
        maxToolInput: 6_000,
        maxFileContent: 12_000,
        complete: false,
      });
      if (block.trim()) {
        lines.push(block);
        lines.push("");
      }
    }
  }

  lines.push("## Code changes since the last checkpoint");
  lines.push("");
  const checkpointMs = lastCheckpoint ? Date.parse(lastCheckpoint.ts_utc) : 0;
  const edits = events.filter(
    (e) =>
      (e.type === "file.edit" ||
        e.type === "file.changed" ||
        e.type === "code.snapshot") &&
      Date.parse(e.ts_utc) >= checkpointMs,
  );
  if (!edits.length) {
    lines.push("_No file edits or code snapshots recorded since the last checkpoint._");
  } else {
    const byPath = new Map<string, FonsEvent[]>();
    for (const edit of edits) {
      const p = payloadRecord(config, edit);
      const file =
        asString(p.path) ??
        (Array.isArray(p.files)
          ? p.files.map(String).join(", ")
          : `(${edit.type})`);
      const list = byPath.get(file) ?? [];
      list.push(edit);
      byPath.set(file, list);
    }
    for (const [file, fileEdits] of byPath) {
      lines.push(`### \`${escapeMd(file)}\``);
      lines.push("");
      lines.push(`- ${fileEdits.length} change(s)`);
      const latest = fileEdits[fileEdits.length - 1];
      const diff = diffText(config, latest, 12_000);
      if (diff) {
        lines.push("");
        lines.push(codeFence(diff, "diff"));
      } else {
        const p = payloadRecord(config, latest);
        if (latest.type === "code.snapshot") {
          lines.push(`- Snapshot commit: \`${asString(p.commit) ?? "—"}\``);
        } else if (latest.type === "file.changed") {
          lines.push(`- Watcher event; no textual diff available.`);
        }
      }
      lines.push("");
    }
  }

  lines.push("## Decisions and open loops");
  lines.push("");
  lines.push(renderPageInsights(config, events));
  lines.push("");

  lines.push("## Raw ledger");
  lines.push("");
  lines.push(`- Events: \`${sessionFile(config, meta.id, "events.jsonl")}\``);
  lines.push(`- Session view: \`${sessionFile(config, meta.id, "session.md")}\``);
  lines.push(`- Recovery generated: \`${new Date().toISOString()}\``);
  lines.push("");

  return defangToolMarkup(lines.join("\n"));
}

function renderEventBlock(
  config: FonsConfig,
  event: FonsEvent,
  options: RenderOptions = {},
): string {
  const opts = { ...DEFAULT_RENDER, ...options };
  const p = payloadRecord(config, event);
  const header = `<!-- fm:event=${event.event_id} -->`;
  const time = `\`${event.ts_utc}\``;
  const lines: string[] = [header];

  switch (event.type) {
    case "session.start": {
      lines.push(`### ${time} · session start`);
      lines.push("");
      lines.push(`- Workspace: \`${asString(p.workspace) ?? "—"}\``);
      if (p.external_id) lines.push(`- External session: \`${asString(p.external_id)}\``);
      return lines.join("\n");
    }
    case "session.end": {
      lines.push(`### ${time} · session end`);
      lines.push("");
      lines.push(`- Status: **${asString(p.status) ?? "unknown"}**`);
      if (p.reason) lines.push(`- Reason: ${escapeMd(asString(p.reason))}`);
      return lines.join("\n");
    }
    case "user.message": {
      lines.push(`### ${time} · User`);
      lines.push("");
      lines.push(limitText(textField(config, p.text), opts.maxText));
      const attachments = Array.isArray(p.attachments) ? p.attachments : [];
      if (attachments.length) {
        lines.push("");
        lines.push("Attachments:");
        for (const attachment of attachments) {
          const a = attachment as Record<string, unknown>;
          lines.push(`- \`${asString(a.path) ?? asString(a.name) ?? "attachment"}\``);
        }
      }
      return lines.join("\n");
    }
    case "assistant.message": {
      lines.push(`### ${time} · Assistant`);
      lines.push("");
      lines.push(limitText(textField(config, p.text), opts.maxText));
      return lines.join("\n");
    }
    case "assistant.reasoning": {
      lines.push(`### ${time} · Reasoning (hidden by default)`);
      lines.push("");
      lines.push("<details>");
      lines.push("<summary>Show reasoning</summary>");
      lines.push("");
      lines.push(limitText(textField(config, p.text), opts.maxReasoning));
      lines.push("");
      lines.push("</details>");
      return lines.join("\n");
    }
    case "tool.call": {
      lines.push(`### ${time} · Tool call · \`${escapeMd(asString(p.tool) ?? "tool")}\``);
      lines.push("");
      if (p.call_id) lines.push(`Call ID: \`${asString(p.call_id)}\``);
      lines.push("");
      const input = p.input;
      if (input !== undefined) {
        lines.push("<details><summary>Input</summary>");
        lines.push("");
        lines.push(codeFence(limitText(valueText(config, input), opts.maxToolInput), "json"));
        lines.push("");
        lines.push("</details>");
      }
      return lines.join("\n");
    }
    case "tool.result": {
      lines.push(`### ${time} · Tool result · \`${escapeMd(asString(p.tool) ?? "tool")}\``);
      lines.push("");
      if (p.title) lines.push(`**${escapeMd(asString(p.title))}**`);
      lines.push("");
      const output = p.output;
      if (isBlobRef(output)) {
        if (opts.complete) {
          lines.push(
            `_Full output from blob \`${output.id}\` (${output.bytes} bytes):_`,
          );
          lines.push("");
          lines.push(codeFence(resolveBlob(config, output), "text"));
        } else {
          lines.push(
            `_Large output stored as blob \`${output.id}\` (${output.bytes} bytes). Preview:_`,
          );
          lines.push("");
          lines.push(codeFence(limitText(output.preview ?? "", opts.maxToolOutput), "text"));
        }
      } else {
        lines.push(
          codeFence(limitText(valueText(config, output), opts.maxToolOutput), "text"),
        );
      }
      return lines.join("\n");
    }
    case "tool.error": {
      lines.push(`### ${time} · Tool error · \`${escapeMd(asString(p.tool) ?? "tool")}\``);
      lines.push("");
      lines.push(codeFence(limitText(textField(config, p.error ?? p.message), opts.maxToolOutput), "text"));
      return lines.join("\n");
    }
    case "file.edit": {
      lines.push(`### ${time} · File edit · \`${escapeMd(asString(p.path) ?? "unknown")}\``);
      lines.push("");
      const meta: string[] = [];
      if (p.before_hash) meta.push(`before \`${String(p.before_hash).slice(0, 12)}\``);
      if (p.after_hash) meta.push(`after \`${String(p.after_hash).slice(0, 12)}\``);
      if (p.tool) meta.push(`via \`${asString(p.tool)}\``);
      if (meta.length) {
        lines.push(meta.join(" · "));
        lines.push("");
      }
      const diff = diffText(config, event, opts.maxDiff);
      if (diff) {
        lines.push(codeFence(diff, "diff"));
      } else {
        lines.push("_No textual diff available._");
      }
      return lines.join("\n");
    }
    case "file.changed": {
      lines.push(`### ${time} · File changed · \`${escapeMd(asString(p.path) ?? "unknown")}\``);
      lines.push("");
      const meta: string[] = [];
      if (p.after_hash) meta.push(`after \`${String(p.after_hash).slice(0, 12)}\``);
      if (p.bytes !== undefined) meta.push(`${String(p.bytes)} bytes`);
      if (p.source) meta.push(`via \`${asString(p.source)}\``);
      if (meta.length) {
        lines.push(meta.join(" · "));
        lines.push("");
      }
      const content = textField(config, p.content);
      if (content) {
        lines.push("<details><summary>Content snapshot</summary>");
        lines.push("");
        lines.push(codeFence(limitText(content, opts.maxFileContent), "text"));
        lines.push("");
        lines.push("</details>");
      } else if (p.content_omitted) {
        lines.push(`_Content omitted: ${escapeMd(asString(p.content_omitted) ?? "too large")}._`);
      }
      return lines.join("\n");
    }
    case "code.snapshot": {
      lines.push(`### ${time} · Code snapshot`);
      lines.push("");
      lines.push(`- Commit: \`${asString(p.commit) ?? "—"}\``);
      if (p.snapshot_id) lines.push(`- Snapshot: \`${asString(p.snapshot_id)}\``);
      if (p.message) lines.push(`- Message: ${escapeMd(asString(p.message) ?? "")}`);
      const files = Array.isArray(p.files) ? p.files.map(String) : [];
      if (files.length) {
        lines.push(`- Files (${files.length}): ${files.map((f) => `\`${f}\``).join(", ")}`);
      }
      if (p.additions !== undefined || p.deletions !== undefined) {
        lines.push(
          `- Diff: +${String(p.additions ?? 0)} / -${String(p.deletions ?? 0)}`,
        );
      }
      return lines.join("\n");
    }
    case "checkpoint": {
      lines.push(`### ${time} · Checkpoint`);
      lines.push("");
      lines.push(escapeMd(asString(p.note) || "(no note)"));
      if (p.summary) {
        lines.push("");
        lines.push(asString(p.summary) ?? "");
      }
      return lines.join("\n");
    }
    case "compaction": {
      if (isSegmentCompactionPayload(p)) {
        const trigger = asString(p.trigger) ?? asString(p.reason) ?? "segment";
        const triggerLabel =
          trigger === "proactive_size" ? "Proactive size" : trigger === "work_type_switch" ? "Work-type switch" : trigger;
        const proactiveReason = asString(p.proactive_reason);
        lines.push(`### ${time} · Compressed prior segment`);
        lines.push("");
        lines.push(
          `- Trigger: ${escapeMd(triggerLabel)}${proactiveReason ? ` (${escapeMd(proactiveReason)})` : ""}`,
        );
        const from = asString(p.from_work_type);
        const to = asString(p.to_work_type);
        if (from && to && from !== to) {
          lines.push(`- Transition: ${escapeMd(from)} → ${escapeMd(to)}`);
        } else if (to ?? from) {
          lines.push(`- Work type: ${escapeMd(to ?? from)}`);
        }
        if (p.event_count !== undefined) lines.push(`- Events: ${String(p.event_count)}`);
        if (p.tokens_before !== undefined && p.tokens_after !== undefined) {
          lines.push(`- Tokens: ${String(p.tokens_before)} → ${String(p.tokens_after)}`);
        }
        const ids = Array.isArray(p.event_ids) ? p.event_ids.map(String) : [];
        if (ids.length) {
          lines.push(
            `- Source events: ${ids.map((id) => `\`${id}\``).join(", ")}${p.event_ids_truncated ? " …" : ""}`,
          );
        }
        if (p.summary) {
          lines.push("");
          lines.push(limitText(valueText(config, p.summary), opts.maxText));
        }
        return lines.join("\n");
      }
      lines.push(`### ${time} · Context compacted`);
      lines.push("");
      lines.push(`- Reason: ${escapeMd(asString(p.reason) ?? "unknown")}`);
      if (p.context) {
        lines.push("");
        lines.push(limitText(valueText(config, p.context), opts.maxText));
      }
      return lines.join("\n");
    }
    case "error": {
      lines.push(`### ${time} · Error`);
      lines.push("");
      lines.push(codeFence(limitText(textField(config, p.message ?? p.error), opts.maxText), "text"));
      return lines.join("\n");
    }
    case "note": {
      lines.push(`### ${time} · Note`);
      lines.push("");
      lines.push(limitText(textField(config, p.text ?? p.note), opts.maxText));
      return lines.join("\n");
    }
    case "heartbeat": {
      return "";
    }
    default: {
      lines.push(`### ${time} · ${escapeMd(event.type)}`);
      lines.push("");
      lines.push(codeFence(limitText(valueText(config, p), opts.maxToolInput), "json"));
      return lines.join("\n");
    }
  }
}

function renderCodeChanges(config: FonsConfig, events: FonsEvent[]): string {
  const edits = events.filter((e) => e.type === "file.edit");
  const changed = events.filter((e) => e.type === "file.changed");
  const snapshots = events.filter((e) => e.type === "code.snapshot");
  if (!edits.length && !changed.length && !snapshots.length) {
    return "_No file edits, watcher changes, or code snapshots recorded._";
  }

  const lines: string[] = [];
  if (edits.length) {
    const byPath = new Map<string, FonsEvent[]>();
    for (const edit of edits) {
      const p = payloadRecord(config, edit);
      const file = asString(p.path) ?? "(unknown)";
      const list = byPath.get(file) ?? [];
      list.push(edit);
      byPath.set(file, list);
    }
    lines.push("| File | Edits | First (UTC) | Last (UTC) |");
    lines.push("| --- | ---: | --- | --- |");
    for (const [file, fileEdits] of byPath) {
      const first = fileEdits[0];
      const last = fileEdits[fileEdits.length - 1];
      lines.push(
        `| \`${escapeMd(file)}\` | ${fileEdits.length} | \`${first.ts_utc}\` | \`${last.ts_utc}\` |`,
      );
    }
    lines.push("");
    lines.push("### Latest diffs");
    lines.push("");
    for (const [file, fileEdits] of byPath) {
      const latest = fileEdits[fileEdits.length - 1];
      const diff = diffText(config, latest, Number.POSITIVE_INFINITY);
      lines.push(`#### \`${escapeMd(file)}\``);
      lines.push("");
      if (diff) {
        lines.push(codeFence(diff, "diff"));
      } else {
        lines.push("_No textual diff available._");
      }
      lines.push("");
    }
  }

  if (changed.length) {
    lines.push("### Watcher-observed changes");
    lines.push("");
    lines.push("| File | Last seen (UTC) | Bytes |");
    lines.push("| --- | --- | ---: |");
    for (const event of changed) {
      const p = payloadRecord(config, event);
      lines.push(
        `| \`${escapeMd(asString(p.path) ?? "(unknown)")}\` | \`${event.ts_utc}\` | ${
          p.bytes === undefined ? "—" : String(p.bytes)
        } |`,
      );
    }
    lines.push("");
  }

  if (snapshots.length) {
    lines.push("### Shadow Git snapshots");
    lines.push("");
    lines.push("| Commit | Time (UTC) | Files | Diff |");
    lines.push("| --- | --- | ---: | --- |");
    for (const event of snapshots) {
      const p = payloadRecord(config, event);
      const files = Array.isArray(p.files) ? p.files.length : 0;
      lines.push(
        `| \`${String(asString(p.commit) ?? "—").slice(0, 12)}\` | \`${event.ts_utc}\` | ${files} | +${String(
          p.additions ?? 0,
        )}/-${String(p.deletions ?? 0)} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

function renderPageInsights(config: FonsConfig, events: FonsEvent[]): string {
  const text = events
    .filter((e) => e.type === "user.message" || e.type === "assistant.message")
    .map((e) => textField(config, payloadRecord(config, e).text))
    .join("\n");
  const insights: Insights = extractInsights(text);
  const decisions = insights.decisions;
  const openLoops = insights.todos.length ? insights.todos : insights.questions;
  const errors = insights.errors;
  const lines: string[] = [];
  lines.push("### Decisions");
  lines.push("");
  if (decisions.length) {
    for (const item of decisions.slice(0, 20)) lines.push(`- ${escapeMd(item)}`);
  } else {
    lines.push("_None extracted._");
  }
  lines.push("");
  lines.push("### Open loops");
  lines.push("");
  if (openLoops.length) {
    for (const item of openLoops.slice(0, 20)) lines.push(`- ${escapeMd(item)}`);
  } else {
    lines.push("_None extracted._");
  }
  if (errors.length) {
    lines.push("");
    lines.push("### Errors");
    lines.push("");
    for (const item of errors.slice(0, 12)) lines.push(`- ${escapeMd(item)}`);
  }
  return lines.join("\n");
}

function payloadRecord(config: FonsConfig, event: FonsEvent): Record<string, unknown> {
  const payload = event.payload;
  if (isBlobRef(payload)) {
    const text = resolveBlob(config, payload);
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      // fall through
    }
    return { text };
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return { text: payload };
}

function textField(config: FonsConfig, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  return valueText(config, value);
}

function valueText(config: FonsConfig, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function diffText(config: FonsConfig, event: FonsEvent, maxChars: number): string {
  const p = payloadRecord(config, event);
  const raw = p.diff;
  if (raw === undefined || raw === null) return "";
  const text = isBlobRef(raw) ? resolveBlob(config, raw) : typeof raw === "string" ? raw : valueText(config, raw);
  return truncate(text, maxChars);
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function limitText(text: string, maxChars: number): string {
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return truncateMiddle(text, maxChars);
}

function codeFence(text: string, lang: string): string {
  let fence = "```";
  while (text.includes(fence)) fence += "`";
  return `${fence}${lang}\n${text}\n${fence}`;
}

function escapeMd(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}
