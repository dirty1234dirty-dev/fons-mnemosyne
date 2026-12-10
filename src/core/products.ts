import path from "node:path";
import fs from "node:fs";
import type { FonsConfig, FonsEvent, SessionMeta } from "./types.js";
import { sessionFile } from "./config.js";
import {
  acquireLock,
  canonicalJson,
  clip,
  ensureDir,
  sha256,
  unique,
} from "./util.js";
import {
  closeSession,
  getCurrentSession,
  getSession,
  getVerifiedSessionReadOnly,
  listOpenSessions,
  listSessions,
  startSession,
} from "./sessions.js";
import { activeTombstones, filterEvents } from "./visibility.js";
import { keywordTokens } from "./insights.js";
import { assertRecordingEnabled } from "./ledger.js";
import { normalizeSpace } from "./documents.js";

export const DEFAULT_PRODUCT_SPACE = "catalog";
export const PRODUCT_EVENT_TYPES = ["product.upsert", "product.archive"] as const;
const MAX_SKU_LENGTH = 128;
const MAX_NAME_LENGTH = 512;
const MAX_DETAILS_LENGTH = 20_000;
const MAX_SUMMARY_LENGTH = 2_000;
const MAX_SPECS = 64;
const MAX_SPEC_KEY_LENGTH = 64;
const MAX_SPEC_VALUE_LENGTH = 2_000;
const MAX_LIST_ITEMS = 64;
const MAX_LIST_ITEM_LENGTH = 128;
const MAX_PRICE = 1_000_000_000_000;

const PRODUCT_ID_RE = /^prd_[a-f0-9]{20}$/;

export type ProductStatus = "active" | "archived";

export interface ProductPrice {
  amount: number;
  currency: string;
}

export interface ProductRecord {
  schema: 1;
  product_id: string;
  sku: string;
  name: string;
  space: string;
  category?: string;
  brand?: string;
  summary?: string;
  details?: string;
  specs: Record<string, string>;
  aliases: string[];
  tags: string[];
  price?: ProductPrice;
  status: ProductStatus;
  version: number;
  rev: number;
  ts_utc: string;
  event_id: string;
  session_id: string;
  archived_at?: string;
  archived_event_id?: string;
  archived_reason?: string;
}

export interface ProductInput {
  sku: string;
  name?: string;
  space?: string;
  category?: string | null;
  brand?: string | null;
  summary?: string | null;
  details?: string | null;
  specs?: Record<string, string | null>;
  aliases?: string[];
  tags?: string[];
  price?: ProductPrice | null;
  changeNote?: string;
}

export interface ProductPatch {
  sku?: string;
  name?: string;
  space?: string;
  category?: string | null;
  brand?: string | null;
  summary?: string | null;
  details?: string | null;
  specs?: Record<string, string | null>;
  aliases?: string[];
  tags?: string[];
  price?: ProductPrice | null;
}

export interface ProductUpsertResult {
  product: ProductRecord;
  unchanged: boolean;
  session_id: string;
  created_session: boolean;
}

export interface ProductArchiveResult {
  product: ProductRecord;
  unchanged: boolean;
  session_id: string;
  created_session: boolean;
}

export interface ProductSearchHit {
  kind: "product";
  product_id: string;
  sku: string;
  name: string;
  space: string;
  status: ProductStatus;
  category?: string;
  score: number;
  snippet: string;
  matched_fields: string[];
  ts: string;
  event_id: string;
  session_id: string;
}

export type ProductChangeKind =
  | "spec"
  | "price"
  | "name"
  | "description"
  | "category"
  | "brand"
  | "archive"
  | "new_product"
  | "unknown";

export interface ProductDetectionMatch {
  product_id?: string;
  sku?: string;
  name?: string;
  by: "sku" | "name" | "alias" | "none";
  ambiguous: boolean;
}

export interface ProductDetectionCandidate {
  kind: ProductChangeKind;
  confidence: number;
  should_store: boolean;
  requires_confirmation: boolean;
  text: string;
  patch: ProductPatch;
  archive: boolean;
  fields: string[];
  matched: ProductDetectionMatch;
  reasons: string[];
}

export interface ProductDetection {
  classification: "product_change" | "ambiguous" | "not_product_change";
  should_store: boolean;
  confidence: number;
  candidates: ProductDetectionCandidate[];
  reasons: string[];
  catalog_size: number;
}

export interface ProductDetectionOptions {
  space?: string;
  defaultCurrency?: string;
  minConfidence?: number;
  maxCandidates?: number;
}

interface ProductEntry {
  record: ProductRecord;
  event: FonsEvent;
}

type ProductContent = Omit<
  ProductRecord,
  "rev" | "version" | "ts_utc" | "event_id" | "session_id" | "archived_at" | "archived_event_id" | "archived_reason"
>;

interface ProductState {
  latest: Map<string, ProductEntry>;
  maxRev: Map<string, number>;
  maxVersion: Map<string, number>;
  events: number;
  spaces: Set<string>;
}

const PRODUCT_WORDS = [
  "商品", "產品", "品項", "sku", "型號", "規格", "售價", "價格", "定價", "價錢",
  "停產", "停售", "下架", "上架", "預購", "配件", "保固", "顏色", "尺寸", "材質",
  "重量", "容量", "庫存", "包裝", "成分", "效期", "適用", "相容", "新品", "新產品",
  "product", "price", "spec", "warranty", "discontinued", "out of stock",
];

const NON_PRODUCT_WORDS = [
  "訂單", "退貨", "退款", "運費", "發票", "會員", "帳號", "密碼", "登入", "客服",
  "投訴", "客訴", "優惠券", "折扣碼", "匯款", "信用卡", "出貨進度", "物流", "簽收",
  "order", "refund", "invoice", "shipping", "coupon", "login", "password",
];

const SPEC_KEYS = [
  "顏色", "色", "尺寸", "材質", "重量", "容量", "電壓", "功率", "保固", "產地",
  "適用", "相容", "包裝", "配件", "庫存", "效期", "成分", "規格", "型號", "版本",
  "記憶體", "處理器", "螢幕", "鏡頭", "電池", "續航", "防水", "認證", "系列",
  "color", "colour", "size", "material", "weight", "capacity", "voltage", "power",
  "warranty", "origin", "compatibility", "package", "accessories", "stock",
  "expiry", "ingredients", "specification", "model", "version", "memory",
  "processor", "display", "camera", "battery", "waterproof", "certification",
];

