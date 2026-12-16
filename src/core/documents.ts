import fs from "node:fs";
import path from "node:path";
import type { BlobRef, SessionMeta, FonsConfig, FonsEvent } from "./types.js";
import { assertBlobRef, resolveBlob, storeBlob } from "./blob.js";
import {
  ensureDir,
  acquireLock,
  atomicWriteJson,
  canonicalJson,
  readJson,
  sha256,
  nowIso,
  unique,
} from "./util.js";
import { sessionFile } from "./config.js";
import {
  getCurrentSession,
  getSession,
  getVerifiedSessionReadOnly,
  listOpenSessions,
  listSessions,
  startSession,
  closeSession,
} from "./sessions.js";
import { filterEvents, activeTombstones } from "./visibility.js";
import { keywordTokens, searchTokens } from "./insights.js";
import { assertRecordingEnabled, type SessionLedger } from "./ledger.js";

export const DOCUMENT_INDEX_FILE = "documents.json";
export const DOCUMENT_INDEX_SCHEMA = 1;
export const DEFAULT_CHUNK_CHARS = 1200;
export const DEFAULT_CHUNK_OVERLAP = 150;
const MAX_CHUNKS_PER_DOCUMENT = 5000;
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

export interface DocumentRecord {
  schema: 1;
  doc_id: string;
  external_id: string;
  name: string;
  space: string;
  media_type: string;
  sha256: string;
  bytes: number;
  chunks: number;
  version: number;
  rev: number;
  status: "active" | "deleted";
  ts_utc: string;
  event_id: string;
  session_id: string;
  deleted_at?: string;
  deleted_event_id?: string;
}

export interface DocumentChunk {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface IngestInput {
  name: string;
  content: string;
  space?: string;
  externalId?: string;
  mediaType?: string;
}

export interface IngestResult {
  document: DocumentRecord;
  unchanged: boolean;
}

export interface IngestBatchResult {
  results: IngestResult[];
  session_id: string;
  created_session: boolean;
}

export interface DocumentHit {
  kind: "document";
  id: string;
  doc_id: string;
  name: string;
  space: string;
  snippet: string;
  score: number;
  ts: string;
  version: number;
  chunks: number;
  event_id: string;
  session_id: string;
  chunk_index: number;
  start: number;
  end: number;
}

export interface IndexedDocument {
  record: DocumentRecord;
  chunks: DocumentChunk[];
}

export interface DocumentIndexFile {
  schema: 1;
  revision: string;
  built_at: string;
  integrity: string;
  documents: IndexedDocument[];
}

interface DocEntry {
  record: DocumentRecord;
  event: FonsEvent;
  content?: BlobRef;
}

interface DocState {
  latest: Map<string, DocEntry>;
  maxRev: Map<string, number>;
  maxVersion: Map<string, number>;
  events: number;
  spaces: Set<string>;
}

const SPACE_RE = /^[^\u0000-\u001f/\\]{1,64}$/;
const DOC_ID_RE = /^doc_[a-f0-9]{20}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function normalizeSpace(space: string | undefined): string {
  const value = (space ?? "default").trim();
  if (!SPACE_RE.test(value)) {
    throw new Error("Invalid space: use 1-64 characters without control characters or slashes");
  }
  return value;
}

function normalizeName(name: string): string {
  const value = name.trim();
  if (!value) throw new Error("Document name is required");
  if (value.length > 512) throw new Error("Document name is too long (max 512 characters)");
  if (/[\u0000-\u001f]/.test(value)) throw new Error("Document name contains control characters");
  return value;
}

export function documentIdFor(space: string, externalId: string): string {
  return `doc_${sha256(`${space}\u0000${externalId}`).slice(0, 20)}`;
}

export function chunkDocumentText(
  content: string,
  maxChars = DEFAULT_CHUNK_CHARS,
  overlap = DEFAULT_CHUNK_OVERLAP,
): DocumentChunk[] {
  if (maxChars < 200) throw new Error("Chunk size must be at least 200 characters");
  if (overlap < 0 || overlap >= maxChars) throw new Error("Chunk overlap must be smaller than chunk size");
  if (!content.length) return [];
  const chunks: DocumentChunk[] = [];
  let start = 0;
  while (start < content.length && chunks.length < MAX_CHUNKS_PER_DOCUMENT) {
    let end = Math.min(content.length, start + maxChars);
    if (end < content.length) {
      const window = content.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf("\n"),
        window.lastIndexOf(" "),
      );
      if (boundary >= Math.floor(maxChars * 0.4)) end = start + boundary;
    }
    if (end <= start) end = Math.min(content.length, start + maxChars);
    chunks.push({ index: chunks.length, start, end, text: content.slice(start, end) });
    if (end >= content.length) break;
    const next = end - overlap;
    start = next > start ? next : end;
  }
  return chunks;
}

