import type { DocumentHit, DocumentRecord } from "./documents.js";
import type {
  EvidenceConflict,
  EvidenceItem,
  EvidenceBundle,
  RetiredClaim,
  RetiredValueScope,
} from "./evidence.js";
import type { GraphBundle, GraphEdge, GraphNode } from "./graph.js";
import type { ProfileBundle } from "./profile.js";
import type {
  ContextBundle,
  FonsConfig,
  FonsEvent,
  Page,
  PageKeyPoint,
  SearchHit,
  SessionMeta,
  WorkType,
} from "./types.js";
import {
  cosineSimilarity,
  normalizeEmbedding,
  type EmbeddingProvider,
} from "./adapters.js";
import { isEmptyAdaptationCore } from "./config.js";
import { latestDocuments, searchDocuments } from "./documents.js";
import { buildEvidenceBundle } from "./evidence.js";
import { buildGraph } from "./graph.js";
import { loadAllPages } from "./pages.js";
import { buildProfile } from "./profile.js";
import { buildContext, getCoreMemory, searchEvents, searchPages } from "./search.js";
import {
  getCurrentSession,
  listSessions,
  maybeGetVerifiedSessionReadOnly,
} from "./sessions.js";
import { clip, defangToolMarkupDeep, estimateTokens, truncate, unique } from "./util.js";
import {
  eventPayloadRecord,
  filterEvents,
  isPageVisible,
  visibleSessionView,
} from "./visibility.js";
import { isBlobRef, resolveBlob } from "./blob.js";
import { isSegmentCompactionPayload } from "./segment.js";
import {
  WORK_TYPES,
  eventMatchesWorkTypes,
  pageMatchesWorkTypes,
  parseWorkTypeFilter,
  workTypeLabel,
} from "./worktypes.js";

export interface HybridMemoryOptions {
  budget?: number;
  query?: string;
  sessionId?: string;
  from?: string;
  to?: string;
  ensurePages?: boolean;
  limit?: number;
  workType?: string | readonly string[];
  embeddingProvider?: EmbeddingProvider;
}

export interface WorkingMemoryPoint {
  kind: "decision" | "todo" | "question";
  text: string;
  page_ids: string[];
  event_ids: string[];
}

export interface HybridWorkingMemory {
  core_files: Record<string, string>;
  active_session?: {
    id: string;
    title: string;
    status: SessionMeta["status"];
    summary?: string;
    last_event_at: string;
  };
  decisions: WorkingMemoryPoint[];
  open_loops: WorkingMemoryPoint[];
}

export interface CompressedMemoryPoint {
  kind: PageKeyPoint["kind"];
  text: string;
  event_ids: string[];
  priority: number;
}

export interface CompressedMemoryPage {
  page_id: string;
  session_id: string;
  title: string;
  summary?: string;
  key_points: CompressedMemoryPoint[];
  event_ids: string[];
  files: string[];
  original_tokens: number;
  compressed_tokens: number;
  omitted_key_points: number;
}

export interface HybridEpisodicMemory {
  pages: CompressedMemoryPage[];
}

interface ScoreComponents {
  bm25: number;
  graph: number;
  evidence: number;
  cosine?: number;
}

export type HybridPageHit = SearchHit & ScoreComponents & { score: number };
export type HybridEventHit = SearchHit & ScoreComponents & { score: number };
export type HybridDocumentHit = DocumentHit & ScoreComponents & { score: number };

export interface HybridArchivalMemory {
  pages: HybridPageHit[];
  events: HybridEventHit[];
  documents: HybridDocumentHit[];
}

export interface HybridGraphMemory {
  seeds: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  node_counts: Record<string, number>;
  edge_counts: Record<string, number>;
  workspace_stats: { nodes: number; edges: number; kinds: string[] };
}

export interface HybridEvidenceMemory {
  query: string;
  evidence: EvidenceItem[];
  conflicts: EvidenceConflict[];
  retired_values: string[];
  retired_value_scopes: RetiredValueScope[];
  retired_claims: RetiredClaim[];
  partially_retired_event_ids: string[];
  retrieved_event_ids: string[];
  citations: string[];
  warnings: string[];
}

export interface HybridTranscriptEvent {
  event_id: string;
  session_id: string;
  ts_utc: string;
  type: string;
  text: string;
}

export interface HybridRecentTranscript {
  session_id?: string;
  events: HybridTranscriptEvent[];
}

export interface HybridMemorySections {
  working: HybridWorkingMemory;
  episodic: HybridEpisodicMemory;
  archival: HybridArchivalMemory;
  graph: HybridGraphMemory;
  evidence: HybridEvidenceMemory;
  recent_transcript: HybridRecentTranscript;
}

export interface HybridCompressionStats {
  strategy: "priority-extractive";
  original_tokens: number;
  compressed_tokens: number;
}

export interface HybridRetrievalStats {
  bm25: true;
  graph: true;
  cosine: boolean;
  rerank: "bm25+graph+evidence" | "bm25+graph+evidence+cosine";
}

export interface HybridMemoryBundle {
  schema: 1;
  generated_at: string;
  source_of_truth: "ledger";
  query: string;
  budget: number;
  markdown: string;
  tokens: number;
  citations: string[];
  page_ids: string[];
  event_ids: string[];
  document_ids: string[];
  graph_node_ids: string[];
  omitted_page_ids: string[];
  compression: HybridCompressionStats;
  retrieval: HybridRetrievalStats;
  warnings: string[];
  sections: HybridMemorySections;
}

export interface ConsolidationOptions {
  query?: string;
  sessionId?: string;
  from?: string;
  to?: string;
  ensurePages?: boolean;
  limit?: number;
  workType?: string | readonly string[];
}

export interface ConsolidatedSource {
  page_id: string;
  event_ids: string[];
}

export interface ConsolidatedKeyPoint {
  kind: PageKeyPoint["kind"];
  text: string;
  priority: number;
  page_ids: string[];
  event_ids: string[];
  sources: ConsolidatedSource[];
}

export interface ConsolidationProvenance {
  event_id: string;
  text: string;
  page_ids: string[];
}

export interface ConsolidationUpdateCandidate {
  topic: string;
  files: string[];
  reason: "explicit-update";
  current: ConsolidationProvenance;
  historical: ConsolidationProvenance[];
}

export interface ConsolidationReport {
  schema: 1;
  generated_at: string;
  source_of_truth: "ledger";
  writes_ledger: false;
  rebuildable: true;
  strategy: "deterministic-key-point-merge";
  pages_scanned: number;
  merged_points: ConsolidatedKeyPoint[];
  update_candidates: ConsolidationUpdateCandidate[];
  citations: string[];
  page_ids: string[];
  event_ids: string[];
  warnings: string[];
  markdown: string;
  tokens: number;
}

interface NormalizedOptions {
  budget: number;
  limit: number;
  candidateLimit: number;
  sessionId?: string;
  fromMs?: number;
  toMs?: number;
  ensurePages: boolean;
  workTypes?: WorkType[];
}

interface CollectedLocal {
  query: string;
  workspaceRoot: string;
  options: NormalizedOptions;
  pages: Page[];
  documents: DocumentRecord[];
  profile: ProfileBundle;
  context: ContextBundle;
  core: Record<string, string>;
  pageHits: SearchHit[];
  eventHits: SearchHit[];
  documentHits: DocumentHit[];
  graph: GraphBundle;
  graphSummary: { nodes: number; edges: number; kinds: string[] };
  evidence: EvidenceBundle;
  activeSession?: SessionMeta;
  transcript: HybridTranscriptEvent[];
}

interface ExpandedGraph {
  seeds: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  workspaceStats: { nodes: number; edges: number; kinds: string[] };
}

