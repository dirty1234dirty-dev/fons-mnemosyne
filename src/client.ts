import type { ContextBundle, SearchHit, SessionMeta, FonsEvent } from "./core/types.js";
import type { DocumentRecord, DocumentHit, IngestResult } from "./core/documents.js";
import type {
  ProductArchiveResult,
  ProductDetection,
  ProductInput,
  ProductRecord,
  ProductSearchHit,
  ProductUpsertResult,
} from "./core/products.js";
import type {
  MemoryArchiveResult,
  MemoryInput,
  MemoryPatch,
  MemoryRecord,
  MemorySearchHit,
  MemoryStats,
  MemoryStatus,
  MemoryWriteResult,
} from "./core/memories.js";
import type { ChangeHunk, ChangeListResult, ChangeQuery, FileChange } from "./core/changes.js";
import type { ProfileBundle } from "./core/profile.js";
import type { GraphBundle } from "./core/graph.js";
import type { EvidenceBundle } from "./core/evidence.js";
import type { ConsolidationReport, HybridMemoryBundle } from "./core/memory.js";
import type { CatalogCompactionEntry, CatalogResult } from "./core/catalog.js";
import type {
  AdaptationCandidate,
  AdaptationCandidateStatus,
  AdaptationConfirmOptions,
  AdaptationKind,
  AdaptationPreference,
  AdaptationProposalInput,
  AdaptationState,
  AdaptationStatus,
  AdaptationStatusView,
  AdaptationUpdateInput,
  AdaptationView,
} from "./core/adaptation.js";

export interface ClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ApiStatusSnapshot {
  workspace: { id: string; root: string; name: string };
  config: Record<string, unknown>;
  sessions: { total: number; open: number; current?: string };
  pages: Record<string, unknown>;
  documents: Record<string, unknown>;
  code: Record<string, unknown>;
  tombstones: Record<string, unknown>;
}

export interface ApiDocumentResult {
  document: DocumentRecord;
  unchanged: boolean;
}

export interface ApiSearchResult {
  scope: "memory" | "documents" | "all";
  memory?: Array<Pick<SearchHit, "kind" | "id" | "session_id" | "title" | "snippet" | "score" | "ts" | "event_ids">>;
  documents?: DocumentHit[];
}

export interface ApiRecordResult {
  event_id: string | null;
  session_id: string;
  type: string;
  ts_utc: string | null;
  duplicate: boolean;
  dedupe_key?: string;
}

export interface SessionStartInput {
  title?: string;
  external_id?: string;
  agent?: string;
  model?: string;
  parent_id?: string;
  tags?: string[];
}

export interface SessionCheckpointInput {
  note: string;
  summary?: string;
}

export interface SessionCloseInput {
  summary?: string;
  reason?: string;
  status?: "closed" | "interrupted";
}

export interface ApiCheckpointResult {
  session: SessionMeta;
  event: FonsEvent | null;
  markdown_file: string;
}

export interface ApiCloseResult {
  session: SessionMeta;
  markdown_file: string;
}

export class FonsMnemosyneApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, message: string, code: string, body: unknown) {
    super(message);
    this.name = "FonsMnemosyneApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.error === "string") return record.error;
    if (typeof record.message === "string") return record.message;
  }
  return `HTTP ${status}`;
}

function errorCode(data: unknown): string {
  if (data && typeof data === "object") {
    const code = (data as Record<string, unknown>).code;
    if (typeof code === "string" && code) return code;
  }
  return "http_error";
}