function documentPayload(config: FonsConfig, event: FonsEvent): Record<string, unknown> {
  const payload = event.payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (record.kind === "blob") {
      const ref = record as unknown as BlobRef;
      assertBlobRef(ref);
      const text = resolveBlob(config, ref);
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // fall through
      }
      throw new Error(`Invalid document event payload ${event.event_id}`);
    }
    return record;
  }
  throw new Error(`Invalid document event payload ${event.event_id}`);
}

function requireString(record: Record<string, unknown>, key: string, eventId: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.length) {
    throw new Error(`Invalid document event ${eventId}: missing ${key}`);
  }
  return value;
}

function requireInt(record: Record<string, unknown>, key: string, eventId: string): number {
  const value = record[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Invalid document event ${eventId}: invalid ${key}`);
  }
  return value as number;
}

function entryFromEvent(config: FonsConfig, event: FonsEvent): DocEntry {
  const payload = documentPayload(config, event);
  const docId = requireString(payload, "doc_id", event.event_id);
  if (!DOC_ID_RE.test(docId)) throw new Error(`Invalid document event ${event.event_id}: bad doc_id`);
  const space = normalizeSpace(requireString(payload, "space", event.event_id));
  const name = requireString(payload, "name", event.event_id);
  const rev = requireInt(payload, "rev", event.event_id);
  if (rev < 1) throw new Error(`Invalid document event ${event.event_id}: rev must be >= 1`);
  const base: DocumentRecord = {
    schema: 1,
    doc_id: docId,
    external_id: typeof payload.external_id === "string" ? payload.external_id : name,
    name,
    space,
    media_type: typeof payload.media_type === "string" ? payload.media_type : "text/plain",
    sha256: "",
    bytes: 0,
    chunks: 0,
    version: 0,
    rev,
    status: "active",
    ts_utc: event.ts_utc,
    event_id: event.event_id,
    session_id: event.session_id,
  };
  if (event.type === "document.delete") {
    return {
      record: {
        ...base,
        status: "deleted",
        deleted_at: event.ts_utc,
        deleted_event_id: event.event_id,
      },
      event,
    };
  }
  if (event.type !== "document.ingest") {
    throw new Error(`Invalid document event ${event.event_id}: unsupported type ${event.type}`);
  }
  const content = payload.content;
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    throw new Error(`Invalid document event ${event.event_id}: missing content blob`);
  }
  const ref = content as unknown as BlobRef;
  assertBlobRef(ref);
  const digest = requireString(payload, "sha256", event.event_id);
  if (!SHA256_RE.test(digest) || digest !== ref.sha256) {
    throw new Error(`Invalid document event ${event.event_id}: sha256 mismatch`);
  }
  const bytes = requireInt(payload, "bytes", event.event_id);
  if (bytes !== ref.bytes) throw new Error(`Invalid document event ${event.event_id}: byte mismatch`);
  const version = requireInt(payload, "version", event.event_id);
  if (version < 1) throw new Error(`Invalid document event ${event.event_id}: version must be >= 1`);
  const chunks = requireInt(payload, "chunks", event.event_id);
  return {
    record: {
      ...base,
      sha256: digest,
      bytes,
      chunks,
      version,
    },
    event,
    content: ref,
  };
}

function foldDocumentState(config: FonsConfig, options: { space?: string } = {}): DocState {
  const latest = new Map<string, DocEntry>();
  const maxRev = new Map<string, number>();
  const maxVersion = new Map<string, number>();
  const entriesByDoc = new Map<string, DocEntry[]>();
  let events = 0;
  const spaces = new Set<string>();
  for (const meta of listSessions(config)) {
    let ledger: SessionLedger;
    try {
      ledger = getVerifiedSessionReadOnly(config, meta.id);
    } catch (error) {
      throw new Error(
        `Cannot read documents: session ${meta.id} failed verification: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const visible = new Set(filterEvents(config, ledger.events).map((event) => event.event_id));
    for (const event of ledger.events) {
      if (event.type !== "document.ingest" && event.type !== "document.delete") continue;
      const entry = entryFromEvent(config, event);
      const docId = entry.record.doc_id;
      maxRev.set(docId, Math.max(maxRev.get(docId) ?? 0, entry.record.rev));
      if (entry.record.version > 0) {
        maxVersion.set(docId, Math.max(maxVersion.get(docId) ?? 0, entry.record.version));
      }
      if (!visible.has(event.event_id)) continue;
      events++;
      spaces.add(entry.record.space);
      if (options.space && entry.record.space !== options.space) continue;
      const list = entriesByDoc.get(docId) ?? [];
      list.push(entry);
      entriesByDoc.set(docId, list);
    }
  }
  // Revisions are the per-document order. Sorting by rev (not session start)
  // keeps deletes inheriting from the ingest they retire even when sessions
  // interleave, and lets rev/version allocation stay monotonic after forget.
  for (const [docId, entries] of entriesByDoc) {
    entries.sort((a, b) => a.record.rev - b.record.rev);
    for (const entry of entries) {
      const existing = latest.get(docId);
      if (existing) {
        if (existing.record.rev === entry.record.rev) {
          throw new Error(`Duplicate document revision ${entry.record.rev} for ${docId}`);
        }
        if (existing.record.rev > entry.record.rev) continue;
        entry.record = {
          ...entry.record,
          ...(entry.record.status === "deleted" && existing.record.status === "active"
            ? {
                external_id: existing.record.external_id,
                media_type: existing.record.media_type,
                sha256: existing.record.sha256,
                bytes: existing.record.bytes,
                chunks: existing.record.chunks,
                version: existing.record.version,
              }
            : {}),
        };
      }
      latest.set(docId, entry);
    }
  }
  return { latest, maxRev, maxVersion, events, spaces };
}