interface RenderedBlock<T> {
  value: T;
  markdown: string;
}

interface RenderedSection<T> {
  section: T;
  markdown: string;
  tokens: number;
}

type WorkingBlock =
  | { kind: "decision"; point: WorkingMemoryPoint }
  | { kind: "loop"; point: WorkingMemoryPoint }
  | { kind: "session"; session: SessionMeta }
  | { kind: "core"; name: string; content: string };

type ArchivalBlock =
  | { kind: "page"; hit: HybridPageHit }
  | { kind: "event"; hit: HybridEventHit }
  | { kind: "document"; hit: HybridDocumentHit };

type GraphBlock =
  | { kind: "node"; node: GraphNode }
  | { kind: "edge"; edge: GraphEdge };

type EvidenceBlock =
  | { kind: "conflict"; conflict: EvidenceConflict }
  | { kind: "retired"; retired: true }
  | { kind: "item"; item: EvidenceItem };

const SECTION_TITLES = {
  working: "Working memory",
  episodic: "Episodic memory",
  archival: "Archival memory",
  graph: "Graph provenance",
  evidence: "Evidence",
  recent_transcript: "Recent transcript",
} as const;

function parseBound(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${label} timestamp`);
  return parsed;
}

function normalizeOptions(options: HybridMemoryOptions): NormalizedOptions {
  const budget = options.budget ?? 3000;
  if (!Number.isFinite(budget) || budget < 0) {
    throw new Error("Hybrid memory budget must be a non-negative finite number");
  }
  const requestedLimit = options.limit ?? 8;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Hybrid memory limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  const fromMs = parseBound(options.from, "from");
  const toMs = parseBound(options.to, "to");
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("Hybrid memory time range is reversed");
  }
  return {
    budget: Math.floor(budget),
    limit,
    candidateLimit: Math.min(200, Math.max(24, limit * 4)),
    sessionId: options.sessionId,
    fromMs,
    toMs,
    ensurePages: options.ensurePages ?? true,
    workTypes: parseWorkTypeFilter(options.workType),
  };
}

function resolveQuery(query: string, options: HybridMemoryOptions): string {
  return (query.trim() ? query : options.query ?? "").trim();
}

function pageInRange(page: Page, options: NormalizedOptions): boolean {
  if (options.sessionId && page.session_id !== options.sessionId) return false;
  if (!pageMatchesWorkTypes(page, options.workTypes)) return false;
  if (options.fromMs !== undefined && Date.parse(page.end_ts) < options.fromMs) return false;
  if (options.toMs !== undefined && Date.parse(page.end_ts) > options.toMs) return false;
  return true;
}

function documentInRange(document: DocumentRecord, options: NormalizedOptions): boolean {
  if (options.sessionId && document.session_id !== options.sessionId) return false;
  if (options.fromMs !== undefined && Date.parse(document.ts_utc) < options.fromMs) return false;
  if (options.toMs !== undefined && Date.parse(document.ts_utc) > options.toMs) return false;
  return true;
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))].sort((a, b) => a.localeCompare(b));
}

function formatIds(values: string[], max = 8): string {
  const ids = sortedUnique(values);
  if (!ids.length) return "ledger";
  return `${ids.slice(0, max).join(", ")}${ids.length > max ? ", …" : ""}`;
}

function fitTokens(text: string, budget: number): string {
  if (budget <= 0) return "";
  if (estimateTokens(text) <= budget) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

function takeBlocks<T>(blocks: RenderedBlock<T>[], budget: number): {
  selected: RenderedBlock<T>[];
  markdown: string;
  tokens: number;
} {
  const selected: RenderedBlock<T>[] = [];
  let used = 0;
  for (const block of blocks) {
    const separator = selected.length ? "\n\n" : "";
    const cost = estimateTokens(`${separator}${block.markdown}`);
    if (used + cost > budget) continue;
    selected.push(block);
    used += cost;
  }
  const markdown = selected.map((block) => block.markdown).join("\n\n");
  return { selected, markdown, tokens: estimateTokens(markdown) };
}

function pointPriority(kind: PageKeyPoint["kind"], cited: Set<string> = new Set()): number {
  switch (kind) {
    case "decision":
      return 100;
    case "todo":
    case "question":
      return 90;
    case "error":
      return 80;
    case "file":
      return 70;
    case "fact":
      return cited.size ? 65 : 40;
    case "command":
      return 50;
    default:
      return cited.size ? 55 : 20;
  }
}

function episodicOriginalTokens(page: Page): number {
  return estimateTokens([
    page.title,
    page.summary,
    page.text,
    ...page.key_points.map((point) => `[${point.kind}] ${point.text} (sources: ${point.event_ids.join(", ")})`),
    ...page.files.map((file) => `File: ${file}`),
    ...page.open_loops.map((loop) => `Open loop: ${loop}`),
    `Source events: ${page.event_ids.join(", ")}`,
  ].join("\n"));
}

function visibleSessionMeta(config: FonsConfig, sessionId: string): SessionMeta | undefined {
  const ledger = maybeGetVerifiedSessionReadOnly(config, sessionId, { checkMeta: false });
  return ledger ? visibleSessionView(config, ledger).meta : undefined;
}

function resolveActiveSession(config: FonsConfig, sessionId?: string): SessionMeta | undefined {
  if (sessionId) return visibleSessionMeta(config, sessionId);
  const current = getCurrentSession(config);
  if (current) return current;
  const latest = listSessions(config)[0];
  return latest ? visibleSessionMeta(config, latest.id) : undefined;
}

function valueText(config: FonsConfig, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function transcriptText(config: FonsConfig, event: FonsEvent): string {
  const payload = eventPayloadRecord(config, event);
  const parts: string[] = [];
  const add = (label: string, value: unknown) => {
    const text = valueText(config, value).trim();
    if (text) parts.push(label ? `${label}: ${text}` : text);
  };
  if (event.type === "user.message" || event.type === "assistant.message") add("", payload.text);
  else if (event.type === "checkpoint") {
    add("", payload.note);
    add("summary", payload.summary);
  } else if (event.type === "file.edit" || event.type === "file.changed") {
    add("file", payload.path);
    add("", payload.diff);
  } else if (event.type === "error" || event.type === "tool.error") {
    add("", payload.message ?? payload.error);
  } else if (event.type === "tool.call" || event.type === "tool.result") {
    add("tool", payload.tool);
    add("", payload.input ?? payload.output);
  } else if (event.type === "document.ingest") add("document", payload.name);
  else if (event.type === "compaction") {
    add("", payload.summary ?? payload.reason);
    add("events", payload.event_count);
    if (payload.tokens_before !== undefined && payload.tokens_after !== undefined) {
      add("tokens", `${payload.tokens_before} → ${payload.tokens_after}`);
    }
    if (
      typeof payload.from_work_type === "string" &&
      typeof payload.to_work_type === "string" &&
      payload.from_work_type !== payload.to_work_type
    ) {
      add("transition", `${payload.from_work_type} → ${payload.to_work_type}`);
    } else if (typeof payload.to_work_type === "string") {
      add("work_type", payload.to_work_type);
    }
    if (typeof payload.trigger === "string") add("trigger", payload.trigger);
  } else {
    for (const key of ["text", "note", "message", "summary", "path", "tool", "output", "content"]) {
      add(key === "text" || key === "note" || key === "message" ? "" : key, payload[key]);
    }
  }
  return clip(parts.join(" · "), 800);
}

function loadTranscript(
  config: FonsConfig,
  session: SessionMeta | undefined,
  contextEventIds: string[],
  options: NormalizedOptions,
): HybridTranscriptEvent[] {
  if (!session) return [];
  const ledger = maybeGetVerifiedSessionReadOnly(config, session.id, { checkMeta: false });
  if (!ledger) return [];
  const events = filterEvents(config, ledger.events).filter((event) => {
    if (event.type === "heartbeat" || event.type === "session.start") return false;
    const ts = Date.parse(event.ts_utc);
    if (options.fromMs !== undefined && ts < options.fromMs) return false;
    if (options.toMs !== undefined && ts > options.toMs) return false;
    if (!transcriptEventMatches(config, event, options.workTypes)) return false;
    return true;
  });
  const switchEvent = [...events].reverse().find((event) => {
    if (event.type !== "compaction") return false;
    return isSegmentCompactionPayload(eventPayloadRecord(config, event));
  });
  const cutoff = switchEvent ? segmentCompactionToSeq(config, switchEvent) : undefined;
  const after =
    cutoff === undefined
      ? []
      : events.filter(
          (event) => event.seq > cutoff && event.event_id !== switchEvent?.event_id,
        );
  const base = switchEvent ? after : events;
  const compressed = switchEvent ? [switchEvent] : [];
  const contextIds = new Set(contextEventIds);
  const contextual = contextIds.size ? base.filter((event) => contextIds.has(event.event_id)) : [];
  const selected = (contextual.length ? contextual : base).slice(-Math.max(4, options.limit));
  return [...compressed, ...selected].map((event) => ({
    event_id: event.event_id,
    session_id: event.session_id,
    ts_utc: event.ts_utc,
    type: event.type,
    text: transcriptText(config, event),
  }));
}

function segmentCompactionToSeq(config: FonsConfig, event: FonsEvent): number | undefined {
  const value = eventPayloadRecord(config, event).to_seq;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function transcriptEventMatches(
  config: FonsConfig,
  event: FonsEvent,
  filter: WorkType[] | undefined,
): boolean {
  if (!filter?.length) return true;
  if (event.type === "compaction") {
    const payload = eventPayloadRecord(config, event);
    const explicit = [payload.from_work_type, payload.to_work_type, payload.work_type]
      .filter(
        (value): value is WorkType =>
          typeof value === "string" && WORK_TYPES.includes(value as WorkType),
      );
    if (explicit.length) return explicit.some((type) => filter.includes(type));
  }
  return eventMatchesWorkTypes(transcriptText(config, event), filter);
}

function collectLocal(config: FonsConfig, query: string, options: NormalizedOptions): CollectedLocal {
  const pages = loadAllPages(config, {
    ensure: options.ensurePages,
    sessionId: options.sessionId,
  }).filter((page) => isPageVisible(config, page) && pageInRange(page, options));
  const profile = buildProfile(config, { ensure: options.ensurePages });
  const core = getCoreMemory(config);
  const adaptation = core["adaptation.md"];
  if (adaptation !== undefined && isEmptyAdaptationCore(adaptation)) delete core["adaptation.md"];
  const context = buildContext(config, query, {
    budget: Math.max(256, Math.min(1024, options.budget)),
    sessionId: options.sessionId,
    from: options.fromMs === undefined ? undefined : new Date(options.fromMs).toISOString(),
    to: options.toMs === undefined ? undefined : new Date(options.toMs).toISOString(),
    ensurePages: options.ensurePages,
    workType: options.workTypes,
  });
  const pageHits = searchPages(config, query, {
    limit: options.candidateLimit,
    fromMs: options.fromMs,
    toMs: options.toMs,
    sessionId: options.sessionId,
    ensure: options.ensurePages,
    workType: options.workTypes,
  });
  const eventHits = searchEvents(config, query, {
    limit: options.candidateLimit,
    fromMs: options.fromMs,
    toMs: options.toMs,
    sessionId: options.sessionId,
    workType: options.workTypes,
  });
  const documentHits = searchDocuments(config, query, {
    limit: options.candidateLimit,
    fromMs: options.fromMs,
    toMs: options.toMs,
  }).filter((hit) => !options.sessionId || hit.session_id === options.sessionId);
  const documents = latestDocuments(config).filter((document) => documentInRange(document, options));
  const graph = buildGraph(config, {
    limit: Math.max(200, options.candidateLimit * 10),
    edgeLimit: Math.max(800, options.candidateLimit * 40),
    ensure: options.ensurePages,
  });
  const graphSummary = {
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    kinds: unique(graph.nodes.map((node) => node.kind)).sort(),
  };
  const activeSession = resolveActiveSession(config, options.sessionId);
  const transcript = loadTranscript(config, activeSession, context.event_ids, options);
  const evidenceQuery = query || [
    ...pages.slice(0, 5).flatMap((page) => [
      page.title,
      page.summary,
      ...page.key_points.slice(0, 4).map((point) => point.text),
    ]),
  ].join(" ").slice(0, 1200);
  const evidence = buildEvidenceBundle(config, evidenceQuery, {
    budget: Math.max(128, Math.min(1200, Math.floor(options.budget * 0.25))),
    limit: Math.max(options.limit, 12),
    sessionId: options.sessionId,
    from: options.fromMs === undefined ? undefined : new Date(options.fromMs).toISOString(),
    to: options.toMs === undefined ? undefined : new Date(options.toMs).toISOString(),
    includeConflicts: true,
  });
  return {
    query,
    workspaceRoot: config.workspaceRoot,
    options,
    pages,
    documents,
    profile,
    context,
    core,
    pageHits,
    eventHits,
    documentHits,
    graph,
    graphSummary,
    evidence,
    activeSession,
    transcript,
  };
}

function mergeWorkingPoints(collected: CollectedLocal): WorkingMemoryPoint[] {
  const merged = new Map<string, WorkingMemoryPoint>();
  const add = (
    kind: WorkingMemoryPoint["kind"],
    text: string,
    pageId: string,
    eventIds: string[],
  ) => {
    const key = `${kind}\u0000${text.replace(/\s+/g, " ").trim().toLowerCase()}`;
    const existing = merged.get(key);
    if (existing) {
      existing.page_ids = sortedUnique([...existing.page_ids, pageId]);
      existing.event_ids = sortedUnique([...existing.event_ids, ...eventIds]);
    } else {
      merged.set(key, { kind, text, page_ids: [pageId], event_ids: sortedUnique(eventIds) });
    }
  };
  for (const page of collected.pages) {
    for (const point of page.key_points) {
      if (point.kind === "decision" || point.kind === "todo" || point.kind === "question") {
        add(point.kind, point.text, page.id, point.event_ids);
      }
    }
  }
  const pageById = new Map(collected.pages.map((page) => [page.id, page]));
  for (const decision of collected.profile.dynamic.decisions) {
    if (pageById.has(decision.page_id)) add("decision", decision.text, decision.page_id, decision.event_ids);
  }
  for (const loop of collected.profile.dynamic.open_loops) {
    const page = pageById.get(loop.page_id);
    if (!page) continue;
    const match = page.key_points.find(
      (point) => point.text === loop.text && (point.kind === "todo" || point.kind === "question"),
    );
    add(match?.kind === "question" ? "question" : "todo", loop.text, loop.page_id, loop.event_ids);
  }
  return [...merged.values()].sort((left, right) => {
    const priority = pointPriority(right.kind) - pointPriority(left.kind);
    return priority || left.text.localeCompare(right.text) || left.page_ids[0].localeCompare(right.page_ids[0]);
  });
}

function renderWorking(collected: CollectedLocal, budget: number): RenderedSection<HybridWorkingMemory> {
  const points = mergeWorkingPoints(collected);
  const decisions = points.filter((point) => point.kind === "decision").slice(0, 20);
  const loops = points.filter((point) => point.kind !== "decision").slice(0, 20);
  const blocks: RenderedBlock<WorkingBlock>[] = [];
  for (const point of decisions) {
    blocks.push({
      value: { kind: "decision", point },
      markdown: `- Decision: ${clip(point.text, 500)} (pages: ${formatIds(point.page_ids)}; sources: ${formatIds(point.event_ids)})`,
    });
  }
  for (const point of loops) {
    blocks.push({
      value: { kind: "loop", point },
      markdown: `- Open loop [${point.kind}]: ${clip(point.text, 500)} (pages: ${formatIds(point.page_ids)}; sources: ${formatIds(point.event_ids)})`,
    });
  }
  if (collected.activeSession) {
    const session = collected.activeSession;
    blocks.push({
      value: { kind: "session", session },
      markdown: [
        `- Active session: \`${session.id}\` · ${session.status} · ${clip(session.title, 160)}`,
        session.summary ? `- Summary: ${clip(session.summary, 500)}` : "",
      ].filter(Boolean).join("\n"),
    });
  }
  for (const name of Object.keys(collected.core).sort()) {
    const content = truncate(collected.core[name].replace(/\r/g, "").trim(), 2400, "").trim();
    if (!content) continue;
    blocks.push({ value: { kind: "core", name, content }, markdown: `### ${name}\n\n${content}` });
  }
  const rendered = takeBlocks(blocks, budget);
  const section: HybridWorkingMemory = { core_files: {}, decisions: [], open_loops: [] };
  for (const block of rendered.selected) {
    if (block.value.kind === "decision") section.decisions.push(block.value.point);
    else if (block.value.kind === "loop") section.open_loops.push(block.value.point);
    else if (block.value.kind === "session") {
      const session = block.value.session;
      section.active_session = {
        id: session.id,
        title: session.title,
        status: session.status,
        summary: session.summary,
        last_event_at: session.last_event_at,
      };
    } else section.core_files[block.value.name] = block.value.content;
  }
  return { section, markdown: rendered.markdown, tokens: rendered.tokens };
}

