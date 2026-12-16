import type { FonsConfig, FonsEvent, WorkType } from "./types.js";
import type { SessionLedger } from "./ledger.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { eventPayloadRecord, filterEvents } from "./visibility.js";
import {
  WORK_TYPES,
  detectWorkType,
  summarizeWorkSegment,
  type WorkSegmentItem,
} from "./worktypes.js";
import { estimateTokens, truncate } from "./util.js";

export const SEGMENT_COMPACTION_TRIGGERS = ["work_type_switch", "proactive_size"] as const;

export function isSegmentCompactionPayload(
  payload: Record<string, unknown> | null | undefined,
): boolean {
  if (!payload) return false;
  return [payload.trigger, payload.reason].some(
    (value) =>
      typeof value === "string" &&
      (SEGMENT_COMPACTION_TRIGGERS as readonly string[]).includes(value),
  );
}

/**
 * Appends a reversible segment compaction before a new user message (or on
 * recorder idle) when the segment switches work type or exceeds its proactive
 * token/event budget. Stateless: the current segment is reconstructed from the
 * last segment compaction plus later events, so CLI/HTTP/recorder paths agree.
 */
export function compactSegmentOnTurn(
  config: FonsConfig,
  ledger: SessionLedger,
  nextText?: string,
): FonsEvent | null {
  if (!config.segmentCompaction) return null;
  const incoming = (nextText ?? "").trim();
  const proactiveEnabled =
    config.segmentProactiveTokens > 0 || config.segmentProactiveEvents > 0;
  if (!incoming && !proactiveEnabled) return null;

  const detected = incoming ? detectWorkType(incoming) : undefined;
  const { segmentWorkType, segmentStartSeq } = currentSegment(config, ledger);
  const switchDetected =
    detected &&
    detected.work_type !== "general" &&
    detected.confidence >= config.segmentMinConfidence &&
    segmentWorkType !== "general" &&
    detected.work_type !== segmentWorkType
      ? detected
      : undefined;

  const items = segmentItems(config, ledger, segmentStartSeq);
  if (items.length < config.segmentMinEvents) return null;
  const tokensBefore = items.reduce((sum, item) => sum + estimateTokens(item.text), 0);
  if (tokensBefore < config.segmentMinTokens) return null;

  const tokenPressure =
    config.segmentProactiveTokens > 0 && tokensBefore >= config.segmentProactiveTokens;
  const eventPressure =
    config.segmentProactiveEvents > 0 && items.length >= config.segmentProactiveEvents;
  const proactive = tokenPressure || eventPressure;
  if (!switchDetected && !proactive) return null;

  const trigger: (typeof SEGMENT_COMPACTION_TRIGGERS)[number] = switchDetected
    ? "work_type_switch"
    : "proactive_size";
  const fromWorkType = segmentWorkType;
  const toWorkType = switchDetected ? switchDetected.work_type : segmentWorkType;
  const proactiveReason = switchDetected
    ? undefined
    : [tokenPressure ? "tokens" : "", eventPressure ? "events" : ""]
        .filter(Boolean)
        .join("+");

  // CJK text costs ~1 token per character, so a fixed char budget can expand
  // dense segments; shrink deterministically until the summary reduces tokens.
  let budget = Math.min(1600, Math.max(320, Math.round(tokensBefore * 2.5)));
  let summary = summarizeWorkSegment(items, fromWorkType, toWorkType, budget);
  while (summary.tokens_after >= summary.tokens_before && budget > 240) {
    budget = Math.max(240, Math.floor(budget * 0.8));
    summary = summarizeWorkSegment(items, fromWorkType, toWorkType, budget);
  }
  if (summary.tokens_before < config.segmentMinTokens) return null;
  if (summary.tokens_after >= summary.tokens_before) return null;

  const fromSeq = items[0]?.seq ?? Math.max(1, segmentStartSeq + 1);
  const toSeq = ledger.meta.last_seq;
  const ratio =
    summary.tokens_before > 0
      ? Number((summary.tokens_after / summary.tokens_before).toFixed(3))
      : undefined;
  const dedupePrefix = trigger === "work_type_switch" ? "segment-switch" : "segment-proactive";
  const dedupeKey = `${dedupePrefix}:${ledger.meta.id}:${fromSeq}-${toSeq}:${fromWorkType}-${toWorkType}`;
  const sourceEventIds = items.map((item) => item.event_id);
  const eventIds = sourceEventIds.slice(-400);
  const payload: Record<string, unknown> = {
    reason: trigger,
    trigger,
    source: "deterministic-extractive",
    reversible: true,
    from_work_type: fromWorkType,
    to_work_type: toWorkType,
    work_type: toWorkType,
    from_seq: fromSeq,
    to_seq: toSeq,
    trigger_seq: toSeq + 1,
    event_ids: eventIds,
    event_ids_truncated: eventIds.length < sourceEventIds.length,
    event_count: items.length,
    tokens_before: summary.tokens_before,
    tokens_after: summary.tokens_after,
    ratio,
    summary: summary.summary,
    key_points: summary.key_points,
    requests: summary.requests,
    files: summary.files,
    commands: summary.commands,
    errors: summary.errors,
  };
  if (switchDetected) {
    payload.confidence = switchDetected.confidence;
    payload.signals = switchDetected.signals;
  } else {
    payload.proactive_reason = proactiveReason;
    if (config.segmentProactiveTokens > 0) {
      payload.threshold_tokens = config.segmentProactiveTokens;
    }
    if (config.segmentProactiveEvents > 0) {
      payload.threshold_events = config.segmentProactiveEvents;
    }
  }
  try {
    return ledger.append("compaction", payload, { dedupeKey });
  } catch {
    return null;
  }
}