export function latestDocuments(
  config: FonsConfig,
  options: { space?: string; includeDeleted?: boolean } = {},
): DocumentRecord[] {
  const state = foldDocumentState(config, { space: options.space ? normalizeSpace(options.space) : undefined });
  return [...state.latest.values()]
    .map((entry) => entry.record)
    .filter((record) => options.includeDeleted || record.status === "active")
    .sort((a, b) => Date.parse(b.ts_utc) - Date.parse(a.ts_utc));
}

export function documentsStats(config: FonsConfig): Record<string, unknown> {
  const state = foldDocumentState(config);
  const active = [...state.latest.values()].map((entry) => entry.record).filter((r) => r.status === "active");
  return {
    documents: active.length,
    deleted: [...state.latest.values()].filter((entry) => entry.record.status === "deleted").length,
    chunks: active.reduce((sum, record) => sum + record.chunks, 0),
    bytes: active.reduce((sum, record) => sum + record.bytes, 0),
    spaces: [...new Set(active.map((record) => record.space))].sort(),
    events: state.events,
  };
}

function resolveIngestSession(
  config: FonsConfig,
  explicitSessionId?: string,
): { ledger: SessionLedger; created: boolean } {
  if (explicitSessionId) {
    const ledger = getSession(config, explicitSessionId);
    if (ledger.meta.status !== "open") {
      throw new Error(`Session ${explicitSessionId} is ${ledger.meta.status}; documents need an open session`);
    }
    return { ledger, created: false };
  }
  const current = getCurrentSession(config);
  if (current && current.status === "open") {
    return { ledger: getSession(config, current.id), created: false };
  }
  const open = listOpenSessions(config);
  if (open.length) {
    return { ledger: getSession(config, open[0].id), created: false };
  }
  const ledger = startSession(config, {
    title: `Document library · ${new Date().toISOString().slice(0, 10)}`,
    tags: ["documents", "library"],
  });
  return { ledger, created: true };
}