function renderEpisodic(collected: CollectedLocal, budget: number): {
  rendered: RenderedSection<HybridEpisodicMemory>;
  omittedPageIds: string[];
  compression: HybridCompressionStats;
} {
  const pagePool = new Map<string, Page>();
  for (const hit of collected.pageHits) if (hit.page) pagePool.set(hit.page.id, hit.page);
  for (const page of collected.pages) if (!pagePool.has(page.id)) pagePool.set(page.id, page);
  const rank = new Map([...pagePool.keys()].map((id, index) => [id, index]));
  const cited = new Set(collected.evidence.citations);
  const candidates = [...pagePool.values()]
    .filter((page) => collected.query || collected.pageHits.some((hit) => hit.id === page.id) || rank.get(page.id) === 0)
    .sort((left, right) => {
      const leftPriority = Math.max(0, ...left.key_points.map((point) => pointPriority(point.kind, cited)));
      const rightPriority = Math.max(0, ...right.key_points.map((point) => pointPriority(point.kind, cited)));
      return rightPriority - leftPriority || (rank.get(left.id) ?? 0) - (rank.get(right.id) ?? 0) || left.id.localeCompare(right.id);
    })
    .slice(0, collected.options.limit);
  const pages: CompressedMemoryPage[] = [];
  const blocks: RenderedBlock<CompressedMemoryPage>[] = [];
  let used = 0;
  for (const page of candidates) {
    const separator = blocks.length ? "\n\n" : "";
    const remaining = budget - used - estimateTokens(separator);
    if (remaining <= 0) break;
    const header = [
      `### ${clip(page.title, 140)}`,
      `- Page: \`${page.id}\` · Session: \`${page.session_id}\``,
    ].join("\n");
    if (estimateTokens(header) > remaining) continue;
    let text = header;
    const selectedPoints: CompressedMemoryPoint[] = [];
    const orderedPoints = page.key_points
      .map((point, index) => ({ point, index }))
      .sort((left, right) => {
        const priority = pointPriority(right.point.kind, cited) - pointPriority(left.point.kind, cited);
        return priority || left.index - right.index || left.point.text.localeCompare(right.point.text);
      });
    for (const { point } of orderedPoints) {
      const addition = `\n- [${point.kind}] ${clip(point.text, 500)} (sources: ${formatIds(point.event_ids)})`;
      if (estimateTokens(`${text}${addition}`) > remaining) continue;
      text += addition;
      selectedPoints.push({
        kind: point.kind,
        text: point.text,
        event_ids: [...point.event_ids],
        priority: pointPriority(point.kind, cited),
      });
    }
    let summary: string | undefined;
    if (selectedPoints.length === orderedPoints.length) {
      const cleanSummary = clip(page.summary, 1200);
      const addition = `\n- Summary: ${cleanSummary}`;
      if (cleanSummary && estimateTokens(`${text}${addition}`) <= remaining) {
        text += addition;
        summary = cleanSummary;
      }
    }
    const compressed: CompressedMemoryPage = {
      page_id: page.id,
      session_id: page.session_id,
      title: page.title,
      summary,
      key_points: selectedPoints,
      event_ids: [...page.event_ids],
      files: [...page.files],
      original_tokens: episodicOriginalTokens(page),
      compressed_tokens: estimateTokens(text),
      omitted_key_points: Math.max(0, orderedPoints.length - selectedPoints.length),
    };
    blocks.push({ value: compressed, markdown: text });
    used += estimateTokens(`${separator}${text}`);
  }
  const rendered = takeBlocks(blocks, budget);
  const included = new Set(rendered.selected.map((block) => block.value.page_id));
  const originalTokens = candidates.reduce((sum, page) => sum + episodicOriginalTokens(page), 0);
  const compressedTokens = rendered.selected.reduce((sum, block) => sum + block.value.compressed_tokens, 0);
  return {
    rendered: {
      section: { pages: rendered.selected.map((block) => block.value) },
      markdown: rendered.markdown,
      tokens: rendered.tokens,
    },
    omittedPageIds: sortedUnique(collected.pages.filter((page) => !included.has(page.id)).map((page) => page.id)),
    compression: {
      strategy: "priority-extractive",
      original_tokens: originalTokens,
      compressed_tokens: compressedTokens,
    },
  };
}

