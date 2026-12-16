export type EventType =
  | "session.start"
  | "session.end"
  | "session.status"
  | "user.message"
  | "assistant.message"
  | "assistant.reasoning"
  | "tool.call"
  | "tool.result"
  | "tool.error"
  | "file.edit"
  | "file.changed"
  | "code.snapshot"
  | "checkpoint"
  | "compaction"
  | "error"
  | "note"
  | "document.ingest"
  | "document.delete"
  | "product.upsert"
  | "product.archive"
  | "memory.upsert"
  | "memory.archive"
  | "heartbeat";

export interface BlobRef {
  kind: "blob";
  id: string;
  bytes: number;
  sha256: string;
  preview: string;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | BlobRef
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface FonsEvent {
  schema: 1;
  event_id: string;
  session_id: string;
  seq: number;
  ts_utc: string;
  ts_source?: string;
  type: EventType | string;
  payload: JsonValue;
  dedupe_key?: string;
  prev_hash: string;
  hash: string;
}

export type SessionStatus = "open" | "closed" | "interrupted";

export interface SessionMeta {
  schema: 1;
  id: string;
  workspace_id: string;
  workspace_root: string;
  external_id?: string;
  title: string;
  agent?: string;
  model?: string;
  started_at: string;
  ended_at?: string;
  last_event_at: string;
  status: SessionStatus;
  event_count: number;
  last_seq: number;
  last_hash: string;
  checkpoints: number;
  pages_built_at?: string;
  pages_built_seq?: number;
  pages_built_hash?: string;
  pages_built_checksum?: string;
  git_head?: string;
  summary?: string;
  tags?: string[];
  parent_id?: string;
  recovered_at?: string;
  close_reason?: string;
}

export type WorkType =
  | "coding"
  | "debugging"
  | "planning"
  | "research"
  | "writing"
  | "product"
  | "operations"
  | "data"
  | "general";

export type KeyPointKind =
  | "decision"
  | "todo"
  | "error"
  | "file"
  | "command"
  | "fact"
  | "question"
  | "other";

export interface PageKeyPoint {
  kind: KeyPointKind;
  text: string;
  event_ids: string[];
}

export interface Page {
  schema: 2;
  id: string;
  session_id: string;
  workspace_id: string;
  title: string;
  summary: string;
  text: string;
  start_ts: string;
  end_ts: string;
  event_ids: string[];
  turn_ids: string[];
  key_points: PageKeyPoint[];
  decisions: string[];
  open_loops: string[];
  entities: string[];
  files: string[];
  commands: string[];
  errors: string[];
  tokens: number;
  importance: number;
  status: "active" | "stale" | "forgotten";
  created_at: string;
  work_type?: WorkType;
  work_types?: WorkType[];
  work_type_confidence?: number;
  embedding?: number[];
  embedding_model?: string;
}

export interface Tombstone {
  schema: 1;
  id: string;
  created_at: string;
  from: string;
  to: string;
  reason?: string;
  range_scope?: "workspace" | "session";
  session_ids: string[];
  event_ids: string[];
  page_ids: string[];
  status: "applied" | "restored";
  hard: boolean;
  restored_at?: string;
  impact?: ImpactReport;
}

export interface ImpactReport {
  from: string;
  to: string;
  sessions: number;
  events: number;
  pages: number;
  files: number;
  code_snapshots: number;
  session_ids: string[];
  page_ids: string[];
  event_ids: string[];
  warnings: string[];
}

export interface SearchHit {
  kind: "page" | "event";
  id: string;
  session_id: string;
  title?: string;
  snippet: string;
  score: number;
  ts?: string;
  event_ids?: string[];
  work_type?: WorkType;
  page?: Page;
}

export interface ContextBundle {
  markdown: string;
  tokens: number;
  page_ids: string[];
  event_ids: string[];
  core_files: string[];
  memory_ids: string[];
}

export interface CodeSnapshot {
  schema: 1;
  id: string;
  ts_utc: string;
  commit: string;
  session_id?: string;
  message: string;
  files: string[];
  additions: number;
  deletions: number;
}

export interface FonsPaths {
  sessions: string;
  index: string;
  core: string;
  tombstones: string;
  recovery: string;
  snapshots: string;
  state: string;
  blobs: string;
  logs: string;
}

export interface FonsConfig {
  workspaceRoot: string;
  workspaceName: string;
  dataRoot: string;
  workspaceId: string;
  paths: FonsPaths;
  disabled: boolean;
  snapshotEnabled: boolean;
  fsync: boolean;
  maxEventBytes: number;
  minSnapshotIntervalMs: number;
  recoveryGapMs: number;
  blobThresholdBytes: number;
  segmentCompaction: boolean;
  segmentMinEvents: number;
  segmentMinTokens: number;
  segmentMinConfidence: number;
  segmentProactiveTokens: number;
  segmentProactiveEvents: number;
}

export interface StartSessionOptions {
  title?: string;
  externalId?: string;
  agent?: string;
  model?: string;
  parentId?: string;
  tags?: string[];
}

export interface AppendEventOptions {
  tsSource?: string;
  dedupeKey?: string;
  /**
   * Required for reserved event types (document.ingest / document.delete).
   * Only the owning subsystem may append those; generic record paths cannot.
   */
  internal?: boolean;
}

export interface PageBuildOptions {
  maxPageTokens?: number;
  topicShiftThreshold?: number;
  timeGapMs?: number;
}