export function ingestDocuments(
  config: FonsConfig,
  inputs: IngestInput[],
  options: { sessionId?: string } = {},
): IngestBatchResult {
  assertRecordingEnabled(config);
  if (!inputs.length) throw new Error("No documents to ingest");
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "documents.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldDocumentState(config);
    const prepared = inputs.map((input) => {
      const name = normalizeName(input.name);
      const space = normalizeSpace(input.space);
      const externalId = normalizeName(input.externalId ?? name);
      const content = input.content;
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > MAX_DOCUMENT_BYTES) {
        throw new Error(`Document ${name} is too large (${bytes} bytes; max ${MAX_DOCUMENT_BYTES})`);
      }
      if (input.mediaType !== undefined && /[\u0000-\u001f]/.test(input.mediaType)) {
        throw new Error(`Invalid media type for ${name}`);
      }
      const chunks = chunkDocumentText(content);
      if (chunks.length >= MAX_CHUNKS_PER_DOCUMENT) {
        throw new Error(`Document ${name} has too many chunks (max ${MAX_CHUNKS_PER_DOCUMENT})`);
      }
      return {
        name,
        space,
        externalId,
        content,
        bytes,
        chunks,
        digest: sha256(content),
        docId: documentIdFor(space, externalId),
        mediaType: input.mediaType ?? "text/plain",
      };
    });
    const target = resolveIngestSession(config, options.sessionId);
    if (target.created) createdSession = target.ledger.meta;
    const results: IngestResult[] = [];
    for (const item of prepared) {
      const { name, space, externalId, content, bytes, chunks, digest, docId, mediaType } = item;
      const existing = state.latest.get(docId);
      if (existing && existing.record.status === "active" && existing.record.sha256 === digest) {
        results.push({ document: existing.record, unchanged: true });
        continue;
      }
      const version = (state.maxVersion.get(docId) ?? 0) + 1;
      const rev = (state.maxRev.get(docId) ?? 0) + 1;
      const contentRef = storeBlob(config, content);
      const event = target.ledger.append("document.ingest", {
        doc_id: docId,
        external_id: externalId,
        name,
        space,
        media_type: mediaType,
        sha256: digest,
        bytes,
        chunks: chunks.length,
        version,
        rev,
        content: contentRef,
      }, { internal: true });
      if (!event) throw new Error("Document event was not recorded");
      const record: DocumentRecord = {
        schema: 1,
        doc_id: docId,
        external_id: externalId,
        name,
        space,
        media_type: mediaType,
        sha256: digest,
        bytes,
        chunks: chunks.length,
        version,
        rev,
        status: "active",
        ts_utc: event.ts_utc,
        event_id: event.event_id,
        session_id: event.session_id,
      };
      state.latest.set(docId, { record, event, content: contentRef });
      state.maxRev.set(docId, rev);
      state.maxVersion.set(docId, version);
      results.push({ document: record, unchanged: false });
    }
    return {
      results,
      session_id: target.ledger.meta.id,
      created_session: target.created,
    };
  } finally {
    release();
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Document ingestion library session (created automatically).",
        });
      } catch {
        // Closing the library session is best-effort; documents are already recorded.
      }
    }
  }
}

export function deleteDocument(
  config: FonsConfig,
  docId: string,
  options: { space?: string; sessionId?: string } = {},
): DocumentRecord {
  assertRecordingEnabled(config);
  if (!DOC_ID_RE.test(docId)) throw new Error(`Invalid document id: ${docId}`);
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "documents.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldDocumentState(config);
    const existing = state.latest.get(docId);
    if (!existing) throw new Error(`Document not found: ${docId}`);
    if (options.space && normalizeSpace(options.space) !== existing.record.space) {
      throw new Error(`Document ${docId} is not in space ${options.space}`);
    }
    if (existing.record.status === "deleted") return existing.record;
    const target = resolveIngestSession(config, options.sessionId);
    if (target.created) createdSession = target.ledger.meta;
    const rev = (state.maxRev.get(docId) ?? existing.record.rev) + 1;
    const event = target.ledger.append("document.delete", {
      doc_id: docId,
      name: existing.record.name,
      space: existing.record.space,
      rev,
      previous_event_id: existing.record.event_id,
    }, { internal: true });
    if (!event) throw new Error("Document delete event was not recorded");
    const record: DocumentRecord = {
      ...existing.record,
      rev,
      status: "deleted",
      ts_utc: event.ts_utc,
      event_id: event.event_id,
      session_id: event.session_id,
      deleted_at: event.ts_utc,
      deleted_event_id: event.event_id,
    };
    discardDocumentIndex(config);
    return record;
  } finally {
    release();
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Document library session (created automatically for a delete).",
        });
      } catch {
        // Closing the library session is best-effort; the delete is already recorded.
      }
    }
  }
}