const SPEC_SYNONYMS: Record<string, string> = {
  "颜色": "顏色",
  "顔色": "顏色",
  "colour": "color",
  "材料": "材質",
  "保修": "保固",
  "保质期": "效期",
  "產地": "產地",
  "生产地": "產地",
  "生产商": "品牌",
  "brand": "品牌",
  "category": "類別",
  "name": "名稱",
  "description": "描述",
  "details": "詳情",
  "summary": "摘要",
  "price": "價格",
  "sku": "型號",
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeProductSpace(space: string | undefined): string {
  return normalizeSpace(space ?? DEFAULT_PRODUCT_SPACE);
}

export function normalizeSku(sku: string): string {
  const value = String(sku ?? "").trim();
  if (!value) throw new Error("Product sku is required");
  if (value.length > MAX_SKU_LENGTH) {
    throw new Error(`Product sku is too long (max ${MAX_SKU_LENGTH} characters)`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Product sku contains control characters");
  }
  return value;
}

function normalizeName(name: string): string {
  const value = name.trim();
  if (!value) throw new Error("Product name is required");
  if (value.length > MAX_NAME_LENGTH) {
    throw new Error(`Product name is too long (max ${MAX_NAME_LENGTH} characters)`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("Product name contains control characters");
  return value;
}

function normalizeOptionalText(
  value: string | null | undefined,
  max: number,
  label: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > max) throw new Error(`${label} is too long (max ${max} characters)`);
  if (/[\u0000-\u001f\u007f]/.test(text.replace(/\n/g, ""))) {
    throw new Error(`${label} contains control characters`);
  }
  return text;
}

export function productIdFor(space: string, sku: string): string {
  return `prd_${sha256(`${normalizeProductSpace(space)}\u0000${normalizeSku(sku).toLowerCase()}`).slice(0, 20)}`;
}

function normalizeSpecs(
  specs: Record<string, string | null> | undefined,
): Record<string, string | null> | undefined {
  if (specs === undefined) return undefined;
  if (!specs || typeof specs !== "object" || Array.isArray(specs)) {
    throw new Error("Product specs must be an object of string values");
  }
  const entries = Object.entries(specs);
  if (entries.length > MAX_SPECS) throw new Error(`Too many product specs (max ${MAX_SPECS})`);
  const out: Record<string, string | null> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key) throw new Error("Product spec key is required");
    if (key.length > MAX_SPEC_KEY_LENGTH) {
      throw new Error(`Product spec key is too long (max ${MAX_SPEC_KEY_LENGTH} characters)`);
    }
    if (/[\u0000-\u001f\u007f:]/.test(key)) throw new Error("Product spec key contains invalid characters");
    if (rawValue === null) {
      out[key] = null;
      continue;
    }
    if (typeof rawValue !== "string") throw new Error(`Product spec ${key} must be a string or null`);
    const value = rawValue.trim();
    if (value.length > MAX_SPEC_VALUE_LENGTH) {
      throw new Error(`Product spec ${key} is too long (max ${MAX_SPEC_VALUE_LENGTH} characters)`);
    }
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Product spec ${key} contains control characters`);
    out[key] = value;
  }
  return out;
}

function normalizeList(values: string[] | undefined, label: string): string[] | undefined {
  if (values === undefined) return undefined;
  if (!Array.isArray(values)) throw new Error(`Product ${label} must be an array of strings`);
  if (values.length > MAX_LIST_ITEMS) throw new Error(`Too many product ${label} (max ${MAX_LIST_ITEMS})`);
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") throw new Error(`Product ${label} must contain strings`);
    const item = value.trim();
    if (!item) continue;
    if (item.length > MAX_LIST_ITEM_LENGTH) {
      throw new Error(`Product ${label} item is too long (max ${MAX_LIST_ITEM_LENGTH} characters)`);
    }
    if (/[\u0000-\u001f\u007f]/.test(item)) throw new Error(`Product ${label} contains control characters`);
    out.push(item);
  }
  return unique(out);
}

export function normalizePrice(price: ProductPrice | null | undefined): ProductPrice | null | undefined {
  if (price === undefined) return undefined;
  if (price === null) return null;
  if (!price || typeof price !== "object" || Array.isArray(price)) {
    throw new Error("Product price must be { amount, currency } or null");
  }
  const amount = Number(price.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_PRICE) {
    throw new Error("Product price amount is invalid");
  }
  const currency = String(price.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Product price currency must be a 3-letter code");
  return { amount, currency };
}

function validateSpecsRecord(value: unknown, eventId: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid product event ${eventId}: missing specs`);
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") throw new Error(`Invalid product event ${eventId}: bad spec ${key}`);
    out[key] = raw;
  }
  return out;
}

function validateStringList(value: unknown, eventId: string, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Invalid product event ${eventId}: bad ${label}`);
  }
  return value as string[];
}

function productPayload(event: FonsEvent): Record<string, unknown> {
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`Invalid product event ${event.event_id}: payload must be an object`);
  }
  const record = payload as Record<string, unknown>;
  if (record.kind === "blob") {
    throw new Error(`Invalid product event ${event.event_id}: product payload cannot be a blob`);
  }
  return record;
}

function requireString(record: Record<string, unknown>, key: string, eventId: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.length) {
    throw new Error(`Invalid product event ${eventId}: missing ${key}`);
  }
  return value;
}

function requireInt(record: Record<string, unknown>, key: string, eventId: string): number {
  const value = record[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Invalid product event ${eventId}: invalid ${key}`);
  }
  return value as number;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length ? value : undefined;
}

