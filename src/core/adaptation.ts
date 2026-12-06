import fs from "node:fs";
import path from "node:path";
import type { FonsConfig } from "./types.js";
import {
  listSessions,
  maybeGetVerifiedSessionReadOnly,
} from "./sessions.js";
import { coreFile } from "./config.js";
import {
  activeTombstones,
  coreMemoryReviewFile,
  isEventVisible,
  markCoreMemoryValidated,
  withAdaptationLock,
} from "./visibility.js";
import {
  atomicWrite,
  atomicWriteJson,
  fileExists,
  isWithin,
  newId,
  nowIso,
  readFileSnapshot,
  readTextFile,
  restoreFileSnapshot,
} from "./util.js";
import { assertRecordingEnabled } from "./ledger.js";

export { withAdaptationLock };

export const ADAPTATION_MODE = "problem_triggered" as const;
export const ADAPTATION_KINDS = Object.freeze([
  "language",
  "response_style",
  "workflow",
  "naming",
  "memory_boundary",
] as const);

export type AdaptationKind = (typeof ADAPTATION_KINDS)[number];
export type AdaptationCandidateStatus = "pending" | "confirmed" | "dismissed" | "superseded";
export type AdaptationStatus = "idle" | "pending" | "active";

export interface AdaptationCandidate {
  id: string;
  kind: AdaptationKind;
  value: string;
  reason: string;
  status: AdaptationCandidateStatus;
  created_at: string;
  resolved_at?: string;
  source_event_id: string;
  source_session_id: string;
}

export interface AdaptationPreference {
  id: string;
  candidate_id: string;
  kind: AdaptationKind;
  value: string;
  confirmed_at: string;
  updated_at: string;
  source_event_id: string;
  source_session_id: string;
}

export interface AdaptationState {
  schema: 1;
  candidates: AdaptationCandidate[];
  preferences: AdaptationPreference[];
}

export interface AdaptationStatusView {
  schema: 1;
  mode: typeof ADAPTATION_MODE;
  status: AdaptationStatus;
  pending: number;
  preferences: number;
}

export interface AdaptationView {
  schema: 1;
  mode: typeof ADAPTATION_MODE;
  status: AdaptationStatus;
  candidates: AdaptationCandidate[];
  preferences: AdaptationPreference[];
}

export interface AdaptationProposalInput {
  kind: AdaptationKind;
  value: string;
  reason: string;
  source_event_id: string;
  source_session_id?: string;
}

export interface AdaptationConfirmOptions {
  confirm: true;
  value?: string;
}

export interface AdaptationUpdateInput {
  value: string;
  source_event_id?: string;
  source_session_id?: string;
}

const MAX_PENDING_CANDIDATES = 8;
const MAX_ADAPTATION_TEXT_CHARS = 4000;

function stateFile(config: FonsConfig): string {
  return path.join(config.paths.state, "adaptation.json");
}

function emptyState(): AdaptationState {
  return { schema: 1, candidates: [], preferences: [] };
}