export function readDocumentContent(
  config: FonsConfig,
  entry: DocEntry,
): string {
  if (!entry.content) throw new Error(`Document ${entry.record.doc_id} has no active content`);
  const content = resolveBlob(config, entry.content);
  if (sha256(content) !== entry.record.sha256) {
    throw new Error(`Document ${entry.record.doc_id} content failed integrity verification`);
  }
  return content;
}

export function getDocument(
  config: FonsConfig,
  docId: string,
  options: { space?: string; includeContent?: boolean } = {},
): { record: DocumentRecord; content?: string } {
  if (!DOC_ID_RE.test(docId)) throw new Error(`Invalid document id: ${docId}`);
  const state = foldDocumentState(config);
  const entry = state.latest.get(docId);
  if (!entry) throw new Error(`Document not found: ${docId}`);
  if (options.space && normalizeSpace(options.space) !== entry.record.space) {
    throw new Error(`Document ${docId} is not in space ${options.space}`);
  }
  return {
    record: entry.record,
    content: options.includeContent && entry.record.status === "active" ? readDocumentContent(config, entry) : undefined,
  };
}

export function documentsRevision(config: FonsConfig): string {
  const sessions = listSessions(config).map((meta) => {
    let stamp = "missing";
    try {
      const stat = fs.statSync(sessionFile(config, meta.id, "events.jsonl"));
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      // A missing events file is itself part of the revision; verification fails closed later.
    }
    return `${meta.id}:${meta.event_count}:${meta.last_seq}:${meta.last_hash}:${stamp}`;
  });
  const tombstones = activeTombstones(config)
    .map((manifest) => sha256(JSON.stringify(manifest)))
    .sort();
  return sha256(JSON.stringify({ sessions, tombstones }));
}

