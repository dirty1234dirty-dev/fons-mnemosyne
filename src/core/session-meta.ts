import type { SessionMeta } from "./types.js";

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSystemUtcIso(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export function isSessionMeta(value: unknown, expectedId?: string): value is SessionMeta {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id) || !SESSION_ID_PATTERN.test(value.id)) return false;
  if (expectedId !== undefined && value.id !== expectedId) return false;

  const optionalTimestamps = ["ended_at", "pages_built_at", "recovered_at"];
  const optionalStrings = [
    "external_id",
    "agent",
    "model",
    "pages_built_hash",
    "pages_built_checksum",
    "git_head",
    "summary",
    "parent_id",
    "close_reason",
  ];

  return (
    value.schema === 1 &&
    isNonEmptyString(value.workspace_id) &&
    isNonEmptyString(value.workspace_root) &&
    isNonEmptyString(value.title) &&
    isSystemUtcIso(value.started_at) &&
    isSystemUtcIso(value.last_event_at) &&
    (isNonEmptyString(value.last_hash) ||
      (value.event_count === 0 && value.last_seq === 0 && value.last_hash === "")) &&
    (value.status === "open" || value.status === "closed" || value.status === "interrupted") &&
    isCount(value.event_count) &&
    isCount(value.last_seq) &&
    isCount(value.checkpoints) &&
    optionalTimestamps.every(
      (key) => value[key] === undefined || isSystemUtcIso(value[key]),
    ) &&
    optionalStrings.every(
      (key) => value[key] === undefined || typeof value[key] === "string",
    ) &&
    (value.pages_built_seq === undefined || isCount(value.pages_built_seq)) &&
    (value.tags === undefined ||
      (Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === "string")))
  );
}

export function assertSessionMeta(value: unknown, expectedId?: string): asserts value is SessionMeta {
  if (!isSessionMeta(value, expectedId)) {
    throw new Error(
      expectedId === undefined
        ? "Invalid session metadata"
        : `Invalid session metadata for ${expectedId}`,
    );
  }
}