function expandGraph(collected: CollectedLocal): ExpandedGraph {
  const { graph, options } = collected;
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = graph.edges.filter((edge) => {
    if (options.sessionId && edge.session_id !== options.sessionId) return false;
    const ts = Date.parse(edge.ts);
    if (options.fromMs !== undefined && ts < options.fromMs) return false;
    if (options.toMs !== undefined && ts > options.toMs) return false;
    return true;
  });
  const allowedEvents = new Set<string>([
    ...edges.map((edge) => edge.event_id),
    ...collected.pages.flatMap((page) => page.event_ids),
    ...collected.pageHits.flatMap((hit) => hit.event_ids ?? []),
    ...collected.eventHits.map((hit) => hit.id),
    ...collected.documentHits.map((hit) => hit.event_id),
    ...collected.evidence.citations,
    ...collected.transcript.map((event) => event.event_id),
  ]);
  const seeds = new Set<string>();
  const addSeed = (id: string) => {
    if (nodeById.has(id)) seeds.add(id);
  };
  if (collected.activeSession) addSeed(`session:${collected.activeSession.id}`);
  const pageById = new Map(collected.pages.map((page) => [page.id, page]));
  for (const id of collected.context.page_ids) {
    const page = pageById.get(id);
    if (page) addSeed(`session:${page.session_id}`);
  }
  for (const hit of collected.pageHits) if (hit.page) addSeed(`session:${hit.page.session_id}`);
  for (const hit of collected.eventHits) addSeed(`session:${hit.session_id}`);
  for (const hit of collected.documentHits) addSeed(`document:${hit.doc_id}`);
  for (const page of collected.pages.slice(0, 3)) {
    addSeed(`session:${page.session_id}`);
    for (const file of page.files.slice(0, 8)) addSeed(`file:${file}`);
  }
  const evidenceIds = new Set(collected.evidence.citations);
  for (const edge of edges) {
    if (evidenceIds.has(edge.event_id)) {
      addSeed(edge.from);
      addSeed(edge.to);
    }
  }
  const incident = edges.filter((edge) => seeds.has(edge.from) || seeds.has(edge.to));
  const selectedIds = new Set(seeds);
  for (const edge of incident) {
    selectedIds.add(edge.from);
    selectedIds.add(edge.to);
  }
  const kindOrder: Record<GraphNode["kind"], number> = { decision: 0, document: 1, file: 2, session: 3 };
  const nodes = graph.nodes
    .filter((node) => selectedIds.has(node.id))
    .map((node) => ({
      ...node,
      source_event_ids: node.source_event_ids.filter((id) => allowedEvents.has(id)),
    }))
    .sort((left, right) => {
      const leftSeed = seeds.has(left.id) ? 0 : 1;
      const rightSeed = seeds.has(right.id) ? 0 : 1;
      return leftSeed - rightSeed || kindOrder[left.kind] - kindOrder[right.kind] || left.label.localeCompare(right.label) || left.id.localeCompare(right.id);
    });
  const selectedEdges = incident.sort((left, right) =>
    Date.parse(left.ts) - Date.parse(right.ts) ||
    left.event_id.localeCompare(right.event_id) ||
    left.from.localeCompare(right.from) ||
    left.to.localeCompare(right.to),
  );
  return {
    seeds: sortedUnique([...seeds]),
    nodes,
    edges: selectedEdges,
    truncated: graph.truncated,
    workspaceStats: collected.graphSummary,
  };
}