export class FonsMnemosyneClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ClientOptions) {
    if (!/^https?:\/\//.test(options.baseUrl)) throw new Error("baseUrl must start with http:// or https://");
    if (!options.token) throw new Error("token is required");
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
    });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = { error: text.slice(0, 500) };
      }
    }
    if (!response.ok) {
      const message = errorMessage(data, response.status);
      throw new FonsMnemosyneApiError(
        response.status,
        `Fons-Mnemosyne's API ${response.status}: ${message}`,
        errorCode(data),
        data,
      );
    }
    return data as T;
  }

  health(options: RequestOptions = {}): Promise<{ ok: boolean; service: string; schema: number }> {
    return this.request("GET", "/health", undefined, options);
  }

  status(options: RequestOptions = {}): Promise<ApiStatusSnapshot> {
    return this.request("GET", "/v1/status", undefined, options);
  }

  sessions(options: RequestOptions & { open?: boolean; limit?: number } = {}): Promise<SessionMeta[]> {
    const { signal, open, limit } = options;
    const params = new URLSearchParams();
    if (open) params.set("open", "1");
    if (limit !== undefined) params.set("limit", String(limit));
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/sessions${suffix}`, undefined, { signal }).then(
      (result) => (result as { sessions: SessionMeta[] }).sessions,
    );
  }

  startSession(input: SessionStartInput = {}, options: RequestOptions = {}): Promise<SessionMeta> {
    return this.request("POST", "/v1/sessions", input, options).then(
      (result) => (result as { session: SessionMeta }).session,
    );
  }

  session(sessionId: string, options: RequestOptions = {}): Promise<SessionMeta> {
    return this.request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}`, undefined, options).then(
      (result) => (result as { session: SessionMeta }).session,
    );
  }

  checkpointSession(
    sessionId: string,
    input: SessionCheckpointInput,
    options: RequestOptions = {},
  ): Promise<ApiCheckpointResult> {
    return this.request(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/checkpoint`,
      input,
      options,
    );
  }

  closeSession(
    sessionId: string,
    input: SessionCloseInput = {},
    options: RequestOptions = {},
  ): Promise<ApiCloseResult> {
    return this.request(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/close`,
      input,
      options,
    );
  }

  recover(options: RequestOptions & { sessionId?: string; latest?: boolean; force?: boolean } = {}) {
    const { signal, ...body } = options;
    return this.request<{ sessions: Array<Record<string, unknown>>; latest_markdown?: string; latest_full_markdown?: string }>(
      "POST",
      "/v1/sessions/recover",
      body,
      { signal },
    );
  }

  search(
    query: string,
    options: RequestOptions & {
      limit?: number;
      scope?: "memory" | "documents" | "all";
      space?: string;
      from?: string;
      to?: string;
      work_type?: string;
    } = {},
  ): Promise<ApiSearchResult> {
    const { signal, ...body } = options;
    return this.request("POST", "/v1/search", { query, ...body }, { signal });
  }

  context(
    query = "",
    options: RequestOptions & { budget?: number; from?: string; to?: string; work_type?: string } = {},
  ): Promise<ContextBundle> {
    const { signal, ...body } = options;
    return this.request("POST", "/v1/context", { query, ...body }, { signal });
  }

  catalog(
    options: RequestOptions & {
      from?: string;
      to?: string;
      session_id?: string;
      work_type?: string;
      granularity?: "hour" | "day" | "week" | "month";
      limit?: number;
      ensure?: boolean;
      query?: string;
    } = {},
  ): Promise<CatalogResult & { segment_compactions: CatalogCompactionEntry[] }> {
    const { signal, ...query } = options;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      params.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
    }
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/catalog${suffix}`, undefined, { signal });
  }

  memory(
    query = "",
    options: RequestOptions & {
      budget?: number;
      limit?: number;
      session_id?: string;
      from?: string;
      to?: string;
      work_type?: string;
    } = {},
  ): Promise<HybridMemoryBundle> {
    const { signal, ...body } = options;
    return this.request("POST", "/v1/memory", { query, ...body }, { signal });
  }

  consolidateMemory(
    options: RequestOptions & {
      query?: string;
      limit?: number;
      session_id?: string;
      from?: string;
      to?: string;
      work_type?: string;
    } = {},
  ): Promise<ConsolidationReport> {
    const { signal, ...body } = options;
    return this.request("POST", "/v1/memory/consolidate", body, { signal });
  }

  evidence(
    query: string,
    options: RequestOptions & { budget?: number; limit?: number; from?: string; to?: string } = {},
  ): Promise<EvidenceBundle> {
    const { signal, ...body } = options;
    return this.request("POST", "/v1/evidence", { query, ...body }, { signal });
  }

  record(
    input:
      | { content: string; type?: string; session_id?: string; dedupe_key?: string }
      | { payload: Record<string, unknown>; type?: string; session_id?: string; dedupe_key?: string },
    options: RequestOptions = {},
  ): Promise<ApiRecordResult> {
    return this.request("POST", "/v1/records", input, options);
  }

  ingest(
    input: { name: string; content: string; space?: string; id?: string; media_type?: string },
    options: RequestOptions = {},
  ): Promise<{ session_id: string; created_session: boolean; results: ApiDocumentResult[] }> {
    return this.request("POST", "/v1/ingest", input, options);
  }

  ingestMany(
    documents: Array<{ name: string; content: string; space?: string; id?: string; media_type?: string }>,
    options: RequestOptions = {},
  ): Promise<{ session_id: string; created_session: boolean; results: ApiDocumentResult[] }> {
    return this.request("POST", "/v1/ingest", { documents }, options);
  }

  documents(options: RequestOptions & { space?: string; limit?: number; includeDeleted?: boolean } = {}): Promise<{
    documents: DocumentRecord[];
    stats: Record<string, unknown>;
  }> {
    const { signal, space, limit, includeDeleted } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    if (limit !== undefined) params.set("limit", String(limit));
    if (includeDeleted) params.set("include_deleted", "1");
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/documents${suffix}`, undefined, { signal });
  }

  document(docId: string, options: RequestOptions & { space?: string; includeContent?: boolean } = {}): Promise<{
    record: DocumentRecord;
    content?: string;
  }> {
    const { signal, space, includeContent } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    if (includeContent) params.set("content", "1");
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/documents/${encodeURIComponent(docId)}${suffix}`, undefined, { signal });
  }

  deleteDocument(docId: string, options: RequestOptions & { space?: string } = {}): Promise<{ document: DocumentRecord }> {
    const { signal, space } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("DELETE", `/v1/documents/${encodeURIComponent(docId)}${suffix}`, undefined, { signal });
  }

  products(options: RequestOptions & { space?: string; limit?: number; includeArchived?: boolean } = {}): Promise<{
    products: ProductRecord[];
    stats: Record<string, unknown>;
  }> {
    const { signal, space, limit, includeArchived } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    if (limit !== undefined) params.set("limit", String(limit));
    if (includeArchived) params.set("include_archived", "1");
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/products${suffix}`, undefined, { signal });
  }

  product(ref: string, options: RequestOptions & { space?: string } = {}): Promise<{ product: ProductRecord }> {
    const { signal, space } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/products/${encodeURIComponent(ref)}${suffix}`, undefined, { signal });
  }

  applyProduct(
    input: ProductInput & { session_id?: string },
    options: RequestOptions = {},
  ): Promise<ProductUpsertResult> {
    return this.request("POST", "/v1/products", input, options);
  }

  archiveProduct(
    ref: string,
    options: RequestOptions & { space?: string; reason?: string; session_id?: string } = {},
  ): Promise<ProductArchiveResult> {
    const { signal, space, reason, session_id } = options;
    const params = new URLSearchParams();
    if (space) params.set("space", space);
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request(
      "DELETE",
      `/v1/products/${encodeURIComponent(ref)}${suffix}`,
      { ...(reason ? { reason } : {}), ...(session_id ? { session_id } : {}) },
      { signal },
    );
  }

  detectProductChanges(
    text: string,
    options: RequestOptions & {
      space?: string;
      defaultCurrency?: string;
      minConfidence?: number;
      apply?: boolean;
      confirm?: boolean;
      session_id?: string;
    } = {},
  ): Promise<{
    detection: ProductDetection;
    applied: Array<{ kind: string; sku: string; product_id: string; unchanged: boolean }>;
    skipped: string[];
  }> {
    const { signal, space, defaultCurrency, minConfidence, apply, confirm, session_id } = options;
    return this.request(
      "POST",
      "/v1/products/detect",
      {
        text,
        ...(space ? { space } : {}),
        ...(defaultCurrency ? { default_currency: defaultCurrency } : {}),
        ...(minConfidence !== undefined ? { min_confidence: minConfidence } : {}),
        ...(apply ? { apply } : {}),
        ...(confirm ? { confirm } : {}),
        ...(session_id ? { session_id } : {}),
      },
      { signal },
    );
  }

  memories(
    options: RequestOptions & {
      category?: string;
      status?: MemoryStatus | "all";
      limit?: number;
    } = {},
  ): Promise<{ memories: MemoryRecord[]; stats: MemoryStats }> {
    const { signal, category, status, limit } = options;
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (status) params.set("status", status);
    if (limit !== undefined) params.set("limit", String(limit));
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/memories${suffix}`, undefined, { signal });
  }

  searchMemories(
    query: string,
    options: RequestOptions & {
      category?: string;
      status?: MemoryStatus | "all";
      limit?: number;
    } = {},
  ): Promise<{ query: string; hits: MemorySearchHit[]; stats: MemoryStats }> {
    const { signal, category, status, limit } = options;
    const params = new URLSearchParams({ query });
    if (category) params.set("category", category);
    if (status) params.set("status", status);
    if (limit !== undefined) params.set("limit", String(limit));
    return this.request("GET", `/v1/memories?${params.toString()}`, undefined, { signal });
  }

  memoryRecord(memoryId: string, options: RequestOptions = {}): Promise<{ memory: MemoryRecord }> {
    return this.request("GET", `/v1/memories/${encodeURIComponent(memoryId)}`, undefined, options);
  }

  rememberMemory(
    input: MemoryInput & { session_id?: string },
    options: RequestOptions = {},
  ): Promise<MemoryWriteResult> {
    return this.request("POST", "/v1/memories", { action: "create", ...input }, options);
  }

  updateMemoryRecord(
    memoryId: string,
    patch: MemoryPatch & { session_id?: string },
    options: RequestOptions = {},
  ): Promise<MemoryWriteResult> {
    return this.request("POST", "/v1/memories", { action: "update", memory_id: memoryId, ...patch }, options);
  }

  archiveMemoryRecord(
    memoryId: string,
    options: RequestOptions & { reason?: string; session_id?: string } = {},
  ): Promise<MemoryArchiveResult> {
    return this.request(
      "DELETE",
      `/v1/memories/${encodeURIComponent(memoryId)}`,
      { ...(options.reason ? { reason: options.reason } : {}), ...(options.session_id ? { session_id: options.session_id } : {}) },
      { signal: options.signal },
    );
  }

  searchProducts(
    query: string,
    options: RequestOptions & { space?: string; limit?: number; includeArchived?: boolean } = {},
  ): Promise<{ query: string; hits: ProductSearchHit[] }> {
    const { signal, space, limit, includeArchived } = options;
    const params = new URLSearchParams({ q: query });
    if (space) params.set("space", space);
    if (limit !== undefined) params.set("limit", String(limit));
    if (includeArchived) params.set("include_archived", "1");
    return this.request("GET", `/v1/products/search?${params.toString()}`, undefined, { signal });
  }

  changes(options: RequestOptions & ChangeQuery = {}): Promise<ChangeListResult> {
    const { signal, sessionId, messageId, callId, includeContent, maxDiffChars, query, ...rest } = options;
    const params = new URLSearchParams();
    if (sessionId) params.set("session_id", sessionId);
    if (messageId) params.set("message_id", messageId);
    if (callId) params.set("call_id", callId);
    if (query) params.set("q", query);
    if (includeContent) params.set("include_content", "1");
    if (maxDiffChars !== undefined) params.set("max_diff_chars", String(maxDiffChars));
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined || value === null) continue;
      params.set(key, String(value));
    }
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request("GET", `/v1/changes${suffix}`, undefined, { signal });
  }

  change(eventId: string, options: RequestOptions & { sessionId?: string; includeContent?: boolean } = {}): Promise<FileChange> {
    const { signal, sessionId, includeContent } = options;
    const params = new URLSearchParams();
    if (sessionId) params.set("session_id", sessionId);
    if (includeContent === false) params.set("include_content", "0");
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request(
      "GET",
      `/v1/changes/${encodeURIComponent(eventId)}${suffix}`,
      undefined,
      { signal },
    ).then((result) => (result as { change: FileChange }).change);
  }

  fileChanges(file: string, options: RequestOptions & Omit<ChangeQuery, "path" | "query"> = {}): Promise<ChangeListResult> {
    const { signal, sessionId, from, to, limit, includeContent } = options;
    const params = new URLSearchParams({ path: file });
    if (sessionId) params.set("session_id", sessionId);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (limit !== undefined) params.set("limit", String(limit));
    if (includeContent) params.set("include_content", "1");
    return this.request("GET", `/v1/changes?${params.toString()}`, undefined, { signal });
  }

  profile(options: RequestOptions = {}): Promise<ProfileBundle> {
    return this.request("GET", "/v1/profile", undefined, options);
  }

  graph(options: RequestOptions & { limit?: number } = {}): Promise<GraphBundle> {
    const { signal, limit } = options;
    const suffix = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
    return this.request("GET", `/v1/graph${suffix}`, undefined, { signal });
  }

  adaptationStatus(options: RequestOptions = {}): Promise<AdaptationStatusView> {
    return this.request("GET", "/v1/adaptation/status", undefined, options).then(
      (result) => (result as { status: AdaptationStatusView }).status,
    );
  }

  adaptation(options: RequestOptions = {}): Promise<AdaptationView> {
    return this.request("GET", "/v1/adaptation", undefined, options);
  }

  proposeAdaptation(input: AdaptationProposalInput, options: RequestOptions = {}): Promise<AdaptationCandidate> {
    return this.request("POST", "/v1/adaptation/candidates", input, options).then(
      (result) => (result as { candidate: AdaptationCandidate }).candidate,
    );
  }

  confirmAdaptation(
    candidateId: string,
    input: AdaptationConfirmOptions,
    options: RequestOptions = {},
  ): Promise<{ candidate: AdaptationCandidate; preference: AdaptationPreference }> {
    return this.request(
      "POST",
      `/v1/adaptation/candidates/${encodeURIComponent(candidateId)}/confirm`,
      input,
      options,
    );
  }

  dismissAdaptation(candidateId: string, options: RequestOptions = {}): Promise<AdaptationCandidate> {
    return this.request(
      "DELETE",
      `/v1/adaptation/candidates/${encodeURIComponent(candidateId)}`,
      undefined,
      options,
    ).then((result) => (result as { candidate: AdaptationCandidate }).candidate);
  }

  updateAdaptation(
    preferenceId: string,
    input: AdaptationUpdateInput,
    options: RequestOptions = {},
  ): Promise<AdaptationPreference> {
    return this.request(
      "PATCH",
      `/v1/adaptation/preferences/${encodeURIComponent(preferenceId)}`,
      input,
      options,
    ).then((result) => (result as { preference: AdaptationPreference }).preference);
  }

  deleteAdaptation(preferenceId: string, options: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.request(
      "DELETE",
      `/v1/adaptation/preferences/${encodeURIComponent(preferenceId)}`,
      undefined,
      options,
    );
  }
}

export type {
  AdaptationCandidate,
  AdaptationCandidateStatus,
  AdaptationConfirmOptions,
  AdaptationKind,
  AdaptationPreference,
  AdaptationProposalInput,
  AdaptationState,
  AdaptationStatus,
  AdaptationStatusView,
  AdaptationUpdateInput,
  AdaptationView,
  ChangeHunk,
  ChangeListResult,
  ChangeQuery,
  FileChange,
  DocumentRecord,
  DocumentHit,
  IngestResult,
  ProfileBundle,
  GraphBundle,
  EvidenceBundle,
  HybridMemoryBundle,
  ConsolidationReport,
};
