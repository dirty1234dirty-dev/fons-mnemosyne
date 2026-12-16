import type { FonsConfig, Page, WorkType } from "./types.js";
import { loadAllPages } from "./pages.js";
import { listSessions, maybeGetVerifiedSessionReadOnly } from "./sessions.js";
import { filterEvents, isPageVisible } from "./visibility.js";
import { clip, formatLocal, unique } from "./util.js";
import { isSegmentCompactionPayload } from "./segment.js";
import {
  inferPageWorkTypes,
  pageMatchesWorkTypes,
  parseWorkTypeFilter,
  workTypeLabel,
} from "./worktypes.js";

export type CatalogGranularity = "hour" | "day" | "week" | "month";

export interface CatalogOptions {
  from?: string;
  to?: string;
  sessionId?: string;
  workType?: string | readonly string[];
  granularity?: CatalogGranularity;
  limit?: number;
  ensurePages?: boolean;
  query?: string;
}

export interface CatalogEntry {
  page_id: string;
  session_id: string;
  session_title?: string;
  bucket: string;
  title: string;
  summary: string;
  work_type: WorkType;
  work_types: WorkType[];
  start_ts: string;
  end_ts: string;
  tokens: number;
  importance: number;
  event_count: number;
  event_ids: string[];
  files: string[];
  key_points: string[];
}

export interface CatalogWorkTypeSummary {
  work_type: WorkType;
  label: string;
  pages: number;
  events: number;
  tokens: number;
}

export interface CatalogBucket {
  key: string;
  label: string;
  start_ts: string;
  end_ts: string;
  pages: number;
  events: number;
  tokens: number;
  work_types: CatalogWorkTypeSummary[];
  entries: CatalogEntry[];
}

export interface CatalogResult {
  schema: 1;
  generated_at: string;
  source_of_truth: "ledger";
  granularity: CatalogGranularity;
  from?: string;
  to?: string;
  filters: {
    session_id?: string;
    work_types?: WorkType[];
    query?: string;
  };
  total_pages: number;
  returned_pages: number;
  total_events: number;
  total_tokens: number;
  truncated: boolean;
  work_types: CatalogWorkTypeSummary[];
  buckets: CatalogBucket[];
  warnings: string[];
}

interface MutableBucket {
  key: string;
  label: string;
  start_ts: string;
  end_ts: string;
  pages: number;
  events: number;
  tokens: number;
  workTypes: Map<WorkType, CatalogWorkTypeSummary>;
  entries: CatalogEntry[];
}

const GRANULARITIES: CatalogGranularity[] = ["hour", "day", "week", "month"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function catalogBucket(
  ts: string,
  granularity: CatalogGranularity,
): { key: string; label: string; start: Date; end: Date } {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    const now = new Date(0);
    return { key: "invalid", label: "Invalid timestamp", start: now, end: now };
  }
  if (granularity === "hour") {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours());
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    return {
      key: `${localDate(start)}T${pad(start.getHours())}`,
      label: `${localDate(start)} ${pad(start.getHours())}:00`,
      start,
      end,
    };
  }
  if (granularity === "week") {
    const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    const mondayOffset = (noon.getDay() + 6) % 7;
    const start = new Date(noon.getFullYear(), noon.getMonth(), noon.getDate() - mondayOffset);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    return { key: localDate(start), label: `Week of ${localDate(start)}`, start, end };
  }
  if (granularity === "month") {
    const start = new Date(date.getFullYear(), date.getMonth(), 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    return {
      key: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`,
      label: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`,
      start,
      end,
    };
  }
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  return { key: localDate(start), label: localDate(start), start, end };
}