function syntheticPageHit(page: Page): SearchHit {
  return {
    kind: "page",
    id: page.id,
    session_id: page.session_id,
    title: page.title,
    snippet: page.summary,
    score: 0,
    ts: page.start_ts,
    event_ids: page.event_ids,
    page,
  };
}

function syntheticDocumentHit(document: DocumentRecord): DocumentHit {
  return {
    kind: "document",
    id: document.doc_id,
    doc_id: document.doc_id,
    name: document.name,
    space: document.space,
    snippet: document.name,
    score: 0,
    ts: document.ts_utc,
    version: document.version,
    chunks: document.chunks,
    event_id: document.event_id,
    session_id: document.session_id,
    chunk_index: 0,
    start: 0,
    end: 0,
  };
}

function decorateHit<T extends SearchHit | DocumentHit>(
  hit: T,
  graphScore: number,
  evidenceScore: number,
  cosine: number | undefined,
): Omit<T, "score"> & ScoreComponents & { score: number } {
  const bm25 = Number.isFinite(hit.score) ? hit.score : 0;
  const score = bm25 + graphScore * 0.75 + evidenceScore * 0.75 + (cosine ?? 0) * 2;
  return {
    ...hit,
    bm25: Number(bm25.toFixed(4)),
    graph: graphScore,
    evidence: evidenceScore,
    ...(cosine === undefined ? {} : { cosine: Number(cosine.toFixed(4)) }),
    score: Number(score.toFixed(4)),
  } as unknown as Omit<T, "score"> & ScoreComponents & { score: number };
}

function renderArchival(
  collected: CollectedLocal,
  graph: ExpandedGraph,
  budget: number,
  cosineScores?: Map<string, number>,
): RenderedSection<HybridArchivalMemory> {
  const graphEvents = new Set<string>([
    ...graph.edges.map((edge) => edge.event_id),
    ...graph.nodes.flatMap((node) => node.source_event_ids),
  ]);
  const graphNodeIds = new Set(graph.nodes.map((node) => node.id));
  const evidenceIds = new Set(collected.evidence.retrieved_event_ids);
  const pagePool = new Map<string, SearchHit>();
  for (const hit of collected.pageHits) if (hit.page) pagePool.set(hit.page.id, hit);
  for (const page of collected.pages) if (!pagePool.has(page.id)) pagePool.set(page.id, syntheticPageHit(page));
  const originalPages = new Set(collected.pageHits.map((hit) => hit.id));
  const pages: HybridPageHit[] = [...pagePool.values()]
    .filter((hit) => originalPages.has(hit.id) || (cosineScores?.get(`page:${hit.id}`) ?? 0) > 0)
    .map((hit) => {
      const page = hit.page;
      const pageEvents = page?.event_ids ?? hit.event_ids ?? [];
      const graphScore = pageEvents.some((id) => graphEvents.has(id))
        ? 1
        : page && (graphNodeIds.has(`session:${page.session_id}`) || page.files.some((file) => graphNodeIds.has(`file:${file}`)))
          ? 0.5
          : 0;
      const evidenceScore = pageEvents.some((id) => evidenceIds.has(id)) ? 1 : 0;
      return decorateHit(hit, graphScore, evidenceScore, cosineScores?.get(`page:${hit.id}`)) as HybridPageHit;
    })
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, collected.options.limit);

  const documentPool = new Map<string, DocumentHit>();
  for (const hit of collected.documentHits) {
    const existing = documentPool.get(hit.doc_id);
    if (!existing || hit.score > existing.score) documentPool.set(hit.doc_id, hit);
  }
  for (const document of collected.documents) {
    if (!documentPool.has(document.doc_id)) documentPool.set(document.doc_id, syntheticDocumentHit(document));
  }
  const originalDocuments = new Set(collected.documentHits.map((hit) => hit.doc_id));
  const documents: HybridDocumentHit[] = [...documentPool.values()]
    .filter((hit) => originalDocuments.has(hit.doc_id) || (cosineScores?.get(`document:${hit.doc_id}`) ?? 0) > 0)
    .map((hit) => decorateHit(
      hit,
      graphNodeIds.has(`document:${hit.doc_id}`) ? 1 : 0,
      evidenceIds.has(hit.event_id) ? 1 : 0,
      cosineScores?.get(`document:${hit.doc_id}`),
    ) as HybridDocumentHit)
    .sort((left, right) => right.score - left.score || left.doc_id.localeCompare(right.doc_id))
    .slice(0, collected.options.limit);

  const events: HybridEventHit[] = collected.eventHits
    .map((hit) => decorateHit(
      hit,
      graphEvents.has(hit.id) ? 1 : 0,
      evidenceIds.has(hit.id) ? 1 : 0,
      undefined,
    ) as HybridEventHit)
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, collected.options.limit);

  const blocks: RenderedBlock<ArchivalBlock>[] = [
    ...pages.map((hit) => ({
      value: { kind: "page" as const, hit },
      markdown: `- [page] \`${hit.id}\` · ${clip(hit.title ?? hit.id, 140)} · score ${hit.score}\n  ${clip(hit.snippet, 360)}\n  Sources: ${formatIds(hit.event_ids ?? [])}`,
    })),
    ...events.map((hit) => ({
      value: { kind: "event" as const, hit },
      markdown: `- [event] \`${hit.id}\` · ${clip(hit.title ?? hit.id, 140)} · score ${hit.score}\n  ${clip(hit.snippet, 360)}`,
    })),
    ...documents.map((hit) => ({
      value: { kind: "document" as const, hit },
      markdown: `- [document] \`${hit.doc_id}\` · ${clip(hit.name, 140)} · score ${hit.score}\n  ${clip(hit.snippet, 360)}\n  Source event: \`${hit.event_id}\``,
    })),
  ].sort((left, right) => {
    const score = right.value.hit.score - left.value.hit.score;
    const order = { page: 0, event: 1, document: 2 };
    return score || order[left.value.kind] - order[right.value.kind] || left.value.hit.id.localeCompare(right.value.hit.id);
  });
  const rendered = takeBlocks(blocks, budget);
  const section: HybridArchivalMemory = { pages: [], events: [], documents: [] };
  for (const block of rendered.selected) {
    if (block.value.kind === "page") section.pages.push(block.value.hit);
    else if (block.value.kind === "event") section.events.push(block.value.hit);
    else section.documents.push(block.value.hit);
  }
  return { section, markdown: rendered.markdown, tokens: rendered.tokens };
}

