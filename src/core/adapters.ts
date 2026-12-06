// Optional host adapters are rebuildable indexes; the verified ledger remains authoritative.

export interface AdapterHealth {
  ok: boolean;
  detail?: string;
}

export interface AdapterSearchOptions {
  limit?: number;
  sessionId?: string;
  from?: string;
  to?: string;
}

export interface AdapterHit {
  id: string;
  title?: string;
  snippet: string;
  score?: number;
  source_event_ids: string[];
  page_ids?: string[];
  document_ids?: string[];
  metadata?: Record<string, unknown>;
}

export interface AdapterEpisode {
  event_id: string;
  session_id: string;
  ts_utc: string;
  type: string;
  text: string;
  source_event_ids: string[];
  page_ids?: string[];
  metadata?: Record<string, unknown>;
}

export type AdapterMemoryBlocks = Record<string, string>;

export interface AdapterRange {
  from?: string;
  to?: string;
  session_ids?: string[];
}

export interface EmbeddingProvider {
  name: string;
  health(): Promise<AdapterHealth>;
  embed(inputs: string[]): Promise<number[][]>;
}

export interface TemporalGraphAdapter {
  name: string;
  health(): Promise<AdapterHealth>;
  upsertEpisode(input: AdapterEpisode): Promise<void>;
  search(query: string, options?: AdapterSearchOptions): Promise<AdapterHit[]>;
  deleteRange(range: AdapterRange): Promise<void>;
}

export interface MemoryBlockAdapter {
  name: string;
  health(): Promise<AdapterHealth>;
  getBlocks(): Promise<AdapterMemoryBlocks>;
  setBlock(name: string, content: string): Promise<void>;
  searchArchival(query: string, options?: AdapterSearchOptions): Promise<AdapterHit[]>;
}

function validateVector(vector: readonly number[], label: string): number {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new TypeError(`${label} must be a non-empty numeric vector`);
  }
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new TypeError(`${label} contains a non-finite value`);
  }
  let sum = 0;
  for (const value of vector) sum += value * value;
  if (!Number.isFinite(sum) || sum <= 0) {
    throw new TypeError(`${label} must have a finite non-zero magnitude`);
  }
  return Math.sqrt(sum);
}

export function normalizeEmbedding(vector: readonly number[]): number[] {
  const magnitude = validateVector(vector, "embedding");
  return vector.map((value) => value / magnitude);
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    throw new TypeError("cosineSimilarity vectors must have equal lengths");
  }
  const leftMagnitude = validateVector(left, "left vector");
  const rightMagnitude = validateVector(right, "right vector");
  let dot = 0;
  for (let index = 0; index < left.length; index++) {
    dot += left[index] * right[index];
  }
  const score = dot / (leftMagnitude * rightMagnitude);
  if (!Number.isFinite(score)) throw new TypeError("cosineSimilarity produced a non-finite score");
  return Math.max(-1, Math.min(1, score));
}