function currentSegment(
  config: FonsConfig,
  ledger: SessionLedger,
): { segmentWorkType: WorkType; segmentStartSeq: number } {
  let segmentWorkType: WorkType = "general";
  let segmentStartSeq = 0;
  for (const event of ledger.events) {
    const payload = eventPayloadRecord(config, event);
    if (event.type === "compaction") {
      if (!isSegmentCompactionPayload(payload)) continue;
      const toSeq = payload.to_seq;
      if (typeof toSeq === "number" && Number.isSafeInteger(toSeq) && toSeq >= 0) {
        segmentStartSeq = toSeq + 1;
      }
      const explicit = payload.to_work_type ?? payload.work_type;
      if (typeof explicit === "string" && WORK_TYPES.includes(explicit as WorkType)) {
        segmentWorkType = explicit as WorkType;
      }
    } else if (event.type === "user.message") {
      const text = typeof payload.text === "string" ? payload.text : "";
      const detected = detectWorkType(text);
      if (detected.work_type !== "general") segmentWorkType = detected.work_type;
    }
  }
  return { segmentWorkType, segmentStartSeq };
}

function segmentItems(
  config: FonsConfig,
  ledger: SessionLedger,
  segmentStartSeq: number,
): WorkSegmentItem[] {
  const events = filterEvents(config, ledger.events).filter(
    (event) =>
      event.seq > segmentStartSeq &&
      event.type !== "heartbeat" &&
      event.type !== "session.start" &&
      event.type !== "session.end",
  );
  const items: WorkSegmentItem[] = [];
  for (const event of events) {
    const payload = eventPayloadRecord(config, event);
    const textValue = (value: unknown): string => {
      if (value === undefined || value === null) return "";
      if (isBlobRef(value)) return resolveBlob(config, value);
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    };
    let text = "";
    const files: string[] = [];
    const commands: string[] = [];
    const errors: string[] = [];
    if (event.type === "user.message" || event.type === "assistant.message") {
      text = textValue(payload.text);
    } else if (event.type === "tool.call") {
      const tool = textValue(payload.tool) || "tool";
      const input = truncate(textValue(payload.input), 2000, "");
      text = `${tool} ${input}`;
      commands.push(truncate(`${tool} ${input}`, 240, ""));
      const filePath = textValue(payload.path);
      if (filePath.includes("/") || filePath.includes("\\")) files.push(filePath);
    } else if (event.type === "tool.result") {
      text = textValue(payload.output);
    } else if (event.type === "tool.error" || event.type === "error") {
      text = textValue(payload.error ?? payload.message);
      if (text) errors.push(truncate(text, 400, ""));
    } else if (event.type === "file.edit" || event.type === "file.changed") {
      const file = textValue(payload.path);
      if (file) files.push(file);
      text = `${file}\n${textValue(payload.diff)}`;
    } else if (event.type === "code.snapshot") {
      const snapshotFiles = Array.isArray(payload.files) ? payload.files.map(String) : [];
      files.push(...snapshotFiles);
      text = `code snapshot ${textValue(payload.commit)} ${snapshotFiles.join(", ")}`;
    } else if (event.type === "checkpoint") {
      text = `${textValue(payload.note)}\n${textValue(payload.summary)}`;
    } else if (event.type === "compaction") {
      text = textValue(payload.summary ?? payload.context ?? payload.reason);
    } else {
      text = textValue(payload.text ?? payload.note ?? payload.message ?? payload.summary);
    }
    const clipped = truncate(text.trim(), 8000, "");
    if (!clipped && !files.length) continue;
    items.push({
      event_id: event.event_id,
      seq: event.seq,
      type: event.type,
      ts_utc: event.ts_utc,
      text: clipped,
      files: files.length ? files : undefined,
      commands: commands.length ? commands : undefined,
      errors: errors.length ? errors : undefined,
    });
  }
  return items;
}