function renderGraph(collected: CollectedLocal, expanded: ExpandedGraph, budget: number): RenderedSection<HybridGraphMemory> {
  const nodeBlocks: RenderedBlock<GraphBlock>[] = expanded.nodes.map((node) => ({
    value: { kind: "node" as const, node },
    markdown: `- [${node.kind}] \`${node.id}\` · ${clip(node.label, 220)} · sources: ${formatIds(node.source_event_ids)}`,
  }));
  // Reserve part of the shared graph budget for eligible edges. Selecting nodes
  // with the full budget would make edge Markdown unreachable whenever nodes fit.
  const nodeBudget = Math.max(1, Math.floor(budget * 0.65));
  const selectedNodes = takeBlocks(nodeBlocks, nodeBudget).selected;
  const nodeIds = new Set(selectedNodes.map((block) =>
    block.value.kind === "node" ? block.value.node.id : "",
  ));
  const edgeBlocks: RenderedBlock<GraphBlock>[] = expanded.edges
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map((edge) => ({
      value: { kind: "edge" as const, edge },
      markdown: `- ${edge.kind}: \`${edge.from}\` → \`${edge.to}\` · event \`${edge.event_id}\``,
    }));
  const rendered = takeBlocks([...selectedNodes, ...edgeBlocks], budget);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  for (const block of rendered.selected) {
    if (block.value.kind === "node") nodes.push(block.value.node);
    else edges.push(block.value.edge);
  }
  const truncated =
    expanded.truncated ||
    nodes.length < expanded.nodes.length ||
    edges.length < expanded.edges.length;
  const nodeCounts: Record<string, number> = {};
  const edgeCounts: Record<string, number> = {};
  for (const node of nodes) nodeCounts[node.kind] = (nodeCounts[node.kind] ?? 0) + 1;
  for (const edge of edges) edgeCounts[edge.kind] = (edgeCounts[edge.kind] ?? 0) + 1;
  return {
    section: {
      seeds: expanded.seeds,
      nodes,
      edges,
      truncated,
      node_counts: nodeCounts,
      edge_counts: edgeCounts,
      workspace_stats: collected.graphSummary,
    },
    markdown: rendered.markdown,
    tokens: rendered.tokens,
  };
}

function clipConflict(conflict: EvidenceConflict): EvidenceConflict {
  return {
    ...conflict,
    current_text: clip(conflict.current_text, 500),
    historical_texts: conflict.historical_texts.map((text) => clip(text, 500)),
    historical_claims: conflict.historical_claims.map((claim) => ({ ...claim, text: clip(claim.text, 500) })),
  };
}

function renderEvidence(collected: CollectedLocal, budget: number): RenderedSection<HybridEvidenceMemory> {
  const source = collected.evidence;
  const blocks: RenderedBlock<EvidenceBlock>[] = [];
  for (const conflict of source.conflicts) {
    const clipped = clipConflict(conflict);
    blocks.push({
      value: { kind: "conflict", conflict: clipped },
      markdown: [
        `- Conflict · ${clip(conflict.topic, 140)}`,
        `  - Current \`${conflict.current_event_id}\`: ${clipped.current_text}`,
        ...conflict.historical_event_ids.map(
          (id, index) => `  - Historical \`${id}\`: ${clipped.historical_texts[index] ?? ""}`,
        ),
      ].join("\n"),
    });
  }
  if (source.retired_values.length) {
    blocks.push({
      value: { kind: "retired", retired: true },
      markdown: `- Retired values (historical only): ${source.retired_values.map((value) => `\`${value}\``).join(", ")}`,
    });
  }
  for (const item of source.evidence) {
    blocks.push({
      value: { kind: "item", item },
      markdown: `- [${item.kind}/${item.status}] ${clip(item.excerpt, 500)}\n  Source: \`${item.event_id}\` · session \`${item.session_id}\``,
    });
  }
  const rendered = takeBlocks(blocks, budget);
  const conflicts: EvidenceConflict[] = [];
  const evidence: EvidenceItem[] = [];
  let includeRetired = false;
  for (const block of rendered.selected) {
    if (block.value.kind === "conflict") conflicts.push(block.value.conflict);
    else if (block.value.kind === "item") evidence.push(block.value.item);
    else includeRetired = true;
  }
  const citations = sortedUnique([
    ...conflicts.flatMap((conflict) => [conflict.current_event_id, ...conflict.historical_event_ids]),
    ...evidence.map((item) => item.event_id),
  ]);
  const conflictIds = new Set(conflicts.flatMap((conflict) => [conflict.current_event_id, ...conflict.historical_event_ids]));
  return {
    section: {
      query: collected.query ? "_provided_" : "_recent work_",
      evidence,
      conflicts,
      retired_values: includeRetired ? [...source.retired_values] : [],
      retired_value_scopes: includeRetired ? [...source.retired_value_scopes] : [],
      retired_claims: includeRetired
        ? source.retired_claims.filter((claim) => conflictIds.has(claim.event_id))
        : [],
      partially_retired_event_ids: source.partially_retired_event_ids.filter((id) => citations.includes(id)),
      retrieved_event_ids: citations,
      citations,
      warnings: [...source.warnings],
    },
    markdown: rendered.markdown,
    tokens: rendered.tokens,
  };
}

function renderTranscript(collected: CollectedLocal, budget: number): RenderedSection<HybridRecentTranscript> {
  const blocks: RenderedBlock<HybridTranscriptEvent>[] = collected.transcript.map((event) => ({
    value: event,
    markdown: `- ${event.ts_utc} · ${event.type} · ${event.text}\n  Source: \`${event.event_id}\``,
  }));
  const rendered = takeBlocks(blocks, budget);
  return {
    section: {
      session_id: collected.activeSession?.id,
      events: rendered.selected.map((block) => block.value),
    },
    markdown: rendered.markdown,
    tokens: rendered.tokens,
  };
}

function allocateBudget(total: number): number[] {
  const ratios = [0.24, 0.34, 0.16, 0.10, 0.11, 0.05];
  const allocations = ratios.map((ratio) => Math.floor(total * ratio));
  let remainder = total - allocations.reduce((sum, value) => sum + value, 0);
  let index = 0;
  while (remainder > 0) {
    allocations[index % allocations.length]++;
    remainder--;
    index++;
  }
  return allocations;
}

function composeMarkdown(
  header: string,
  sections: Record<keyof HybridMemorySections, string>,
  includeFooter = true,
): string {
  const blocks = [header];
  for (const key of Object.keys(SECTION_TITLES) as Array<keyof HybridMemorySections>) {
    blocks.push(sections[key] ? `## ${SECTION_TITLES[key]}\n\n${sections[key]}` : `## ${SECTION_TITLES[key]}`);
  }
  if (includeFooter) {
    blocks.push("> Derived local view. Expand cited IDs in the verified ledger; historical values are not current truth.");
  }
  return blocks.join("\n\n");
}