function entryFromEvent(event: FonsEvent): ProductEntry {
  const payload = productPayload(event);
  const productId = requireString(payload, "product_id", event.event_id);
  if (!PRODUCT_ID_RE.test(productId)) {
    throw new Error(`Invalid product event ${event.event_id}: bad product_id`);
  }
  const sku = normalizeSku(requireString(payload, "sku", event.event_id));
  const name = normalizeName(requireString(payload, "name", event.event_id));
  const space = normalizeProductSpace(requireString(payload, "space", event.event_id));
  const status = payload.status;
  if (status !== "active" && status !== "archived") {
    throw new Error(`Invalid product event ${event.event_id}: bad status`);
  }
  const rev = requireInt(payload, "rev", event.event_id);
  const version = requireInt(payload, "version", event.event_id);
  if (rev < 1) throw new Error(`Invalid product event ${event.event_id}: rev must be >= 1`);
  if (version < 1) throw new Error(`Invalid product event ${event.event_id}: version must be >= 1`);
  let price: ProductPrice | undefined;
  if (payload.price !== undefined && payload.price !== null) {
    const raw = payload.price;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Invalid product event ${event.event_id}: bad price`);
    }
    const normalized = normalizePrice(raw as ProductPrice);
    price = normalized ?? undefined;
  }
  const record: ProductRecord = {
    schema: 1,
    product_id: productId,
    sku,
    name,
    space,
    specs: validateSpecsRecord(payload.specs, event.event_id),
    aliases: validateStringList(payload.aliases, event.event_id, "aliases"),
    tags: validateStringList(payload.tags, event.event_id, "tags"),
    status,
    version,
    rev,
    ts_utc: event.ts_utc,
    event_id: event.event_id,
    session_id: event.session_id,
    ...(price ? { price } : {}),
    ...(optionalString(payload, "category") ? { category: optionalString(payload, "category") } : {}),
    ...(optionalString(payload, "brand") ? { brand: optionalString(payload, "brand") } : {}),
    ...(optionalString(payload, "summary") ? { summary: optionalString(payload, "summary") } : {}),
    ...(optionalString(payload, "details") ? { details: optionalString(payload, "details") } : {}),
  };
  if (status === "archived") {
    record.archived_at = event.ts_utc;
    record.archived_event_id = event.event_id;
    const reason = optionalString(payload, "archived_reason");
    if (reason) record.archived_reason = reason;
  }
  return { record, event };
}

function foldProductState(config: FonsConfig): ProductState {
  const latest = new Map<string, ProductEntry>();
  const maxRev = new Map<string, number>();
  const maxVersion = new Map<string, number>();
  const entriesByProduct = new Map<string, ProductEntry[]>();
  const spaces = new Set<string>();
  let events = 0;
  for (const meta of listSessions(config)) {
    let ledger;
    try {
      ledger = getVerifiedSessionReadOnly(config, meta.id);
    } catch (error) {
      throw new Error(
        `Cannot read products: session ${meta.id} failed verification: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const visible = new Set(filterEvents(config, ledger.events).map((event) => event.event_id));
    for (const event of ledger.events) {
      if (event.type !== "product.upsert" && event.type !== "product.archive") continue;
      const entry = entryFromEvent(event);
      const productId = entry.record.product_id;
      maxRev.set(productId, Math.max(maxRev.get(productId) ?? 0, entry.record.rev));
      maxVersion.set(productId, Math.max(maxVersion.get(productId) ?? 0, entry.record.version));
      if (!visible.has(event.event_id)) continue;
      events++;
      spaces.add(entry.record.space);
      const list = entriesByProduct.get(productId) ?? [];
      list.push(entry);
      entriesByProduct.set(productId, list);
    }
  }
  for (const [productId, entries] of entriesByProduct) {
    entries.sort((left, right) => left.record.rev - right.record.rev);
    for (const entry of entries) {
      const existing = latest.get(productId);
      if (existing) {
        if (existing.record.rev === entry.record.rev) {
          throw new Error(`Duplicate product revision ${entry.record.rev} for ${productId}`);
        }
        if (existing.record.rev > entry.record.rev) continue;
      }
      latest.set(productId, entry);
    }
  }
  return { latest, maxRev, maxVersion, events, spaces };
}

export function productsRevision(config: FonsConfig): string {
  const sessions = listSessions(config).map((meta) => {
    let stamp = "missing";
    try {
      const stat = fs.statSync(sessionFile(config, meta.id, "events.jsonl"));
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      // Verification fails closed later; a missing events file is part of the revision.
    }
    return `${meta.id}:${meta.event_count}:${meta.last_seq}:${meta.last_hash}:${stamp}`;
  });
  const tombstones = activeTombstones(config)
    .map((manifest) => sha256(JSON.stringify(manifest)))
    .sort();
  return sha256(JSON.stringify({ sessions, tombstones }));
}

const stateCache = new Map<string, { revision: string; state: ProductState }>();

export function resetProductCaches(): void {
  stateCache.clear();
}

function loadState(config: FonsConfig): ProductState {
  const revision = productsRevision(config);
  const cached = stateCache.get(config.workspaceRoot);
  if (cached && cached.revision === revision) return cached.state;
  const state = foldProductState(config);
  stateCache.set(config.workspaceRoot, { revision, state });
  return state;
}

function invalidateState(config: FonsConfig): void {
  stateCache.delete(config.workspaceRoot);
}

export function latestProducts(
  config: FonsConfig,
  options: { space?: string; includeArchived?: boolean } = {},
): ProductRecord[] {
  const state = loadState(config);
  const space = options.space ? normalizeProductSpace(options.space) : undefined;
  return [...state.latest.values()]
    .map((entry) => entry.record)
    .filter((record) => (options.includeArchived || record.status === "active") && (!space || record.space === space))
    .sort((left, right) => Date.parse(right.ts_utc) - Date.parse(left.ts_utc) || left.name.localeCompare(right.name));
}

export function productsStats(config: FonsConfig): Record<string, unknown> {
  const state = loadState(config);
  const records = [...state.latest.values()].map((entry) => entry.record);
  const active = records.filter((record) => record.status === "active");
  return {
    products: active.length,
    archived: records.length - active.length,
    specs: active.reduce((sum, record) => sum + Object.keys(record.specs).length, 0),
    spaces: [...new Set(active.map((record) => record.space))].sort(),
    events: state.events,
  };
}

