import fs from "node:fs";
import path from "node:path";
import type { ImpactReport, Page, SessionMeta, FonsConfig, FonsEvent, Tombstone } from "./types.js";
import type { SessionLedger } from "./ledger.js";
import { listCoreFiles } from "./config.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { atomicWriteJson, acquireLock, isWithin, readJson, sha256 } from "./util.js";

/**
 * Visibility helpers for soft deletion.
 *
 * These live in their own module so the page builder can filter forgotten
 * events without importing the whole tombstones module (which imports the
 * page builder). Keeping this dependency one-way avoids a cycle at runtime.
 */

function isStringArray(value: unknown, allowEmpty = false): value is string[] {
  return Array.isArray(value) &&
    value.every((item) =>
      typeof item === "string" && (allowEmpty || item.length > 0),
    );
}

function isDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isImpactReport(value: unknown): value is ImpactReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const impact = value as Record<string, unknown>;
  const counts = ["sessions", "events", "pages", "files", "code_snapshots"] as const;
  return (
    isDateString(impact.from) &&
    isDateString(impact.to) &&
    counts.every((key) =>
      typeof impact[key] === "number" &&
      Number.isSafeInteger(impact[key]) &&
      (impact[key] as number) >= 0,
    ) &&
    isStringArray(impact.session_ids) &&
    isStringArray(impact.page_ids) &&
    isStringArray(impact.event_ids) &&
    isStringArray(impact.warnings, true)
  );
}

function sameUniqueIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === left.length &&
    rightSet.size === right.length &&
    [...leftSet].every((id) => rightSet.has(id));
}

function impactMatchesManifest(
  manifest: Record<string, unknown>,
  impact: ImpactReport,
): boolean {
  const sessionIds = manifest.session_ids as string[];
  const eventIds = manifest.event_ids as string[];
  const pageIds = manifest.page_ids as string[];
  return (
    impact.from === manifest.from &&
    impact.to === manifest.to &&
    sameUniqueIds(sessionIds, impact.session_ids) &&
    sameUniqueIds(eventIds, impact.event_ids) &&
    sameUniqueIds(pageIds, impact.page_ids) &&
    impact.sessions === sessionIds.length &&
    impact.events === eventIds.length &&
    impact.pages === pageIds.length
  );
}