function renderBundle(
  collected: CollectedLocal,
  cosineScores?: Map<string, number>,
  providerWarning?: string,
): HybridMemoryBundle {
  const expanded = expandGraph(collected);
  const generatedAt = new Date().toISOString();
  const header = [
    "# Hybrid memory",
    `- Generated: \`${generatedAt}\``,
    `- Workspace: \`${clip(collected.workspaceRoot, 200)}\``,
    `- Query: ${collected.query ? "_provided_" : "_recent work_"}`,
    `- Budget: ${collected.options.budget} tokens (estimated)`,
    ...(collected.options.workTypes?.length
      ? [`- Work type: ${collected.options.workTypes.map((type) => workTypeLabel(type)).join(", ")}`]
      : []),
    "- Source of truth: verified ledger; adapters are rebuildable indexes.",
  ].join("\n");
  const emptySections: Record<keyof HybridMemorySections, string> = {
    working: "",
    episodic: "",
    archival: "",
    graph: "",
    evidence: "",
    recent_transcript: "",
  };
  const overhead = estimateTokens(composeMarkdown(header, emptySections));
  const allocations = allocateBudget(Math.max(0, collected.options.budget - overhead - 8));
  const working = renderWorking(collected, allocations[0]);
  const episodic = renderEpisodic(collected, allocations[1]);
  const archival = renderArchival(collected, expanded, allocations[2], cosineScores);
  const graph = renderGraph(collected, expanded, allocations[3]);
  const evidence = renderEvidence(collected, allocations[4]);
  const transcript = renderTranscript(collected, allocations[5]);
  const sectionMarkdown: Record<keyof HybridMemorySections, string> = {
    working: working.markdown,
    episodic: episodic.rendered.markdown,
    archival: archival.markdown,
    graph: graph.markdown,
    evidence: evidence.markdown,
    recent_transcript: transcript.markdown,
  };
  const markdown = fitTokens(
    composeMarkdown(header, sectionMarkdown),
    collected.options.budget,
  );
  const sections: HybridMemorySections = {
    working: working.section,
    episodic: episodic.rendered.section,
    archival: archival.section,
    graph: graph.section,
    evidence: evidence.section,
    recent_transcript: transcript.section,
  };
  const pageIds = sortedUnique([
    ...sections.working.decisions.flatMap((point) => point.page_ids),
    ...sections.working.open_loops.flatMap((point) => point.page_ids),
    ...sections.episodic.pages.map((page) => page.page_id),
    ...sections.archival.pages.map((hit) => hit.id),
  ]);
  const documentIds = sortedUnique([
    ...sections.archival.documents.map((hit) => hit.doc_id),
    ...sections.graph.nodes.filter((node) => node.kind === "document").map((node) => node.id.slice("document:".length)),
  ]);
  const eventIds = sortedUnique([
    ...sections.working.decisions.flatMap((point) => point.event_ids),
    ...sections.working.open_loops.flatMap((point) => point.event_ids),
    ...sections.episodic.pages.flatMap((page) => page.event_ids),
    ...sections.archival.pages.flatMap((hit) => hit.event_ids ?? []),
    ...sections.archival.events.flatMap((hit) => hit.event_ids ?? [hit.id]),
    ...sections.archival.documents.map((hit) => hit.event_id),
    ...sections.graph.nodes.flatMap((node) => node.source_event_ids),
    ...sections.graph.edges.map((edge) => edge.event_id),
    ...sections.evidence.citations,
    ...sections.recent_transcript.events.map((event) => event.event_id),
  ]);
  const citations = sortedUnique([
    ...eventIds,
    ...sections.evidence.citations,
  ]);
  const bundle: HybridMemoryBundle = {
    schema: 1,
    generated_at: generatedAt,
    source_of_truth: "ledger",
    query: collected.query,
    budget: collected.options.budget,
    markdown,
    tokens: estimateTokens(markdown),
    citations,
    page_ids: pageIds,
    event_ids: eventIds,
    document_ids: documentIds,
    graph_node_ids: sortedUnique(sections.graph.nodes.map((node) => node.id)),
    omitted_page_ids: episodic.omittedPageIds,
    compression: episodic.compression,
    retrieval: {
      bm25: true,
      graph: true,
      cosine: cosineScores !== undefined,
      rerank: cosineScores === undefined ? "bm25+graph+evidence" : "bm25+graph+evidence+cosine",
    },
    warnings: sortedUnique([...(providerWarning ? [providerWarning] : []), ...sections.evidence.warnings]),
    sections,
  };
  const safe = defangToolMarkupDeep(bundle);
  safe.tokens = estimateTokens(safe.markdown);
  return safe;
}

/** Synchronous, deterministic local baseline: BM25 + graph + evidence. */
export function buildHybridMemory(
  config: FonsConfig,
  query = "",
  options: HybridMemoryOptions = {},
): HybridMemoryBundle {
  const normalized = normalizeOptions(options);
  const resolvedQuery = resolveQuery(query, options);
  return renderBundle(collectLocal(config, resolvedQuery, normalized));
}

function embeddingCandidates(collected: CollectedLocal): Array<{ key: string; text: string }> {
  const pages = new Map<string, Page>();
  for (const hit of collected.pageHits) if (hit.page) pages.set(hit.page.id, hit.page);
  for (const page of collected.pages) if (!pages.has(page.id)) pages.set(page.id, page);
  const documents = new Map<string, DocumentHit>();
  for (const hit of collected.documentHits) documents.set(hit.doc_id, hit);
  for (const document of collected.documents) {
    if (!documents.has(document.doc_id)) documents.set(document.doc_id, syntheticDocumentHit(document));
  }
  const candidates: Array<{ key: string; text: string }> = [];
  for (const page of [...pages.values()].slice(0, collected.options.candidateLimit * 2)) {
    const text = [
      page.title,
      page.summary,
      ...page.key_points
        .slice()
        .sort((left, right) => pointPriority(right.kind) - pointPriority(left.kind))
        .slice(0, 6)
        .map((point) => point.text),
    ].join("\n");
    candidates.push({ key: `page:${page.id}`, text: clip(text, 2400, "") });
  }
  for (const hit of [...documents.values()].slice(0, collected.options.candidateLimit * 2)) {
    candidates.push({
      key: `document:${hit.doc_id}`,
      text: clip(`${hit.name}\n${hit.snippet}`, 1600, ""),
    });
  }
  return candidates;
}

async function embedCandidates(
  provider: EmbeddingProvider,
  collected: CollectedLocal,
): Promise<Map<string, number>> {
  const candidates = embeddingCandidates(collected);
  const inputs = [collected.query, ...candidates.map((candidate) => candidate.text)];
  const vectors = await provider.embed(inputs);
  if (!Array.isArray(vectors) || vectors.length !== inputs.length) {
    throw new TypeError("embedding provider returned the wrong number of vectors");
  }
  const queryVector = normalizeEmbedding(vectors[0]);
  const scores = new Map<string, number>();
  for (let index = 0; index < candidates.length; index++) {
    const vector = normalizeEmbedding(vectors[index + 1]);
    const score = cosineSimilarity(queryVector, vector);
    if (!Number.isFinite(score)) throw new TypeError("embedding provider returned an invalid score");
    scores.set(candidates[index].key, score);
  }
  return scores;
}

function providerFallbackWarning(name: string, stage: string): string {
  return `Embedding provider ${JSON.stringify(name || "embedding")} ${stage}; using local BM25/graph/evidence fallback.`;
}