function parseBound(value: string | undefined, label: string): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${label} timestamp`);
  return parsed;
}

function summaryFor(
  map: Map<WorkType, CatalogWorkTypeSummary>,
  type: WorkType,
): CatalogWorkTypeSummary {
  let summary = map.get(type);
  if (!summary) {
    summary = { work_type: type, label: workTypeLabel(type), pages: 0, events: 0, tokens: 0 };
    map.set(type, summary);
  }
  return summary;
}

function queryTokens(query: string | undefined): string[] {
  if (!query?.trim()) return [];
  return unique(
    query
      .toLowerCase()
      .split(/[\s,;，、]+/)
      .map((token) => token.trim())
      .filter((token) => token.length > 0),
  );
}

function pageHaystack(page: Page): string {
  return `${page.title}\n${page.summary}\n${page.key_points.map((point) => point.text).join("\n")}\n${page.files.join("\n")}\n${page.text.slice(0, 6000)}`.toLowerCase();
}

function toEntry(
  page: Page,
  bucket: string,
  sessionTitles: Map<string, string>,
): CatalogEntry {
  const workTypes = inferPageWorkTypes(page);
  return {
    page_id: page.id,
    session_id: page.session_id,
    session_title: sessionTitles.get(page.session_id),
    bucket,
    title: clip(page.title, 240),
    summary: clip(page.summary, 320),
    work_type: workTypes[0] ?? "general",
    work_types: workTypes,
    start_ts: page.start_ts,
    end_ts: page.end_ts,
    tokens: page.tokens,
    importance: page.importance,
    event_count: page.event_ids.length,
    event_ids: page.event_ids.slice(0, 8),
    files: unique(page.files).slice(0, 8),
    key_points: page.key_points.slice(0, 3).map((point) => clip(point.text, 220)),
  };
}

export function buildCatalog(
  config: FonsConfig,
  options: CatalogOptions = {},
): CatalogResult {
  const granularity = options.granularity ?? "day";
  if (!GRANULARITIES.includes(granularity)) {
    throw new Error(`granularity must be one of: ${GRANULARITIES.join(", ")}`);
  }
  const requestedLimit = options.limit ?? 200;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Catalog limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  const fromMs = parseBound(options.from, "from");
  const toMs = parseBound(options.to, "to");
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("Catalog time range is reversed");
  }
  const workTypes = parseWorkTypeFilter(options.workType);
  const tokens = queryTokens(options.query);

  const pages = loadAllPages(config, {
    ensure: options.ensurePages ?? false,
    sessionId: options.sessionId,
  }).filter((page) => {
    if (!isPageVisible(config, page)) return false;
    if (!pageMatchesWorkTypes(page, workTypes)) return false;
    if (fromMs !== undefined && Date.parse(page.end_ts) < fromMs) return false;
    if (toMs !== undefined && Date.parse(page.end_ts) > toMs) return false;
    if (tokens.length) {
      const haystack = pageHaystack(page);
      if (!tokens.every((token) => haystack.includes(token))) return false;
    }
    return true;
  });

  const sessionTitles = new Map(
    listSessions(config).map((session) => [session.id, session.title]),
  );
  const buckets = new Map<string, MutableBucket>();
  const totals = new Map<WorkType, CatalogWorkTypeSummary>();
  let totalEvents = 0;
  let totalTokens = 0;

  for (const page of pages) {
    const bucketInfo = catalogBucket(page.end_ts, granularity);
    let bucket = buckets.get(bucketInfo.key);
    if (!bucket) {
      bucket = {
        key: bucketInfo.key,
        label: bucketInfo.label,
        start_ts: bucketInfo.start.toISOString(),
        end_ts: bucketInfo.end.toISOString(),
        pages: 0,
        events: 0,
        tokens: 0,
        workTypes: new Map(),
        entries: [],
      };
      buckets.set(bucketInfo.key, bucket);
    }
    const entry = toEntry(page, bucketInfo.key, sessionTitles);
    bucket.entries.push(entry);
    bucket.pages++;
    bucket.events += entry.event_count;
    bucket.tokens += page.tokens;
    totalEvents += entry.event_count;
    totalTokens += page.tokens;
    for (const type of entry.work_types) {
      const bucketSummary = summaryFor(bucket.workTypes, type);
      bucketSummary.pages++;
      bucketSummary.events += entry.event_count;
      bucketSummary.tokens += page.tokens;
      const totalSummary = summaryFor(totals, type);
      totalSummary.pages++;
      totalSummary.events += entry.event_count;
      totalSummary.tokens += page.tokens;
    }
  }

  const ordered = [...buckets.values()].sort((left, right) => right.key.localeCompare(left.key));
  let remaining = limit;
  let returned = 0;
  for (const bucket of ordered) {
    bucket.entries.sort((left, right) => Date.parse(right.end_ts) - Date.parse(left.end_ts));
    const take = Math.max(0, Math.min(remaining, bucket.entries.length));
    bucket.entries = bucket.entries.slice(0, take);
    remaining -= take;
    returned += take;
  }

  const warnings: string[] = [];
  if (!(options.ensurePages ?? false) && pages.length === 0) {
    warnings.push(
      "No fresh page cache was available. Build pages (page build / checkpoint) or pass ensurePages=true for a catalog that also materializes derived pages.",
    );
  }

  return {
    schema: 1,
    generated_at: new Date().toISOString(),
    source_of_truth: "ledger",
    granularity,
    from: options.from,
    to: options.to,
    filters: {
      session_id: options.sessionId,
      work_types: workTypes,
      query: options.query?.trim() || undefined,
    },
    total_pages: pages.length,
    returned_pages: returned,
    total_events: totalEvents,
    total_tokens: totalTokens,
    truncated: returned < pages.length,
    work_types: [...totals.values()].sort(
      (left, right) => right.pages - left.pages || left.work_type.localeCompare(right.work_type),
    ),
    buckets: ordered.map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      start_ts: bucket.start_ts,
      end_ts: bucket.end_ts,
      pages: bucket.pages,
      events: bucket.events,
      tokens: bucket.tokens,
      work_types: [...bucket.workTypes.values()].sort(
        (left, right) => right.pages - left.pages || left.work_type.localeCompare(right.work_type),
      ),
      entries: bucket.entries,
    })),
    warnings,
  };
}

export interface CatalogCompactionEntry {
  event_id: string;
  session_id: string;
  ts_utc: string;
  trigger?: string;
  proactive_reason?: string;
  from_work_type?: WorkType;
  to_work_type?: WorkType;
  event_count?: number;
  tokens_before?: number;
  tokens_after?: number;
  summary?: string;
}

/**
 * Read-only view of automatic segment compactions (work-type switches and
 * proactive size thresholds). Useful when page caches are absent: the
 * compressed segment summaries already exist in the ledger and point back to
 * the original event IDs.
 */
export function listSegmentCompactions(
  config: FonsConfig,
  options: {
    sessionId?: string;
    limit?: number;
    from?: string;
    to?: string;
    workType?: string | readonly string[];
  } = {},
): CatalogCompactionEntry[] {
  const requestedLimit = options.limit ?? 50;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Compaction limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  const fromMs = parseBound(options.from, "from");
  const toMs = parseBound(options.to, "to");
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("Compaction time range is reversed");
  }
  const workTypes = parseWorkTypeFilter(options.workType);
  const sessions = options.sessionId
    ? listSessions(config).filter((session) => session.id === options.sessionId)
    : listSessions(config);
  const entries: CatalogCompactionEntry[] = [];
  for (const session of sessions) {
    const ledger = maybeGetVerifiedSessionReadOnly(config, session.id, { checkMeta: false });
    if (!ledger) continue;
    for (const event of filterEvents(config, ledger.events)) {
      if (event.type !== "compaction") continue;
      const payload = event.payload as Record<string, unknown> | undefined;
      if (!isSegmentCompactionPayload(payload) || !payload) {
        continue;
      }
      if (fromMs !== undefined && Date.parse(event.ts_utc) < fromMs) continue;
      if (toMs !== undefined && Date.parse(event.ts_utc) > toMs) continue;
      const fromWorkType = typeof payload.from_work_type === "string"
        ? (payload.from_work_type as WorkType)
        : undefined;
      const toWorkType = typeof payload.to_work_type === "string"
        ? (payload.to_work_type as WorkType)
        : undefined;
      if (
        workTypes?.length &&
        !workTypes.some((type) => type === fromWorkType || type === toWorkType)
      ) {
        continue;
      }
      entries.push({
        event_id: event.event_id,
        session_id: event.session_id,
        ts_utc: event.ts_utc,
        trigger:
          typeof payload.trigger === "string"
            ? payload.trigger
            : typeof payload.reason === "string"
              ? payload.reason
              : undefined,
        proactive_reason:
          typeof payload.proactive_reason === "string" ? payload.proactive_reason : undefined,
        from_work_type: fromWorkType,
        to_work_type: toWorkType,
        event_count: typeof payload.event_count === "number" ? payload.event_count : undefined,
        tokens_before: typeof payload.tokens_before === "number" ? payload.tokens_before : undefined,
        tokens_after: typeof payload.tokens_after === "number" ? payload.tokens_after : undefined,
        summary: typeof payload.summary === "string" ? payload.summary : undefined,
      });
    }
  }
  return entries
    .sort((left, right) => Date.parse(right.ts_utc) - Date.parse(left.ts_utc))
    .slice(0, limit);
}

export function formatCatalogEntry(entry: CatalogEntry): string {
  return `${formatLocal(entry.start_ts)} · ${workTypeLabel(entry.work_type)} · ${entry.title} · ${entry.page_id} · ${entry.event_count} events · ${entry.tokens} tokens`;
}