function isKind(value: unknown): value is AdaptationKind {
  return typeof value === "string" && (ADAPTATION_KINDS as readonly string[]).includes(value);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function normalizeAdaptationText(value: unknown, label: string, maxLength = 200): string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}`);
  if (value.length > MAX_ADAPTATION_TEXT_CHARS) throw new Error(`Invalid ${label}`);
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > maxLength || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error(`Invalid ${label}`);
  }
  return normalized;
}

function text(value: unknown, label: string, maxLength = 200): string {
  return normalizeAdaptationText(value, label, maxLength);
}

function sourceId(value: unknown, label: string): string {
  if (!validId(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function optionalTimestamp(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!validTimestamp(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function parseState(raw: string): AdaptationState {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Invalid adaptation state: malformed JSON");
  }
  if (!value || typeof value !== "object") throw new Error("Invalid adaptation state");
  const record = value as Record<string, unknown>;
  if (record.schema !== 1 || !Array.isArray(record.candidates) || !Array.isArray(record.preferences)) {
    throw new Error("Invalid adaptation state");
  }
  const candidateIds = new Set<string>();
  const preferenceIds = new Set<string>();
  const candidates: AdaptationCandidate[] = record.candidates.map((item) => {
    if (!item || typeof item !== "object") throw new Error("Invalid adaptation candidate");
    const candidate = item as Record<string, unknown>;
    if (
      !validId(candidate.id) ||
      candidateIds.has(candidate.id) ||
      !isKind(candidate.kind) ||
      !validTimestamp(candidate.created_at) ||
      !["pending", "confirmed", "dismissed", "superseded"].includes(String(candidate.status))
    ) {
      throw new Error("Invalid adaptation candidate");
    }
    const status = candidate.status as AdaptationCandidateStatus;
    const resolvedAt = optionalTimestamp(candidate.resolved_at, "adaptation candidate timestamp");
    if ((status === "pending") !== (resolvedAt === undefined)) {
      throw new Error("Invalid adaptation candidate status");
    }
    candidateIds.add(candidate.id);
    return {
      id: candidate.id,
      kind: candidate.kind,
      value: text(candidate.value, "adaptation value"),
      reason: text(candidate.reason, "adaptation reason"),
      status,
      created_at: candidate.created_at,
      ...(resolvedAt ? { resolved_at: resolvedAt } : {}),
      source_event_id: sourceId(candidate.source_event_id, "adaptation source event"),
      source_session_id: sourceId(candidate.source_session_id, "adaptation source session"),
    };
  });
  const preferences: AdaptationPreference[] = record.preferences.map((item) => {
    if (!item || typeof item !== "object") throw new Error("Invalid adaptation preference");
    const preference = item as Record<string, unknown>;
    if (
      !validId(preference.id) ||
      preferenceIds.has(preference.id) ||
      !validId(preference.candidate_id) ||
      !isKind(preference.kind) ||
      !validTimestamp(preference.confirmed_at) ||
      !validTimestamp(preference.updated_at)
    ) {
      throw new Error("Invalid adaptation preference");
    }
    const candidate = candidates.find((entry) => entry.id === preference.candidate_id);
    if (!candidate || !["confirmed", "superseded"].includes(candidate.status) || candidate.kind !== preference.kind) {
      throw new Error("Invalid adaptation preference source");
    }
    preferenceIds.add(preference.id);
    return {
      id: preference.id,
      candidate_id: preference.candidate_id,
      kind: preference.kind,
      value: text(preference.value, "adaptation value"),
      confirmed_at: preference.confirmed_at,
      updated_at: preference.updated_at,
      source_event_id: sourceId(preference.source_event_id, "adaptation source event"),
      source_session_id: sourceId(preference.source_session_id, "adaptation source session"),
    };
  });
  return { schema: 1, candidates, preferences };
}

function readState(config: FonsConfig): AdaptationState {
  const file = stateFile(config);
  if (!fileExists(file)) return emptyState();
  return parseState(readTextFile(file));
}

function hiddenEventIds(config: FonsConfig): Set<string> {
  const hidden = new Set<string>();
  for (const manifest of activeTombstones(config)) {
    for (const eventId of manifest.event_ids) hidden.add(eventId);
    for (const sessionId of manifest.session_ids) {
      const ledger = maybeGetVerifiedSessionReadOnly(config, sessionId, { checkMeta: false });
      if (!ledger) throw new Error(`Unable to verify adaptation source session: ${sessionId}`);
      for (const event of ledger.events) {
        if (isWithin(event.ts_utc, Date.parse(manifest.from), Date.parse(manifest.to))) hidden.add(event.event_id);
      }
    }
  }
  return hidden;
}

function isVisibleSource(
  config: FonsConfig,
  item: { source_event_id: string; source_session_id: string },
  hidden: Set<string>,
): boolean {
  if (hidden.has(item.source_event_id)) return false;
  const ledger = maybeGetVerifiedSessionReadOnly(config, item.source_session_id, { checkMeta: false });
  if (!ledger) return true;
  const event = ledger.events.find((entry) => entry.event_id === item.source_event_id);
  return !event || isEventVisible(config, event);
}

function visibleStateFromHidden(
  config: FonsConfig,
  state: AdaptationState,
  hidden: Set<string>,
): AdaptationState {
  return {
    schema: 1,
    candidates: state.candidates.filter((candidate) => isVisibleSource(config, candidate, hidden)),
    preferences: state.preferences.filter((preference) => isVisibleSource(config, preference, hidden)),
  };
}

function visibleState(config: FonsConfig, state: AdaptationState): AdaptationState {
  const visible = visibleStateFromHidden(config, state, hiddenEventIds(config));
  const eligiblePreferences = visible.preferences.filter((preference) =>
    state.candidates.some((candidate) =>
      candidate.id === preference.candidate_id &&
      candidate.status === "confirmed" &&
      candidate.kind === preference.kind,
    ),
  );
  const latestByKind = new Map<AdaptationKind, AdaptationPreference>();
  for (const preference of eligiblePreferences) {
    const current = latestByKind.get(preference.kind);
    if (
      !current ||
      preference.updated_at > current.updated_at ||
      (preference.updated_at === current.updated_at && preference.id > current.id)
    ) {
      latestByKind.set(preference.kind, preference);
    }
  }
  const preferences = eligiblePreferences.filter(
    (preference) => latestByKind.get(preference.kind)?.id === preference.id,
  );
  const activeCandidateIds = new Set(preferences.map((preference) => preference.candidate_id));
  const candidates = visible.candidates.map((candidate) =>
    candidate.status === "confirmed" && !activeCandidateIds.has(candidate.id)
      ? { ...candidate, status: "superseded" as const }
      : candidate,
  );
  const candidateSources = new Set<string>();
  let pending = 0;
  for (const candidate of candidates) {
    if (candidateSources.has(candidate.source_event_id)) {
      throw new Error("Invalid adaptation state: multiple candidates for one source");
    }
    candidateSources.add(candidate.source_event_id);
    if (candidate.status === "pending") pending += 1;
  }
  if (pending > MAX_PENDING_CANDIDATES) throw new Error("Invalid adaptation state: too many pending candidates");
  for (const item of [...candidates, ...preferences]) {
    resolveSource(config, item.source_event_id, item.source_session_id);
  }
  return { schema: 1, candidates, preferences };
}

function statusFor(state: AdaptationState): AdaptationStatusView {
  const pending = state.candidates.filter((candidate) => candidate.status === "pending").length;
  return {
    schema: 1,
    mode: ADAPTATION_MODE,
    status: pending > 0 ? "pending" : state.preferences.length > 0 ? "active" : "idle",
    pending,
    preferences: state.preferences.length,
  };
}

export function getAdaptationStatus(config: FonsConfig): AdaptationStatusView {
  return statusFor(visibleState(config, readState(config)));
}

export function listAdaptation(config: FonsConfig): AdaptationView {
  const state = visibleState(config, readState(config));
  return {
    schema: 1,
    mode: ADAPTATION_MODE,
    status: statusFor(state).status,
    candidates: state.candidates,
    preferences: state.preferences,
  };
}

function resolveSource(
  config: FonsConfig,
  sourceEventId: string,
  sourceSessionId?: string,
): { source_event_id: string; source_session_id: string } {
  const eventId = sourceId(sourceEventId, "adaptation source event");
  const requestedSessionId = sourceSessionId === undefined
    ? undefined
    : sourceId(sourceSessionId, "adaptation source session");
  if (requestedSessionId && !maybeGetVerifiedSessionReadOnly(config, requestedSessionId, { checkMeta: false })) {
    throw new Error(`Invalid adaptation source session: ${requestedSessionId}`);
  }
  const sessions = requestedSessionId
    ? [maybeGetVerifiedSessionReadOnly(config, requestedSessionId, { checkMeta: false })]
    : listSessions(config).map((meta) => maybeGetVerifiedSessionReadOnly(config, meta.id, { checkMeta: false }));
  for (const ledger of sessions) {
    if (!ledger) continue;
    const event = ledger.events.find((item) => item.event_id === eventId);
    if (!event) continue;
    if (event.type !== "user.message") {
      throw new Error("Adaptation source must be an explicit user.message event");
    }
    if (!isEventVisible(config, event)) throw new Error("Invalid adaptation source event: forgotten event");
    return { source_event_id: eventId, source_session_id: ledger.meta.id };
  }
  throw new Error(`Invalid adaptation source event: ${eventId}`);
}

function renderMarkdown(state: AdaptationState): string {
  const lines = [
    "# Adaptation profile",
    "",
    "<!-- fons-mnemosyne:adaptation:start -->",
    ...(state.preferences.length
      ? state.preferences.map((preference) => `- **${preference.kind}**: ${preference.value}`)
      : ["_No confirmed preferences._"]),
    "<!-- fons-mnemosyne:adaptation:end -->",
  ];
  return lines.join("\n");
}

function writeCore(config: FonsConfig, state: AdaptationState): void {
  const target = coreFile(config, "adaptation");
  const stored = `${renderMarkdown(visibleState(config, state))}\n`;
  atomicWrite(target, stored);
  markCoreMemoryValidated(config, path.basename(target), stored);
}

export function readVisibleAdaptationCore(config: FonsConfig): string | undefined {
  try {
    const expected = renderMarkdown(visibleState(config, readState(config)));
    const file = coreFile(config, "adaptation");
    if (!fileExists(file)) return undefined;
    const actual = readTextFile(file);
    return actual.trimEnd() === expected.trimEnd() ? actual : undefined;
  } catch {
    return undefined;
  }
}

function commitState(
  config: FonsConfig,
  next: AdaptationState,
  updateCore: boolean,
): void {
  const statePath = stateFile(config);
  const corePath = coreFile(config, "adaptation");
  const reviewPath = coreMemoryReviewFile(config);
  const previousState = readFileSnapshot(statePath);
  const previousCore = readFileSnapshot(corePath);
  const previousReview = readFileSnapshot(reviewPath);
  try {
    atomicWriteJson(statePath, next);
    if (updateCore) writeCore(config, next);
  } catch (error) {
    let stateRolledBack = false;
    try {
      restoreFileSnapshot(statePath, previousState);
      stateRolledBack = true;
    } catch {
      // A failed state rollback must not expose either the new or stale derived core.
    }
    try {
      restoreFileSnapshot(reviewPath, previousReview);
    } catch {
      // Visibility fails closed if the review cannot be restored.
    }
    try {
      if (!stateRolledBack || previousCore === undefined) {
        fs.rmSync(corePath, { force: true });
      } else {
        restoreFileSnapshot(corePath, previousCore);
      }
    } catch {
      try {
        fs.rmSync(corePath, { force: true });
      } catch {
        // A later rebuild can recover once storage is writable again.
      }
    }
    throw error;
  }
}

function withState(
  config: FonsConfig,
  update: (state: AdaptationState) => AdaptationState,
  options: { updateCore?: boolean } = {},
): AdaptationState {
  assertRecordingEnabled(config);
  return withAdaptationLock(config, () => {
    const previous = readState(config);
    const next = update(previous);
    if (next !== previous) commitState(config, next, options.updateCore ?? false);
    return next;
  });
}

export function proposeAdaptation(
  config: FonsConfig,
  input: AdaptationProposalInput,
): AdaptationCandidate {
  if (!isKind(input.kind)) throw new Error("Invalid adaptation kind");
  const value = text(input.value, "adaptation value");
  const reason = text(input.reason, "adaptation reason");
  let proposed: AdaptationCandidate | undefined;

  withState(config, (state) => {
    const source = resolveSource(config, input.source_event_id, input.source_session_id);
    const visible = visibleState(config, state);
    const existing = visible.candidates.find(
      (candidate) => candidate.source_event_id === source.source_event_id,
    );
    if (existing) {
      if (
        existing.status === "pending" &&
        existing.kind === input.kind &&
        existing.value === value
      ) {
        proposed = existing;
        return state;
      }
      throw new Error("Only one adaptation candidate is allowed per user problem");
    }
    if (visible.candidates.filter((candidate) => candidate.status === "pending").length >= MAX_PENDING_CANDIDATES) {
      throw new Error("Too many pending adaptation candidates");
    }
    proposed = {
      id: newId("adp"),
      kind: input.kind,
      value,
      reason,
      status: "pending",
      created_at: nowIso(),
      ...source,
    };
    return { ...state, candidates: [...state.candidates, proposed] };
  });

  if (!proposed) throw new Error("Adaptation proposal failed");
  return proposed;
}

export function confirmAdaptation(
  config: FonsConfig,
  candidateId: string,
  options: AdaptationConfirmOptions,
): { candidate: AdaptationCandidate; preference: AdaptationPreference } {
  if (options.confirm !== true) throw new Error("Adaptation confirmation requires confirm=true");
  const state = withState(config, (current) => {
    const visible = visibleState(config, current);
    const candidate = visible.candidates.find((item) => item.id === candidateId && item.status === "pending");
    if (!candidate) throw new Error(`Adaptation candidate not found: ${candidateId}`);
    const value = text(options.value === undefined ? candidate.value : options.value, "adaptation value");
    const timestamp = nowIso();
    const existing = visible.preferences.find((preference) => preference.kind === candidate.kind);
    const preference: AdaptationPreference = {
      id: existing?.id ?? candidate.id,
      candidate_id: candidate.id,
      kind: candidate.kind,
      value,
      confirmed_at: existing?.confirmed_at ?? timestamp,
      updated_at: timestamp,
      source_event_id: candidate.source_event_id,
      source_session_id: candidate.source_session_id,
    };
    const replacedPreferenceIds = new Set(
      visible.preferences
        .filter((item) => item.kind === candidate.kind)
        .map((item) => item.id),
    );
    const candidates = current.candidates.map((item) => {
      if (item.id === candidate.id) return { ...item, status: "confirmed" as const, resolved_at: timestamp };
      if (item.kind === candidate.kind && item.status === "confirmed") {
        return { ...item, status: "superseded" as const, resolved_at: timestamp };
      }
      return item;
    });
    return {
      schema: 1,
      candidates,
      preferences: [
        ...current.preferences.filter((item) => !replacedPreferenceIds.has(item.id)),
        preference,
      ],
    };
  }, { updateCore: true });
  const visible = visibleState(config, state);
  const confirmed = visible.candidates.find((item) => item.id === candidateId && item.status === "confirmed");
  const preference = visible.preferences.find((item) => item.candidate_id === candidateId);
  if (!confirmed || !preference) throw new Error("Adaptation confirmation is not visible");
  return { candidate: confirmed, preference };
}

export function dismissAdaptation(config: FonsConfig, candidateId: string): AdaptationCandidate {
  const state = withState(config, (current) => {
    const visible = visibleState(config, current);
    if (!visible.candidates.some((item) => item.id === candidateId && item.status === "pending")) {
      throw new Error(`Adaptation candidate not found: ${candidateId}`);
    }
    return {
      schema: 1,
      candidates: current.candidates.map((candidate) =>
        candidate.id === candidateId
          ? { ...candidate, status: "dismissed" as const, resolved_at: nowIso() }
          : candidate,
      ),
      preferences: current.preferences,
    };
  });
  const candidate = state.candidates.find((item) => item.id === candidateId);
  if (!candidate) throw new Error(`Adaptation candidate not found: ${candidateId}`);
  return candidate;
}

export function updateAdaptation(
  config: FonsConfig,
  preferenceId: string,
  input: AdaptationUpdateInput,
): AdaptationPreference {
  const state = withState(config, (current) => {
    const visible = visibleState(config, current);
    const existing = visible.preferences.find((preference) => preference.id === preferenceId);
    if (!existing) throw new Error(`Adaptation preference not found: ${preferenceId}`);
    const value = text(input.value, "adaptation value");
    const source = input.source_event_id !== undefined || input.source_session_id !== undefined
      ? resolveSource(config, input.source_event_id ?? "", input.source_session_id)
      : {
          source_event_id: existing.source_event_id,
          source_session_id: existing.source_session_id,
        };
    return {
      schema: 1,
      candidates: current.candidates,
      preferences: current.preferences.map((preference) =>
        preference.id === preferenceId
          ? { ...preference, value, ...source, updated_at: nowIso() }
          : preference,
      ),
    };
  }, { updateCore: true });
  const preference = visibleState(config, state).preferences.find((item) => item.id === preferenceId);
  if (!preference) throw new Error(`Adaptation preference not found: ${preferenceId}`);
  return preference;
}

export function deleteAdaptation(config: FonsConfig, preferenceId: string): { id: string; deleted: true } {
  withState(config, (current) => {
    const visible = visibleState(config, current);
    const preference = visible.preferences.find((item) => item.id === preferenceId);
    if (!preference) throw new Error(`Adaptation preference not found: ${preferenceId}`);
    const visibleCandidateIds = new Set(visible.candidates.map((candidate) => candidate.id));
    return {
      schema: 1,
      candidates: current.candidates.map((candidate) =>
        candidate.kind === preference.kind &&
        candidate.status === "confirmed" &&
        visibleCandidateIds.has(candidate.id)
          ? { ...candidate, status: "superseded" as const, resolved_at: nowIso() }
          : candidate,
      ),
      preferences: current.preferences.filter((item) => item.id !== preferenceId),
    };
  }, { updateCore: true });
  return { id: preferenceId, deleted: true };
}

export function rebuildAdaptationCoreWithinLock(config: FonsConfig): void {
  if (!fileExists(stateFile(config))) return;
  writeCore(config, readState(config));
}

export function rebuildAdaptationCore(config: FonsConfig): void {
  if (!fileExists(stateFile(config))) return;
  assertRecordingEnabled(config);
  withAdaptationLock(config, () => rebuildAdaptationCoreWithinLock(config));
}