/**
 * Async cosine reranking is optional. Provider failures never prevent the
 * deterministic local bundle from being returned, and vectors are not persisted.
 */
export async function buildHybridMemoryAsync(
  config: FonsConfig,
  query = "",
  options: HybridMemoryOptions = {},
): Promise<HybridMemoryBundle> {
  const normalized = normalizeOptions(options);
  const resolvedQuery = resolveQuery(query, options);
  const collected = collectLocal(config, resolvedQuery, normalized);
  const provider = options.embeddingProvider;
  if (!provider || !resolvedQuery) return renderBundle(collected);
  try {
    const health = await provider.health();
    if (!health || health.ok !== true) {
      return renderBundle(collected, undefined, providerFallbackWarning(provider.name, "is unhealthy"));
    }
    const scores = await embedCandidates(provider, collected);
    return renderBundle(collected, scores);
  } catch {
    return renderBundle(collected, undefined, providerFallbackWarning(provider.name, "failed"));
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function mergeConsolidatedPoints(pages: Page[]): ConsolidatedKeyPoint[] {
  const merged = new Map<string, ConsolidatedKeyPoint>();
  for (const page of pages) {
    for (const point of page.key_points) {
      const key = normalizeText(point.text);
      if (!key) continue;
      const existing = merged.get(key);
      if (existing) {
        if (pointPriority(point.kind) > existing.priority) {
          existing.kind = point.kind;
          existing.priority = pointPriority(point.kind);
        }
        existing.page_ids = sortedUnique([...existing.page_ids, page.id]);
        existing.event_ids = sortedUnique([...existing.event_ids, ...point.event_ids]);
        const source = existing.sources.find((item) => item.page_id === page.id);
        if (source) source.event_ids = sortedUnique([...source.event_ids, ...point.event_ids]);
        else existing.sources.push({ page_id: page.id, event_ids: sortedUnique(point.event_ids) });
      } else {
        merged.set(key, {
          kind: point.kind,
          text: point.text,
          priority: pointPriority(point.kind),
          page_ids: [page.id],
          event_ids: sortedUnique(point.event_ids),
          sources: [{ page_id: page.id, event_ids: sortedUnique(point.event_ids) }],
        });
      }
    }
  }
  return [...merged.values()]
    .sort((left, right) => right.priority - left.priority || left.text.localeCompare(right.text))
    .map((point) => ({ ...point, sources: point.sources.sort((a, b) => a.page_id.localeCompare(b.page_id)) }));
}

function eventPageIds(pages: Page[], eventId: string): string[] {
  return sortedUnique(pages.filter((page) => page.event_ids.includes(eventId)).map((page) => page.id));
}

/**
 * Deterministic local "dreaming" pass. It only returns a rebuildable report;
 * no merged fact, embedding, or adapter result is written back to the ledger.
 */
export function consolidateMemory(
  config: FonsConfig,
  options: ConsolidationOptions = {},
): ConsolidationReport {
  const fromMs = parseBound(options.from, "from");
  const toMs = parseBound(options.to, "to");
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("Consolidation time range is reversed");
  }
  const requestedLimit = options.limit ?? 50;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new Error("Consolidation limit must be a positive finite number");
  }
  const limit = Math.floor(requestedLimit);
  const normalized: NormalizedOptions = {
    budget: 2000,
    limit,
    candidateLimit: Math.min(200, Math.max(24, limit * 4)),
    sessionId: options.sessionId,
    fromMs,
    toMs,
    ensurePages: options.ensurePages ?? true,
    workTypes: parseWorkTypeFilter(options.workType),
  };
  const pages = loadAllPages(config, {
    ensure: normalized.ensurePages,
    sessionId: normalized.sessionId,
  }).filter((page) => isPageVisible(config, page) && pageInRange(page, normalized));
  const allPoints = mergeConsolidatedPoints(pages);
  const visibleEventIds = new Set(pages.flatMap((page) => page.event_ids));
  const query = (options.query ?? "").trim() || unique([
    ...allPoints
      .filter((point) => point.kind === "decision" || point.kind === "fact")
      .slice(0, 60)
      .map((point) => point.text),
    ...pages.slice(0, 5).map((page) => page.summary),
  ]).join(" ").slice(0, 6000);
  const evidence: EvidenceBundle | undefined = query
    ? buildEvidenceBundle(config, query, {
        budget: 2000,
        limit: Math.max(30, limit),
        sessionId: options.sessionId,
        from: options.from,
        to: options.to,
        includeConflicts: true,
      })
    : undefined;
  const updateCandidates: ConsolidationUpdateCandidate[] = [];
  for (const conflict of evidence?.conflicts ?? []) {
    if (!visibleEventIds.has(conflict.current_event_id)) continue;
    const historical: ConsolidationProvenance[] = conflict.historical_event_ids
      .map((eventId, index) => ({
        event_id: eventId,
        text: conflict.historical_texts[index] ?? conflict.historical_claims.find((claim) => claim.event_id === eventId)?.text ?? "",
        page_ids: eventPageIds(pages, eventId),
      }))
      .filter((item) => visibleEventIds.has(item.event_id) && item.page_ids.length > 0);
    if (!historical.length) continue;
    updateCandidates.push({
      topic: conflict.topic,
      files: [...conflict.files],
      reason: "explicit-update",
      current: {
        event_id: conflict.current_event_id,
        text: conflict.current_text,
        page_ids: eventPageIds(pages, conflict.current_event_id),
      },
      historical,
    });
  }
  const mergedPoints = allPoints.slice(0, limit);
  const boundedCandidates = updateCandidates.slice(0, limit);
  const citations = sortedUnique([
    ...mergedPoints.flatMap((point) => point.event_ids),
    ...boundedCandidates.flatMap((candidate) => [
      candidate.current.event_id,
      ...candidate.historical.map((item) => item.event_id),
    ]),
  ]);
  const generatedAt = new Date().toISOString();
  const markdown = [
    "# Local memory consolidation",
    `- Generated: \`${generatedAt}\``,
    "- Source of truth: verified ledger; this report is derived and rebuildable.",
    `- Pages scanned: ${pages.length}`,
    "",
    "## Merged key points",
    ...(mergedPoints.length
      ? mergedPoints.map((point) =>
          `- [${point.kind}] ${clip(point.text, 500)} (pages: ${formatIds(point.page_ids)}; sources: ${formatIds(point.event_ids)})`,
        )
      : ["_No visible key points._"]),
    "",
    "## Explicit update candidates",
    ...(boundedCandidates.length
      ? boundedCandidates.flatMap((candidate) => [
          `- ${candidate.topic}`,
          `  - Current \`${candidate.current.event_id}\`: ${clip(candidate.current.text, 500)} (pages: ${formatIds(candidate.current.page_ids)})`,
          ...candidate.historical.map(
            (item) => `  - Historical \`${item.event_id}\`: ${clip(item.text, 500)} (pages: ${formatIds(item.page_ids)})`,
          ),
        ])
      : ["_No explicit updates found in visible pages._"]),
  ].join("\n");
  return {
    schema: 1,
    generated_at: generatedAt,
    source_of_truth: "ledger",
    writes_ledger: false,
    rebuildable: true,
    strategy: "deterministic-key-point-merge",
    pages_scanned: pages.length,
    merged_points: mergedPoints,
    update_candidates: boundedCandidates,
    citations,
    page_ids: sortedUnique(pages.map((page) => page.id)),
    event_ids: sortedUnique([...visibleEventIds]),
    warnings: sortedUnique(evidence?.warnings ?? []),
    markdown,
    tokens: estimateTokens(markdown),
  };
}