function verifyDocumentSessions(config: FonsConfig): void {
  for (const meta of listSessions(config)) {
    try {
      getVerifiedSessionReadOnly(config, meta.id);
    } catch (error) {
      throw new Error(
        `Cannot read documents: session ${meta.id} failed verification: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function indexIntegrity(revision: string, documents: IndexedDocument[]): string {
  return sha256(canonicalJson({ revision, documents }));
}

function indexPath(config: FonsConfig): string {
  return path.join(config.paths.index, DOCUMENT_INDEX_FILE);
}

function buildIndex(config: FonsConfig): DocumentIndexFile {
  const revision = documentsRevision(config);
  const state = foldDocumentState(config);
  const documents: IndexedDocument[] = [];
  for (const entry of [...state.latest.values()].sort((a, b) => a.record.doc_id.localeCompare(b.record.doc_id))) {
    if (entry.record.status !== "active") continue;
    const content = readDocumentContent(config, entry);
    const chunks = chunkDocumentText(content);
    if (chunks.length >= MAX_CHUNKS_PER_DOCUMENT) {
      throw new Error(`Document ${entry.record.doc_id} has too many chunks`);
    }
    documents.push({ record: entry.record, chunks });
  }
  if (documentsRevision(config) !== revision) {
    throw new Error("Documents changed while building the index; retry");
  }
  return {
    schema: DOCUMENT_INDEX_SCHEMA,
    revision,
    built_at: nowIso(),
    integrity: indexIntegrity(revision, documents),
    documents,
  };
}

const validIndexCache = new Map<string, { revision: string; index: DocumentIndexFile }>();
const preparedCache = new WeakMap<DocumentIndexFile, PreparedIndex>();

interface PreparedChunk {
  doc: IndexedDocument;
  chunk: DocumentChunk;
  tf: Map<string, number>;
  nameTokens: Set<string>;
  dl: number;
}

interface PreparedIndex {
  chunks: PreparedChunk[];
  df: Map<string, number>;
  avgdl: number;
}

function prepareIndex(index: DocumentIndexFile): PreparedIndex {
  const cached = preparedCache.get(index);
  if (cached) return cached;
  const chunks: PreparedChunk[] = [];
  const df = new Map<string, number>();
  let totalLength = 0;
  for (const doc of index.documents) {
    const nameTokens = new Set(searchTokens(doc.record.name));
    for (const chunk of doc.chunks) {
      const tokens = searchTokens(chunk.text);
      const tf = new Map<string, number>();
      for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
      for (const token of nameTokens) tf.set(token, (tf.get(token) ?? 0) + 1);
      for (const token of tf.keys()) df.set(token, (df.get(token) ?? 0) + 1);
      totalLength += tokens.length;
      chunks.push({ doc, chunk, tf, nameTokens, dl: tokens.length || 1 });
    }
  }
  const prepared: PreparedIndex = {
    chunks,
    df,
    avgdl: totalLength / Math.max(1, chunks.length),
  };
  preparedCache.set(index, prepared);
  return prepared;
}

function isIndexedDocument(value: unknown): value is IndexedDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const doc = value as IndexedDocument;
  const record = doc.record;
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  if (
    record.schema !== 1 ||
    !DOC_ID_RE.test(record.doc_id) ||
    typeof record.external_id !== "string" ||
    !record.external_id.length ||
    typeof record.name !== "string" ||
    !record.name.length ||
    !SPACE_RE.test(record.space) ||
    typeof record.media_type !== "string" ||
    !SHA256_RE.test(record.sha256) ||
    !Number.isSafeInteger(record.bytes) ||
    record.bytes < 0 ||
    !Number.isSafeInteger(record.chunks) ||
    record.chunks < 0 ||
    !Number.isSafeInteger(record.version) ||
    record.version < 1 ||
    !Number.isSafeInteger(record.rev) ||
    record.rev < 1 ||
    record.status !== "active" ||
    typeof record.ts_utc !== "string" ||
    Number.isNaN(Date.parse(record.ts_utc)) ||
    typeof record.event_id !== "string" ||
    !record.event_id.length ||
    typeof record.session_id !== "string" ||
    !record.session_id.length
  ) {
    return false;
  }
  if (!Array.isArray(doc.chunks) || doc.chunks.length !== record.chunks) return false;
  let previousEnd = 0;
  for (let index = 0; index < doc.chunks.length; index++) {
    const chunk = doc.chunks[index];
    if (
      !chunk ||
      chunk.index !== index ||
      !Number.isSafeInteger(chunk.start) ||
      !Number.isSafeInteger(chunk.end) ||
      chunk.start < 0 ||
      chunk.end <= chunk.start ||
      chunk.start > previousEnd ||
      typeof chunk.text !== "string" ||
      chunk.text.length !== chunk.end - chunk.start
    ) {
      return false;
    }
    previousEnd = chunk.end;
  }
  return true;
}

function isIndexFile(value: unknown): value is DocumentIndexFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const index = value as DocumentIndexFile;
  return (
    index.schema === DOCUMENT_INDEX_SCHEMA &&
    typeof index.revision === "string" &&
    typeof index.integrity === "string" &&
    Array.isArray(index.documents) &&
    index.documents.every(isIndexedDocument) &&
    index.integrity === indexIntegrity(index.revision, index.documents)
  );
}

export function loadDocumentIndex(
  config: FonsConfig,
  options: { persist?: boolean; force?: boolean } = {},
): DocumentIndexFile {
  if (options.persist === true) assertRecordingEnabled(config);
  const revision = documentsRevision(config);
  const cached = validIndexCache.get(config.workspaceRoot);
  if (!options.force && cached && cached.revision === revision) return cached.index;
  let index: DocumentIndexFile | null = null;
  if (!options.force) {
    const stored = readJson<unknown>(indexPath(config), null);
    if (isIndexFile(stored) && stored.revision === revision) {
      verifyDocumentSessions(config);
      if (documentsRevision(config) !== revision) {
        throw new Error("Document sessions changed during index verification; retry");
      }
      index = stored;
    }
  }
  if (!index) index = buildIndex(config);
  validIndexCache.set(config.workspaceRoot, { revision, index });
  if (options.persist === true) {
    ensureDir(config.paths.index);
    atomicWriteJson(indexPath(config), index);
  }
  return index;
}

function verifyIndexedChunk(
  config: FonsConfig,
  record: DocumentRecord,
  chunk: DocumentChunk,
  cache: Map<string, string>,
): void {
  let content = cache.get(record.sha256);
  if (content === undefined) {
    content = resolveBlob(config, {
      kind: "blob",
      id: record.sha256,
      bytes: record.bytes,
      sha256: record.sha256,
      preview: "",
    });
    cache.set(record.sha256, content);
  }
  if (
    chunk.start < 0 ||
    chunk.end > content.length ||
    content.slice(chunk.start, chunk.end) !== chunk.text
  ) {
    throw new Error(`Document ${record.doc_id} failed chunk integrity verification`);
  }
}

function snippetFor(text: string, query: string, maxChars = 320): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const tokens = unique([...searchTokens(query), ...keywordTokens(query)]).filter(
    (token) => token.length >= 2,
  );
  let index = -1;
  for (const token of tokens) {
    const found = clean.toLowerCase().indexOf(token.toLowerCase());
    if (found >= 0 && (index === -1 || found < index)) index = found;
  }
  if (index < 0) return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
  const start = Math.max(0, index - 100);
  const end = Math.min(clean.length, index + Math.max(120, maxChars - 100));
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export function searchDocuments(
  config: FonsConfig,
  query: string,
  options: { limit?: number; space?: string; fromMs?: number; toMs?: number; persist?: boolean } = {},
): DocumentHit[] {
  const limit = options.limit ?? 8;
  const space = options.space ? normalizeSpace(options.space) : undefined;
  const index = loadDocumentIndex(config, { persist: options.persist });
  const prepared = prepareIndex(index);
  const qTokens = unique(searchTokens(query)).filter((token) => token.length > 0);
  if (query.trim() && !qTokens.length) return [];
  const filterDoc = (doc: IndexedDocument): boolean => {
    if (space && doc.record.space !== space) return false;
    if (options.fromMs !== undefined && Date.parse(doc.record.ts_utc) < options.fromMs) return false;
    if (options.toMs !== undefined && Date.parse(doc.record.ts_utc) > options.toMs) return false;
    return true;
  };
  const queryLower = query.toLowerCase();
  const k1 = 1.5;
  const b = 0.75;
  const N = Math.max(1, prepared.chunks.length);

  const scored = prepared.chunks
    .filter(({ doc }) => filterDoc(doc))
    .map(({ doc, chunk, tf, nameTokens, dl }) => {
      let score = 0;
      for (const token of qTokens) {
        const freq = tf.get(token) ?? 0;
        if (!freq) continue;
        const n = prepared.df.get(token) ?? 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (dl / Math.max(1, prepared.avgdl)))));
      }
      for (const token of qTokens) {
        if (nameTokens.has(token)) score += 1.0;
      }
      if (queryLower.length >= 4 && chunk.text.toLowerCase().includes(queryLower)) score += 2;
      if (score <= 0 && qTokens.length) return null;
      return { doc, chunk, score: score === 0 ? 0.5 : score };
    })
    .filter((hit): hit is { doc: IndexedDocument; chunk: DocumentChunk; score: number } => hit !== null)
    .sort((a, b) => b.score - a.score || a.doc.record.doc_id.localeCompare(b.doc.record.doc_id));

  const perDoc = new Map<string, number>();
  const verifiedChunks = new Map<string, string>();
  const hits: DocumentHit[] = [];
  for (const hit of scored) {
    const count = perDoc.get(hit.doc.record.doc_id) ?? 0;
    if (count >= 2) continue;
    verifyIndexedChunk(config, hit.doc.record, hit.chunk, verifiedChunks);
    perDoc.set(hit.doc.record.doc_id, count + 1);
    hits.push({
      kind: "document",
      id: `${hit.doc.record.doc_id}#${hit.chunk.index}`,
      doc_id: hit.doc.record.doc_id,
      name: hit.doc.record.name,
      space: hit.doc.record.space,
      snippet: snippetFor(hit.chunk.text, query),
      score: Number(hit.score.toFixed(4)),
      ts: hit.doc.record.ts_utc,
      version: hit.doc.record.version,
      chunks: hit.doc.record.chunks,
      event_id: hit.doc.record.event_id,
      session_id: hit.doc.record.session_id,
      chunk_index: hit.chunk.index,
      start: hit.chunk.start,
      end: hit.chunk.end,
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function discardDocumentIndex(config: FonsConfig): void {
  validIndexCache.delete(config.workspaceRoot);
  try {
    fs.rmSync(indexPath(config), { force: true });
  } catch {
    // The next search rebuilds from the ledger; a stale file is never trusted.
  }
}

export function resetDocumentCaches(): void {
  validIndexCache.clear();
}