function parseTombstone(raw: string, entry: string): Tombstone {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid tombstone manifest: ${entry}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid tombstone manifest: ${entry}`);
  }
  const manifest = value as Record<string, unknown>;
  const valid =
    manifest.schema === 1 &&
    typeof manifest.id === "string" &&
    manifest.id.length > 0 &&
    entry === `${manifest.id}.json` &&
    isDateString(manifest.created_at) &&
    isDateString(manifest.from) &&
    isDateString(manifest.to) &&
    Date.parse(manifest.from) <= Date.parse(manifest.to) &&
    isStringArray(manifest.session_ids) &&
    isStringArray(manifest.event_ids) &&
    isStringArray(manifest.page_ids) &&
    (manifest.status === "applied" || manifest.status === "restored") &&
    typeof manifest.hard === "boolean" &&
    (manifest.reason === undefined || typeof manifest.reason === "string") &&
    (manifest.range_scope === undefined || manifest.range_scope === "workspace" || manifest.range_scope === "session") &&
    (manifest.restored_at === undefined || isDateString(manifest.restored_at)) &&
    (manifest.status !== "restored" || isDateString(manifest.restored_at)) &&
    (manifest.impact === undefined
      ? manifest.status !== "applied"
      : isImpactReport(manifest.impact) &&
        impactMatchesManifest(manifest, manifest.impact));
  if (!valid) throw new Error(`Invalid tombstone manifest: ${entry}`);
  return manifest as unknown as Tombstone;
}

export function listTombstones(config: FonsConfig): Tombstone[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(config.paths.tombstones);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("Unable to read tombstone manifests");
  }
  const out: Tombstone[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) {
      if (entry.toLowerCase().endsWith(".json")) {
        throw new Error(`Invalid tombstone manifest: ${entry}`);
      }
      continue;
    }
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(config.paths.tombstones, entry), "utf8");
    } catch {
      throw new Error(`Invalid tombstone manifest: ${entry}`);
    }
    out.push(parseTombstone(raw, entry));
  }
  return out.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function activeTombstones(config: FonsConfig): Tombstone[] {
  return listTombstones(config).filter((t) => t.status === "applied");
}

function eventExcludedByManifest(event: FonsEvent, manifest: Tombstone): boolean {
  if (manifest.event_ids.includes(event.event_id)) return true;
  const inRange = isWithin(event.ts_utc, Date.parse(manifest.from), Date.parse(manifest.to));
  if (manifest.range_scope === "workspace") return inRange;
  return manifest.session_ids.includes(event.session_id) && inRange;
}

export function isEventVisible(config: FonsConfig, event: FonsEvent): boolean {
  return !activeTombstones(config).some((manifest) => eventExcludedByManifest(event, manifest));
}

export function excludedEventIds(config: FonsConfig): Set<string> {
  const set = new Set<string>();
  for (const manifest of activeTombstones(config)) {
    for (const id of manifest.event_ids) set.add(id);
  }
  return set;
}

export function excludedPageIds(config: FonsConfig): Set<string> {
  const set = new Set<string>();
  for (const manifest of activeTombstones(config)) {
    for (const id of manifest.page_ids) set.add(id);
  }
  return set;
}

export function filterEvents(config: FonsConfig, events: FonsEvent[]): FonsEvent[] {
  const manifests = activeTombstones(config);
  if (!manifests.length) return events;
  return events.filter(
    (event) => !manifests.some((manifest) => eventExcludedByManifest(event, manifest)),
  );
}

export function eventPayloadRecord(config: FonsConfig, event: FonsEvent): Record<string, unknown> {
  const payload = event.payload;
  if (isBlobRef(payload)) {
    const text = resolveBlob(config, payload);
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { text };
    }
    return { text };
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return { text: payload };
}

export interface VisibleSessionView {
  meta: SessionMeta;
  events: FonsEvent[];
}

export function visibleSessionView(config: FonsConfig, ledger: SessionLedger): VisibleSessionView {
  const events = filterEvents(config, ledger.events);
  const sessionExcluded = events.length !== ledger.events.length;
  const lastSummaryEvent = [...events]
    .reverse()
    .find(
      (event) =>
        (event.type === "checkpoint" || event.type === "session.end") &&
        typeof eventPayloadRecord(config, event).summary === "string",
    );
  const summary = lastSummaryEvent
    ? String(eventPayloadRecord(config, lastSummaryEvent).summary)
    : sessionExcluded
      ? undefined
      : ledger.meta.summary;
  const last = events[events.length - 1];
  const lastEndEvent = [...ledger.events].reverse().find((event) => event.type === "session.end");
  const hideCloseReason = Boolean(
    lastEndEvent && !events.some((event) => event.event_id === lastEndEvent.event_id),
  );
  return {
    meta: {
      ...ledger.meta,
      event_count: events.length,
      last_seq: last?.seq ?? 0,
      last_hash: last?.hash ?? "",
      last_event_at: last?.ts_utc ?? ledger.meta.started_at,
      checkpoints: events.filter((event) => event.type === "checkpoint").length,
      summary,
      ...(hideCloseReason ? { close_reason: undefined } : {}),
    },
    events,
  };
}

export function isPageVisible(config: FonsConfig, page: Page): boolean {
  if (page.status !== "active") return false;
  const manifests = activeTombstones(config);
  if (!manifests.length) return true;
  const pageStart = Date.parse(page.start_ts);
  const pageEnd = Date.parse(page.end_ts);
  const pageCreated = Date.parse(page.created_at);
  return !manifests.some((manifest) => {
    if (manifest.page_ids.includes(page.id)) return true;
    if (page.event_ids.some((id) => manifest.event_ids.includes(id))) return true;
    // A page rebuilt after the manifest was applied was built from filtered
    // events, so only its id/event provenance can be tombstoned. The time
    // overlap fallback exists for stale pages that predate the forget and may
    // otherwise resurface the same interval under an old id.
    const rebuiltAfterManifest =
      Number.isFinite(pageCreated) && pageCreated > Date.parse(manifest.created_at);
    if (rebuiltAfterManifest) return false;
    const sessionMatches = manifest.range_scope === "workspace" || manifest.session_ids.includes(page.session_id);
    return sessionMatches && pageStart <= Date.parse(manifest.to) && pageEnd >= Date.parse(manifest.from);
  });
}

interface CoreMemoryReview {
  schema: 1;
  files: Record<string, { sha256: string; tombstone_ids: string[] }>;
}

export function coreMemoryReviewFile(config: FonsConfig): string {
  return path.join(config.paths.state, "core-memory-review.json");
}

function readCoreMemoryReview(config: FonsConfig): CoreMemoryReview {
  const value = readJson<CoreMemoryReview | null>(coreMemoryReviewFile(config), null);
  if (!value || value.schema !== 1 || !value.files || typeof value.files !== "object") {
    return { schema: 1, files: {} };
  }
  const files: CoreMemoryReview["files"] = {};
  for (const [name, entry] of Object.entries(value.files)) {
    if (
      entry &&
      typeof entry.sha256 === "string" &&
      Array.isArray(entry.tombstone_ids) &&
      entry.tombstone_ids.every((id) => typeof id === "string")
    ) {
      files[name] = { sha256: entry.sha256, tombstone_ids: [...new Set(entry.tombstone_ids)] };
    }
  }
  return { schema: 1, files };
}

export function withAdaptationLock<T>(config: FonsConfig, operation: () => T): T {
  const release = acquireLock(path.join(config.paths.state, "adaptation.json.lock"));
  try {
    return operation();
  } finally {
    release();
  }
}

export function readVisibleCoreMemory(config: FonsConfig): Record<string, string> {
  const active = activeTombstones(config);
  const review = active.length ? readCoreMemoryReview(config) : { schema: 1 as const, files: {} };
  const activeIds = new Set(active.map((manifest) => manifest.id));
  const out: Record<string, string> = {};
  for (const file of listCoreFiles(config)) {
    let content: string;
    try {
      content = fs.readFileSync(path.join(config.paths.core, file), "utf8");
    } catch {
      continue;
    }
    if (active.length) {
      const validation = review.files[file];
      const coversActive = Boolean(
        validation && [...activeIds].every((id) => validation.tombstone_ids.includes(id)),
      );
      if (!validation || validation.sha256 !== sha256(content) || !coversActive) {
        continue;
      }
    }
    out[file] = content;
  }
  return out;
}

export function markCoreMemoryValidated(config: FonsConfig, file: string, content: string): void {
  const release = acquireLock(`${coreMemoryReviewFile(config)}.lock`);
  try {
    const review = readCoreMemoryReview(config);
    review.files[file] = {
      sha256: sha256(content),
      tombstone_ids: activeTombstones(config).map((manifest) => manifest.id),
    };
    atomicWriteJson(coreMemoryReviewFile(config), review);
  } finally {
    release();
  }
}

export function markCoreMemoryInvalidated(config: FonsConfig, file: string): void {
  const release = acquireLock(`${coreMemoryReviewFile(config)}.lock`);
  try {
    const review = readCoreMemoryReview(config);
    if (!review.files[file]) return;
    delete review.files[file];
    atomicWriteJson(coreMemoryReviewFile(config), review);
  } finally {
    release();
  }
}

export function tombstoneSummary(config: FonsConfig): Record<string, unknown> {
  const manifests = listTombstones(config);
  return {
    total: manifests.length,
    applied: manifests.filter((t) => t.status === "applied").length,
    restored: manifests.filter((t) => t.status === "restored").length,
    latest: manifests[0]?.id,
  };
}