function findRecord(state: ProductState, ref: string, space?: string): ProductRecord {
  const value = String(ref ?? "").trim();
  if (!value) throw new Error("Product reference is required");
  if (PRODUCT_ID_RE.test(value)) {
    const entry = state.latest.get(value);
    if (!entry) throw new Error(`Product not found: ${value}`);
    if (space && normalizeProductSpace(space) !== entry.record.space) {
      throw new Error(`Product ${value} is not in space ${space}`);
    }
    return entry.record;
  }
  const normalizedSpace = space ? normalizeProductSpace(space) : undefined;
  if (normalizedSpace) {
    const id = productIdFor(normalizedSpace, value);
    const entry = state.latest.get(id);
    if (!entry) throw new Error(`Product not found: ${value}`);
    return entry.record;
  }
  const matches = [...state.latest.values()]
    .map((entry) => entry.record)
    .filter((record) => record.sku.toLowerCase() === value.toLowerCase());
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Product sku ${value} is ambiguous across spaces; pass a space or product id`);
  }
  throw new Error(`Product not found: ${value}`);
}

export function getProduct(
  config: FonsConfig,
  ref: string,
  options: { space?: string } = {},
): ProductRecord {
  return findRecord(loadState(config), ref, options.space);
}

function resolveCatalogSession(
  config: FonsConfig,
  explicitSessionId?: string,
): { ledger: ReturnType<typeof getSession>; created: boolean } {
  if (explicitSessionId) {
    const ledger = getSession(config, explicitSessionId);
    if (ledger.meta.status !== "open") {
      throw new Error(`Session ${explicitSessionId} is ${ledger.meta.status}; products need an open session`);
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
    title: `Product catalog · ${new Date().toISOString().slice(0, 10)}`,
    tags: ["products", "catalog"],
  });
  return { ledger, created: true };
}

function mergeSpecs(
  existing: Record<string, string> | undefined,
  patch: Record<string, string | null> | undefined,
): Record<string, string> {
  const out: Record<string, string> = { ...(existing ?? {}) };
  if (!patch) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === "") delete out[key];
    else out[key] = value;
  }
  return out;
}

function contentFingerprint(record: ProductContent): string {
  return canonicalJson({
    sku: record.sku,
    name: record.name,
    space: record.space,
    category: record.category ?? null,
    brand: record.brand ?? null,
    summary: record.summary ?? null,
    details: record.details ?? null,
    specs: Object.fromEntries(Object.entries(record.specs).sort(([a], [b]) => a.localeCompare(b))),
    aliases: [...record.aliases].sort(),
    tags: [...record.tags].sort(),
    price: record.price ?? null,
    status: record.status,
  });
}

export function upsertProduct(
  config: FonsConfig,
  input: ProductInput,
  options: { sessionId?: string } = {},
): ProductUpsertResult {
  assertRecordingEnabled(config);
  const sku = normalizeSku(input.sku);
  const space = normalizeProductSpace(input.space);
  const productId = productIdFor(space, sku);
  const normalizedName = input.name === undefined ? undefined : normalizeName(input.name);
  const normalizedSpecs = normalizeSpecs(input.specs);
  const normalizedAliases = normalizeList(input.aliases, "aliases");
  const normalizedTags = normalizeList(input.tags, "tags");
  const normalizedPrice = normalizePrice(input.price);
  const category = normalizeOptionalText(input.category, MAX_LIST_ITEM_LENGTH, "Product category");
  const brand = normalizeOptionalText(input.brand, MAX_LIST_ITEM_LENGTH, "Product brand");
  const summary = normalizeOptionalText(input.summary, MAX_SUMMARY_LENGTH, "Product summary");
  const details = normalizeOptionalText(input.details, MAX_DETAILS_LENGTH, "Product details");
  const changeNote = normalizeOptionalText(input.changeNote, MAX_SUMMARY_LENGTH, "Product change note");

  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "products.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldProductState(config);
    const existingEntry = state.latest.get(productId);
    const existing = existingEntry?.record;
    if (!existing && !normalizedName) throw new Error("Product name is required for a new product");

    const merged: ProductContent = {
      schema: 1,
      product_id: productId,
      sku,
      name: normalizedName ?? existing!.name,
      space,
      specs: mergeSpecs(existing?.specs, normalizedSpecs),
      aliases: normalizedAliases ?? existing?.aliases ?? [],
      tags: normalizedTags ?? existing?.tags ?? [],
      status: "active",
    };
    const categoryValue = input.category === undefined ? existing?.category : category;
    const brandValue = input.brand === undefined ? existing?.brand : brand;
    const summaryValue = input.summary === undefined ? existing?.summary : summary;
    const detailsValue = input.details === undefined ? existing?.details : details;
    const priceValue = input.price === undefined ? existing?.price : normalizedPrice ?? undefined;
    if (categoryValue !== undefined) merged.category = categoryValue;
    if (brandValue !== undefined) merged.brand = brandValue;
    if (summaryValue !== undefined) merged.summary = summaryValue;
    if (detailsValue !== undefined) merged.details = detailsValue;
    if (priceValue !== undefined) merged.price = priceValue;

    const fingerprint = contentFingerprint(merged);
    if (existing && existing.status === "active" && contentFingerprint(existing) === fingerprint) {
      return { product: existing, unchanged: true, session_id: existing.session_id, created_session: false };
    }

    const version = (state.maxVersion.get(productId) ?? existing?.version ?? 0) + 1;
    const rev = (state.maxRev.get(productId) ?? 0) + 1;
    const target = resolveCatalogSession(config, options.sessionId);
    if (target.created) createdSession = target.ledger.meta;
    const event = target.ledger.append(
      "product.upsert",
      {
        ...merged,
        version,
        rev,
        previous_event_id: existing?.event_id,
        change_note: changeNote,
      },
      { internal: true },
    );
    if (!event) throw new Error("Product upsert event was not recorded");
    const record: ProductRecord = {
      ...merged,
      version,
      rev,
      ts_utc: event.ts_utc,
      event_id: event.event_id,
      session_id: event.session_id,
    };
    invalidateState(config);
    return {
      product: record,
      unchanged: false,
      session_id: event.session_id,
      created_session: target.created,
    };
  } finally {
    release();
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Product catalog session (created automatically).",
        });
      } catch {
        // The catalog event is already recorded; closing the helper session is best-effort.
      }
    }
  }
}

export function archiveProduct(
  config: FonsConfig,
  ref: string,
  options: { space?: string; reason?: string; sessionId?: string } = {},
): ProductArchiveResult {
  assertRecordingEnabled(config);
  const reason = normalizeOptionalText(options.reason, MAX_SUMMARY_LENGTH, "Archive reason");
  ensureDir(config.paths.state);
  const release = acquireLock(path.join(config.paths.state, "products.lock"));
  let createdSession: SessionMeta | undefined;
  try {
    const state = foldProductState(config);
    const existing = findRecord(state, ref, options.space);
    if (existing.status === "archived") {
      return { product: existing, unchanged: true, session_id: existing.session_id, created_session: false };
    }
    const rev = (state.maxRev.get(existing.product_id) ?? existing.rev) + 1;
    const target = resolveCatalogSession(config, options.sessionId);
    if (target.created) createdSession = target.ledger.meta;
    const { archived_at: _archivedAt, archived_event_id: _archivedEvent, archived_reason: _archivedReason, ...snapshot } = existing;
    const event = target.ledger.append(
      "product.archive",
      {
        ...snapshot,
        status: "archived",
        rev,
        previous_event_id: existing.event_id,
        archived_reason: reason,
      },
      { internal: true },
    );
    if (!event) throw new Error("Product archive event was not recorded");
    const record: ProductRecord = {
      ...snapshot,
      status: "archived",
      rev,
      ts_utc: event.ts_utc,
      event_id: event.event_id,
      session_id: event.session_id,
      archived_at: event.ts_utc,
      archived_event_id: event.event_id,
      ...(reason ? { archived_reason: reason } : {}),
    };
    invalidateState(config);
    return {
      product: record,
      unchanged: false,
      session_id: event.session_id,
      created_session: target.created,
    };
  } finally {
    release();
    if (createdSession) {
      try {
        closeSession(config, createdSession.id, {
          summary: "Product catalog session (created automatically for an archive).",
        });
      } catch {
        // The archive event is already recorded; closing the helper session is best-effort.
      }
    }
  }
}

function productSearchText(record: ProductRecord): string {
  const specs = Object.entries(record.specs).map(([key, value]) => `${key} ${value}`);
  return [
    record.sku,
    record.name,
    record.category ?? "",
    record.brand ?? "",
    record.summary ?? "",
    record.details ?? "",
    ...record.aliases,
    ...record.tags,
    ...specs,
  ].join("\n");
}

export function searchProducts(
  config: FonsConfig,
  query: string,
  options: { limit?: number; space?: string; includeArchived?: boolean } = {},
): ProductSearchHit[] {
  const text = String(query ?? "").trim();
  if (!text) return [];
  const limit = options.limit ?? 8;
  const space = options.space ? normalizeProductSpace(options.space) : undefined;
  const records = latestProducts(config, { space, includeArchived: options.includeArchived });
  const qTokens = unique(keywordTokens(text)).filter((token) => token.length > 0);
  if (!qTokens.length) return [];
  const prepared = records.map((record) => {
    const tokens = keywordTokens(productSearchText(record));
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    return { record, tf, dl: tokens.length || 1 };
  });
  const df = new Map<string, number>();
  for (const item of prepared) {
    for (const token of item.tf.keys()) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const avgdl = prepared.reduce((sum, item) => sum + item.dl, 0) / Math.max(1, prepared.length);
  const N = Math.max(1, prepared.length);
  const k1 = 1.5;
  const b = 0.75;
  const lower = text.toLowerCase();
  const scored: Array<{ record: ProductRecord; score: number; fields: string[] }> = [];
  for (const item of prepared) {
    const { record } = item;
    let score = 0;
    for (const token of qTokens) {
      const freq = item.tf.get(token) ?? 0;
      if (!freq) continue;
      const n = df.get(token) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (item.dl / Math.max(1, avgdl)))));
    }
    const fields: string[] = [];
    if (record.sku.toLowerCase() === lower) {
      score += 6;
      fields.push("sku");
    } else if (lower.length >= 2 && record.sku.toLowerCase().includes(lower)) {
      score += 3;
      fields.push("sku");
    }
    if (record.name.toLowerCase() === lower) {
      score += 4;
      fields.push("name");
    } else if (record.name.toLowerCase().includes(lower)) {
      score += 2;
      fields.push("name");
    }
    for (const alias of record.aliases) {
      if (alias.toLowerCase() === lower) {
        score += 3;
        fields.push("aliases");
        break;
      }
    }
    for (const token of qTokens) {
      if (record.name.toLowerCase().includes(token)) fields.push("name");
      for (const [key, value] of Object.entries(record.specs)) {
        if (key.toLowerCase().includes(token) || value.toLowerCase().includes(token)) fields.push(`spec:${key}`);
      }
      if ((record.summary ?? "").toLowerCase().includes(token) || (record.details ?? "").toLowerCase().includes(token)) {
        fields.push("details");
      }
    }
    if (score <= 0) continue;
    scored.push({ record, score, fields: unique(fields) });
  }
  scored.sort((left, right) => right.score - left.score || left.record.name.localeCompare(right.record.name));
  return scored.slice(0, limit).map(({ record, score, fields }) => ({
    kind: "product" as const,
    product_id: record.product_id,
    sku: record.sku,
    name: record.name,
    space: record.space,
    status: record.status,
    ...(record.category ? { category: record.category } : {}),
    score: Number(score.toFixed(4)),
    snippet: clip(record.summary || record.details || `${record.name} (${record.sku})`, 320),
    matched_fields: fields,
    ts: record.ts_utc,
    event_id: record.event_id,
    session_id: record.session_id,
  }));
}

// ---------------------------------------------------------------------------
// Natural-language change detection
// ---------------------------------------------------------------------------

function splitSegments(text: string): string[] {
  return text
    .split(/\n+|。|；|;|！|!|？|\?|,(?!\d)|，/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 2);
}

function canonicalSpecKey(raw: string): string | undefined {
  let key = raw.normalize("NFKC").trim();
  key = key.replace(/^(?:商品|產品|产品|品項|品项|規格|规格)\s*[.．:\-]?\s*/u, "").trim();
  if (!key || key.length > MAX_SPEC_KEY_LENGTH) return undefined;
  const lower = key.toLowerCase();
  if (SPEC_SYNONYMS[lower]) return SPEC_SYNONYMS[lower];
  if (SPEC_SYNONYMS[key]) return SPEC_SYNONYMS[key];
  for (const known of SPEC_KEYS) {
    if (known.toLowerCase() === lower) return known;
  }
  for (const known of SPEC_KEYS) {
    if (known.length >= 2 && (lower.includes(known.toLowerCase()) || known.toLowerCase().includes(lower))) {
      return known;
    }
  }
  const prefixed = /^(?:spec|attr|屬性|属性)[.．:\-]([\p{L}\p{N}_ -]{1,48})$/u.exec(key);
  if (prefixed) return prefixed[1].trim();
  return undefined;
}

interface PriceExtraction {
  price: ProductPrice;
  inferredCurrency: boolean;
  reason: string;
}

function parseAmount(raw: string): number | undefined {
  const amount = Number(raw.replaceAll(",", ""));
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_PRICE) return undefined;
  return amount;
}

function currencyFromToken(
  token: string | undefined,
  trailing: string | undefined,
  defaultCurrency: string,
): { currency: string; inferred: boolean; reason: string } {
  const explicit = `${token ?? ""} ${trailing ?? ""}`.trim().toUpperCase();
  if (/NT\$|TWD/.test(explicit)) return { currency: "TWD", inferred: false, reason: "" };
  if (/USD|US\$/.test(explicit)) return { currency: "USD", inferred: false, reason: "" };
  if (/EUR|€/.test(explicit)) return { currency: "EUR", inferred: false, reason: "" };
  if (/CNY|RMB/.test(explicit)) return { currency: "CNY", inferred: false, reason: "" };
  if (/JPY/.test(explicit)) return { currency: "JPY", inferred: false, reason: "" };
  if (/¥/.test(explicit)) {
    return { currency: "CNY", inferred: true, reason: "¥ is ambiguous between CNY and JPY" };
  }
  if (/\$/.test(explicit)) {
    return { currency: defaultCurrency, inferred: true, reason: `$ was mapped to the default currency ${defaultCurrency}` };
  }
  if (/元|塊|美元|美金/.test(explicit)) {
    const currency = /美元|美金/.test(explicit) ? "USD" : defaultCurrency;
    return { currency, inferred: false, reason: "" };
  }
  return { currency: defaultCurrency, inferred: false, reason: "" };
}

function extractPrice(segment: string, defaultCurrency: string): PriceExtraction | undefined {
  const keyword = /(?:價格|售價|定價|價錢|price)\s*(?:是|為|:|：|=|改成|改為|調整為|變成|to)?\s*(NT\$|TWD|USD|US\$|EUR|€|CNY|JPY|¥|\$)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(元|塊|美元|美金|TWD|USD)?/iu.exec(segment);
  if (keyword) {
    const amount = parseAmount(keyword[2]);
    if (amount !== undefined) {
      const currency = currencyFromToken(keyword[1], keyword[3], defaultCurrency);
      return {
        price: { amount, currency: currency.currency },
        inferredCurrency: currency.inferred,
        reason: currency.reason,
      };
    }
  }
  const symbol = /(NT\$|TWD|USD|US\$|EUR|€|CNY|JPY|¥|\$)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/iu.exec(segment);
  if (symbol) {
    const amount = parseAmount(symbol[2]);
    if (amount !== undefined) {
      const currency = currencyFromToken(symbol[1], undefined, defaultCurrency);
      return {
        price: { amount, currency: currency.currency },
        inferredCurrency: currency.inferred,
        reason: currency.reason,
      };
    }
  }
  return undefined;
}

interface SpecExtraction {
  specs: Record<string, string>;
  name?: string;
  category?: string;
  brand?: string;
  summary?: string;
  details?: string;
}

function cleanValue(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/^["'「『]|["'」』]$/gu, "").replace(/[了。.!！]+$/u, "").trim();
}

function extractAttributes(segment: string): SpecExtraction {
  const specs: Record<string, string> = {};
  let name: string | undefined;
  let category: string | undefined;
  let brand: string | undefined;
  let summary: string | undefined;
  let details: string | undefined;

  const change = /([\p{L}\p{N}_ -]{1,24})\s*(?:從|from)\s*([^，,。;；]{1,80}?)\s*(?:改成|改為|调整为|調整為|變成|变成|changed to|is now|set to|to)\s*([^，,。;；]{1,80})/iu.exec(segment);
  if (change) {
    const key = canonicalSpecKey(change[1]);
    const value = cleanValue(change[3]);
    if (key && value && !/^(?:價格|售價|定價|價錢|price)$/iu.test(key)) specs[key] = value;
  }

  const assignment = /^\s*([\p{L}\p{N}_ -]{1,24})\s*(?:[:：=]|是|為|为|is|are|改成|改為|改为|調整為|调整为|變成|变成)\s*(.{1,200})$/iu.exec(segment);
  if (assignment) {
    const rawKey = assignment[1].trim();
    const value = cleanValue(assignment[2]);
    const lowerKey = rawKey.toLowerCase();
    if (/^(?:名稱|名称|name)$/iu.test(rawKey)) name = value;
    else if (/^(?:類別|类别|分類|分类|category)$/iu.test(rawKey)) category = value;
    else if (/^(?:品牌|brand)$/iu.test(rawKey)) brand = value;
    else if (/^(?:摘要|summary)$/iu.test(rawKey)) summary = value;
    else if (/^(?:詳情|详情|描述|說明|说明|details|description)$/iu.test(rawKey)) details = value;
    else if (!/^(?:價格|售價|定價|價錢|price)$/iu.test(lowerKey)) {
      const key = canonicalSpecKey(rawKey);
      if (key && value) specs[key] = value;
    }
  }

  const mutation = /([\p{L}\p{N}_ -]{1,24})\s*(?:改成|改為|改为|調整為|调整为|變成|变成|changed to|is now|set to)\s*([^，,。;；]{1,80})/iu.exec(segment);
  if (mutation) {
    const key = canonicalSpecKey(mutation[1]);
    const value = cleanValue(mutation[2]);
    if (key && value && !/^(?:名稱|名称|name|價格|售價|定價|價錢|price)$/iu.test(key)) specs[key] = value;
  }

  return { specs, name, category, brand, summary, details };
}

function extractSku(segment: string): string | undefined {
  const explicit = /(?:sku|型號|型号|品號|品号|貨號|货号|model)\s*(?:[:：#=]|是|為|为)?\s*([A-Za-z0-9][A-Za-z0-9._-]{1,63})/iu.exec(segment);
  if (explicit) return explicit[1];
  const token = /(?:^|[\s（(])([A-Z][A-Z0-9]*[-_]?\d{2,}[A-Z0-9_-]*)(?=$|[\s，,。;；)）])/u.exec(segment);
  return token ? token[1] : undefined;
}

interface KnownMatch {
  record?: ProductRecord;
  by: ProductDetectionMatch["by"];
  ambiguous: boolean;
}

function matchKnownProduct(segment: string, records: ProductRecord[], space?: string): KnownMatch {
  const candidates = space ? records.filter((record) => record.space === space) : records;
  const tokens = new Set((segment.match(/[A-Za-z0-9][A-Za-z0-9._-]{2,63}/g) ?? []).map((token) => token.toLowerCase()));
  const skuMatches = candidates.filter((record) => tokens.has(record.sku.toLowerCase()));
  if (skuMatches.length === 1) return { record: skuMatches[0], by: "sku", ambiguous: false };
  if (skuMatches.length > 1) {
    return { record: skuMatches.sort((a, b) => a.product_id.localeCompare(b.product_id))[0], by: "sku", ambiguous: true };
  }
  const lower = segment.toLowerCase();
  let best: { record: ProductRecord; by: "name" | "alias"; length: number } | undefined;
  const ambiguousNames = new Set<string>();
  for (const record of candidates) {
    const names: Array<{ value: string; by: "name" | "alias" }> = [
      { value: record.name, by: "name" },
      ...record.aliases.map((alias) => ({ value: alias, by: "alias" as const })),
    ];
    for (const candidate of names) {
      const value = candidate.value.trim();
      if (value.length < 2) continue;
      if (/^[a-z0-9 ._-]+$/i.test(value) && value.length < 4) continue;
      if (!lower.includes(value.toLowerCase())) continue;
      if (best && best.length === value.length && best.record.name !== record.name) ambiguousNames.add(record.name);
      if (!best || value.length > best.length) best = { record, by: candidate.by, length: value.length };
    }
  }
  if (best) {
    return {
      record: best.record,
      by: best.by,
      ambiguous: ambiguousNames.size > 0,
    };
  }
  return { by: "none", ambiguous: false };
}

function containsAny(text: string, words: string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((word) => lower.includes(word.toLowerCase()));
}

function mentionsRecord(text: string, record: ProductRecord): boolean {
  const lower = text.toLowerCase();
  if (lower.includes(record.sku.toLowerCase())) return true;
  return [record.name, ...record.aliases].some((value) => {
    const needle = value.trim().toLowerCase();
    if (needle.length < 2) return false;
    if (/^[a-z0-9 ._-]+$/.test(needle) && needle.length < 4) return false;
    return lower.includes(needle);
  });
}

function singleKnownMatch(
  text: string,
  records: ProductRecord[],
  space?: string,
): KnownMatch | undefined {
  const hit = matchKnownProduct(text, records, space);
  if (hit.by === "none" || hit.ambiguous || !hit.record) return undefined;
  const candidates = space ? records.filter((record) => record.space === space) : records;
  const mentioned = candidates.filter((record) => mentionsRecord(text, record));
  return mentioned.length === 1 ? hit : undefined;
}

function analyzeSegment(
  segment: string,
  records: ProductRecord[],
  options: ProductDetectionOptions,
  fallback?: KnownMatch,
): ProductDetectionCandidate | undefined {
  const defaultCurrency = (options.defaultCurrency ?? "TWD").toUpperCase();
  const minConfidence = options.minConfidence ?? 0.55;
  let known = matchKnownProduct(segment, records, options.space);
  let usedFallback = false;
  if (known.by === "none" && fallback?.record && !fallback.ambiguous) {
    known = fallback;
    usedFallback = true;
  }
  const sku = extractSku(segment);
  const price = extractPrice(segment, defaultCurrency);
  const attributes = extractAttributes(segment);
  const specs = attributes.specs;
  const productWord = containsAny(segment, PRODUCT_WORDS);
  const nonProductWord = containsAny(segment, NON_PRODUCT_WORDS);
  const archive = /(停產|停产|停售|下架|停用|discontinue[ds]?|archiv(?:e|ed))/iu.test(segment);
  const newProduct = /(新增(?:商品|產品|品项|品項|sku)?|新商品|新產品|新产品|新品|add (?:a )?(?:new )?product|new product|new sku)/iu.test(segment);
  const hasPatch = Boolean(
    price ||
      Object.keys(specs).length ||
      attributes.name ||
      attributes.category ||
      attributes.brand ||
      attributes.summary ||
      attributes.details ||
      archive ||
      newProduct,
  );
  if (!hasPatch) return undefined;

  let newName = attributes.name;
  let newSku = sku;
  if (newProduct && !known.record) {
    if (!newName) {
      const match = /(?:新增(?:商品|產品|品项|品項|sku)?|新商品|新產品|新产品|新品|add (?:a )?(?:new )?product|new product|new sku)\s*(?:[:：=]|是|為|为)?\s*(.{2,120})/iu.exec(segment);
      if (match) {
        newName = cleanValue(
          match[1]
            .split(/[，,。;；]|(?:售價|售價|價格|价格|定价|定價|price)/u)[0] ?? "",
        );
      }
    }
    if (!newSku) newSku = extractSku(segment);
  }

  const patch: ProductPatch = {};
  const fields: string[] = [];
  if (known.record) {
    patch.sku = known.record.sku;
    patch.space = known.record.space;
  } else {
    if (newSku) patch.sku = newSku;
    if (options.space) patch.space = normalizeProductSpace(options.space);
    if (newProduct) patch.space = normalizeProductSpace(options.space);
  }
  if (newName) {
    patch.name = newName;
    fields.push("name");
  }
  if (attributes.category) {
    patch.category = attributes.category;
    fields.push("category");
  }
  if (attributes.brand) {
    patch.brand = attributes.brand;
    fields.push("brand");
  }
  if (attributes.summary) {
    patch.summary = attributes.summary;
    fields.push("summary");
  }
  if (attributes.details) {
    patch.details = attributes.details;
    fields.push("details");
  }
  if (Object.keys(specs).length) {
    patch.specs = specs;
    for (const key of Object.keys(specs)) fields.push(`spec:${key}`);
  }
  if (price) {
    patch.price = price.price;
    fields.push("price");
  }

  let kind: ProductChangeKind;
  if (archive) kind = "archive";
  else if (newProduct && !known.record) kind = "new_product";
  else if (price) kind = "price";
  else if (Object.keys(specs).length) kind = "spec";
  else if (attributes.name) kind = "name";
  else if (attributes.details || attributes.summary) kind = "description";
  else if (attributes.category) kind = "category";
  else if (attributes.brand) kind = "brand";
  else kind = "unknown";

  const reasons: string[] = [];
  let confidence = 0.28;
  if (usedFallback) {
    confidence -= 0.08;
    reasons.push("product identified elsewhere in the same text");
  }
  if (known.by === "sku") {
    confidence += 0.34;
    reasons.push(`matched sku ${known.record!.sku}`);
  } else if (known.by === "name") {
    confidence += 0.22;
    reasons.push(`matched product name ${known.record!.name}`);
  } else if (known.by === "alias") {
    confidence += 0.2;
    reasons.push(`matched alias for ${known.record!.name}`);
  } else if (newProduct) {
    confidence += 0.18;
    reasons.push("explicit new-product wording");
    if (newSku) {
      confidence += 0.06;
      reasons.push(`explicit sku ${newSku}`);
    }
  }
  if (price) {
    confidence += 0.18;
    reasons.push(`price ${price.price.amount} ${price.price.currency}`);
    if (price.reason) reasons.push(price.reason);
  }
  if (Object.keys(specs).length) {
    confidence += 0.16;
    reasons.push(`spec change: ${Object.keys(specs).join(", ")}`);
  }
  if (archive) {
    confidence += 0.22;
    reasons.push("archive wording");
  }
  if (attributes.name || attributes.category || attributes.brand || attributes.details || attributes.summary) {
    confidence += 0.1;
  }
  if (productWord) confidence += 0.08;
  if (nonProductWord && !known.record && !newProduct) confidence -= 0.25;
  if (known.ambiguous) {
    confidence -= 0.1;
    reasons.push("multiple catalog entries match this text");
  }
  confidence = Number(clamp(confidence, 0.05, 0.98).toFixed(2));

  const identifiable = Boolean(known.record || (newProduct && (newSku || newName)));
  let shouldStore = identifiable && confidence >= minConfidence;
  if (archive && !known.record && !newSku) shouldStore = false;
  if (!identifiable) {
    reasons.push("no product could be identified; ask for a name or sku");
  }
  if (price?.inferredCurrency) {
    reasons.push("currency inference needs confirmation");
  }
  const requiresConfirmation =
    !shouldStore ||
    confidence < 0.8 ||
    known.ambiguous ||
    Boolean(price?.inferredCurrency) ||
    (kind === "new_product" && !newSku) ||
    (kind === "archive" && !known.record);

  return {
    kind,
    confidence,
    should_store: shouldStore,
    requires_confirmation: requiresConfirmation,
    text: segment,
    patch,
    archive,
    fields: unique(fields),
    matched: {
      ...(known.record ? { product_id: known.record.product_id, sku: known.record.sku, name: known.record.name } : {}),
      by: known.by,
      ambiguous: known.ambiguous,
    },
    reasons,
  };
}

export function detectProductChangesInText(
  text: string,
  records: ProductRecord[] = [],
  options: ProductDetectionOptions = {},
): ProductDetection {
  const source = String(text ?? "").trim();
  if (!source) {
    return {
      classification: "not_product_change",
      should_store: false,
      confidence: 0,
      candidates: [],
      reasons: ["empty text"],
      catalog_size: records.length,
    };
  }
  const maxCandidates = options.maxCandidates ?? 5;
  const candidates: ProductDetectionCandidate[] = [];
  const seen = new Set<string>();
  const segments = splitSegments(source);
  const fallback = singleKnownMatch(source, records, options.space);
  for (const segment of segments) {
    const candidate = analyzeSegment(segment, records, options, fallback);
    if (!candidate) continue;
    const key = `${candidate.matched.product_id ?? candidate.patch.sku ?? "none"}|${candidate.kind}|${candidate.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
    if (candidates.length >= maxCandidates) break;
  }
  const newCandidate = candidates.find((candidate) => candidate.kind === "new_product");
  if (newCandidate) {
    const attached: ProductDetectionCandidate[] = [];
    for (const candidate of candidates) {
      if (candidate === newCandidate || candidate.matched.by !== "none") continue;
      if (candidate.kind === "price" && candidate.patch.price && !newCandidate.patch.price) {
        newCandidate.patch.price = candidate.patch.price;
        newCandidate.fields = unique([...newCandidate.fields, "price"]);
        newCandidate.confidence = Number(
          clamp(newCandidate.confidence + 0.18, 0.05, 0.98).toFixed(2),
        );
        newCandidate.reasons.push("price attributed from the same text");
        attached.push(candidate);
      } else if (candidate.kind === "spec" && candidate.patch.specs) {
        newCandidate.patch.specs = {
          ...(newCandidate.patch.specs ?? {}),
          ...candidate.patch.specs,
        };
        newCandidate.fields = unique([
          ...newCandidate.fields,
          ...candidate.fields.filter((field) => field.startsWith("spec:")),
        ]);
        newCandidate.confidence = Number(
          clamp(newCandidate.confidence + 0.16, 0.05, 0.98).toFixed(2),
        );
        newCandidate.reasons.push("specs attributed from the same text");
        attached.push(candidate);
      }
    }
    for (const candidate of attached) candidates.splice(candidates.indexOf(candidate), 1);
  }
  const shouldStore = candidates.some((candidate) => candidate.should_store);
  const productMention =
    candidates.length > 0 ||
    containsAny(source, PRODUCT_WORDS) ||
    matchKnownProduct(source, records, options.space).by !== "none";
  const classification = shouldStore ? "product_change" : productMention ? "ambiguous" : "not_product_change";
  const confidence = candidates.length
    ? Math.max(...candidates.map((candidate) => candidate.confidence))
    : productMention
      ? 0.2
      : 0;
  const reasons: string[] = [];
  if (classification === "product_change") {
    reasons.push("the text contains a concrete catalog change for an identified product");
  } else if (classification === "ambiguous") {
    reasons.push("the text mentions product information but no attributable catalog change was found");
  } else {
    reasons.push("no product-catalog signal found");
  }
  if (candidates.some((candidate) => candidate.requires_confirmation)) {
    reasons.push("at least one candidate needs confirmation before it is written");
  }
  return {
    classification,
    should_store: shouldStore,
    confidence: Number(confidence.toFixed(2)),
    candidates,
    reasons,
    catalog_size: records.length,
  };
}

export function detectProductChanges(
  config: FonsConfig,
  text: string,
  options: ProductDetectionOptions = {},
): ProductDetection {
  const records = latestProducts(config, { includeArchived: false, space: options.space });
  return detectProductChangesInText(text, records, options);
}
