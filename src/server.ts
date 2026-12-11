import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FonsConfig } from "./core/types.js";
import { describeConfig } from "./core/config.js";
import {
  checkpointSession,
  closeSession,
  getCurrentSession,
  getCurrentSessionId,
  getSession,
  getVerifiedSessionReadOnly,
  listSessions,
  listVisibleSessions,
  recoverOpenSessions,
  startSession,
} from "./core/sessions.js";
import { pageStats } from "./core/pages.js";
import { RecordingDisabledError, SessionClosedError, assertValidEventType } from "./core/ledger.js";
import { compactOnWorkTypeSwitch } from "./core/segment.js";
import { search, buildContext } from "./core/search.js";
import { buildEvidenceBundle } from "./core/evidence.js";
import { buildHybridMemory, consolidateMemory } from "./core/memory.js";
import { buildCatalog, listSegmentCompactions } from "./core/catalog.js";
import { parseWorkTypeFilter } from "./core/worktypes.js";
import {
  deleteDocument,
  documentsStats,
  getDocument,
  ingestDocuments,
  latestDocuments,
  searchDocuments,
} from "./core/documents.js";
import {
  archiveProduct,
  detectProductChanges,
  getProduct,
  latestProducts,
  productsStats,
  searchProducts,
  upsertProduct,
} from "./core/products.js";
import type { ProductDetectionCandidate, ProductInput } from "./core/products.js";
import {
  archiveMemory,
  createMemory,
  getMemory,
  latestMemories,
  memoryStats,
  searchMemories,
  updateMemory,
} from "./core/memories.js";
import type { MemoryPatch, MemoryStatus } from "./core/memories.js";
import { buildProfile } from "./core/profile.js";
import { buildGraph } from "./core/graph.js";
import { codeSnapshotStats } from "./core/code.js";
import { getFileChange, listFileChanges } from "./core/changes.js";
import { tombstoneSummary } from "./core/visibility.js";
import { visibleSessionView } from "./core/visibility.js";
import { dirExists, readTextFile, resolveTimeRangeInputs } from "./core/util.js";
import {
  ADAPTATION_KINDS,
  confirmAdaptation,
  deleteAdaptation,
  dismissAdaptation,
  getAdaptationStatus,
  listAdaptation,
  proposeAdaptation,
  updateAdaptation,
} from "./core/adaptation.js";
import type { AdaptationKind } from "./core/adaptation.js";

export interface ServerOptions {
  token: string;
  host?: string;
  port?: number;
  bodyLimitBytes?: number;
  allowRemote?: boolean;
}

export interface RunningServer {
  server: http.Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);
const DEFAULT_BODY_LIMIT = 8 * 1024 * 1024;
const COOKIE_NAME = "fons_mnemosyne_ui";

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, message: string, code = "http_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof RecordingDisabledError) {
    return new HttpError(503, "recording is disabled", "recording_disabled");
  }
  if (error instanceof SessionClosedError) {
    return new HttpError(409, error.message, "session_closed");
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/^Document not found|^Session not found|^Product not found|^Memory not found/.test(message)) {
    return new HttpError(404, message);
  }
  if (/^Memory mem_[a-z0-9]+ is (?:archived|superseded)$/.test(message)) {
    return new HttpError(409, message);
  }
  if (
    /^(?:Memory (?:category|title|text|tags|source|limit|update|status must be one of)|Supersedes memory|supersedes must be a memory_id|supersedes would create a cycle|A memory cannot supersede itself|Too many memory)/.test(
      message,
    )
  ) {
    return new HttpError(400, message);
  }
  if (
    /^(?:Product .*(?:required|too long|invalid|must|contains|ambiguous)|Product sku|Product name|Product price|Product spec|Too many product)/.test(
      message,
    )
  ) {
    return new HttpError(400, message);
  }
  if (/^Adaptation (?:candidate|preference) not found:/.test(message)) {
    return new HttpError(404, message);
  }
  if (/^Only one (?:pending )?adaptation candidate is allowed per user problem$|^Too many pending adaptation candidates$/.test(message)) {
    return new HttpError(409, message);
  }
  if (/^Invalid adaptation (?:kind|value|reason|source event|source session)|^Adaptation confirmation requires confirm=true$|^Adaptation source must be an explicit user\.message event$/.test(
      message,
    )
  ) {
    return new HttpError(400, message);
  }
  if (/^Timed out waiting for lock/.test(message)) {
    return new HttpError(503, "memory is busy; retry shortly");
  }
  if (/^Invalid |^Document name is required|^No documents to ingest|is too large|too many chunks|is not in space|need an open session|is reserved for|^Time range is reversed/.test(
      message,
    )
  ) {
    return new HttpError(400, message);
  }
  return new HttpError(500, "internal error");
}

function requireRecording(config: FonsConfig): void {
  if (config.disabled) {
    throw new HttpError(503, "recording is disabled", "recording_disabled");
  }
}

function requireOpenSession(config: FonsConfig, sessionId: string) {
  const ledger = getSession(config, sessionId);
  if (ledger.meta.status !== "open") {
    throw new HttpError(409, "session is not open", "session_closed");
  }
  return ledger;
}

function digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  return crypto.timingSafeEqual(digest(expected), digest(provided));
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

function securityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  securityHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.statusCode = status;
  res.end(data);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  securityHeaders(res);
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.statusCode = status;
  res.end(html);
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const rawType = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (rawType !== "application/json" && !rawType.endsWith("+json")) {
      reject(new HttpError(415, "Content-Type must be application/json"));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new HttpError(413, "Request body too large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as unknown);
      } catch {
        reject(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", () => reject(new HttpError(400, "Request stream error")));
  });
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "Expected a JSON object");
  }
  return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string, max = 4000): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, `${key} must be a string`);
  if (value.length > max) throw new HttpError(400, `${key} is too long`);
  return value;
}

function optionalNumber(body: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = body[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, `${key} must be a finite number`);
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function optionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new HttpError(400, `${label} must be an array of strings`);
  }
  return value as string[];
}

function parseProductSpecs(value: unknown): Record<string, string | null> | undefined {
  if (value === undefined) return undefined;
  const source = asObject(value);
  const specs: Record<string, string | null> = {};
  for (const [key, raw] of Object.entries(source)) {
    if (raw !== null && typeof raw !== "string") {
      throw new HttpError(400, "specs values must be strings or null");
    }
    specs[key] = raw as string | null;
  }
  return specs;
}

function parseProductPrice(value: unknown): ProductInput["price"] | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const price = asObject(value);
  if (typeof price.amount !== "number" || !Number.isFinite(price.amount)) {
    throw new HttpError(400, "price.amount must be a finite number");
  }
  if (typeof price.currency !== "string") throw new HttpError(400, "price.currency must be a string");
  return { amount: price.amount, currency: price.currency };
}

function productInputFromBody(body: Record<string, unknown>): ProductInput {
  const sku = optionalString(body, "sku", 128)?.trim();
  if (!sku) throw new HttpError(400, "sku is required");
  const nullable = (key: string, max: number): string | null | undefined => {
    if (body[key] === null) return null;
    return optionalString(body, key, max);
  };
  return {
    sku,
    name: optionalString(body, "name", 512),
    space: optionalString(body, "space", 64),
    category: nullable("category", 256),
    brand: nullable("brand", 256),
    summary: nullable("summary", 2000),
    details: nullable("details", 20000),
    specs: parseProductSpecs(body.specs),
    aliases: optionalStringArray(body.aliases, "aliases"),
    tags: optionalStringArray(body.tags, "tags"),
    price: parseProductPrice(body.price),
    changeNote: optionalString(body, "change_note", 2000),
  };
}

function applyDetectedCandidate(
  config: FonsConfig,
  candidate: ProductDetectionCandidate,
  sessionId?: string,
): { kind: string; sku: string; product_id: string; unchanged: boolean } | undefined {
  const sku = candidate.patch.sku;
  if (!sku) return undefined;
  if (candidate.kind === "archive") {
    const result = archiveProduct(config, sku, { space: candidate.patch.space, sessionId });
    return {
      kind: "archive",
      sku,
      product_id: result.product.product_id,
      unchanged: result.unchanged,
    };
  }
  const result = upsertProduct(config, { ...candidate.patch, sku } as ProductInput, { sessionId });
  return {
    kind: candidate.kind,
    sku,
    product_id: result.product.product_id,
    unchanged: result.unchanged,
  };
}

function normalizeRange(body: Record<string, unknown>): { from?: string; to?: string } {
  const from = optionalString(body, "from", 80);
  const to = optionalString(body, "to", 80);
  try {
    return resolveTimeRangeInputs(from, to);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error), "invalid_time_range");
  }
}

function bodyWorkType(body: Record<string, unknown>): string | undefined {
  const workType = optionalString(body, "work_type", 200);
  try {
    parseWorkTypeFilter(workType);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
  return workType;
}

function statusSnapshot(config: FonsConfig): Record<string, unknown> {
  const sessions = listVisibleSessions(config);
  const currentId = getCurrentSessionId(config);
  return {
    workspace: {
      id: config.workspaceId,
      root: config.workspaceRoot,
      name: config.workspaceName,
    },
    config: describeConfig(config),
    sessions: {
      total: sessions.length,
      open: sessions.filter((session) => session.status === "open").length,
      current: currentId,
    },
    pages: pageStats(config),
    documents: documentsStats(config),
    code: codeSnapshotStats(config),
    tombstones: tombstoneSummary(config),
  };
}

function publicMemoryHits(
  config: FonsConfig,
  query: string,
  body: Record<string, unknown>,
  from?: string,
  to?: string,
) {
  const limit = optionalNumber(body, "limit", 8, 1, 100);
  return search(config, query, {
    limit,
    from,
    to,
    type: "all",
    ensurePages: false,
    workType: bodyWorkType(body),
  }).map((hit) => ({
    kind: hit.kind,
    id: hit.id,
    session_id: hit.session_id,
    title: hit.title,
    snippet: hit.snippet,
    score: hit.score,
    ts: hit.ts,
    event_ids: hit.event_ids,
    work_type: hit.work_type,
  }));
}

async function handleRequest(
  config: FonsConfig,
  token: string,
  bodyLimit: number,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = url.pathname;
  const method = (req.method ?? "GET").toUpperCase();

  if (pathname === "/" && method === "GET") {
    res.statusCode = 302;
    res.setHeader("Location", "/ui");
    res.end();
    return;
  }

  const isUi = pathname === "/ui" || pathname.startsWith("/ui/");
  if (isUi) {
    if (method !== "GET") {
      sendHtml(res, 405, "<!doctype html><title>Method not allowed</title>");
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const queryToken = url.searchParams.get("token") ?? undefined;
    if (queryToken && tokenMatches(token, queryToken)) {
      securityHeaders(res);
      res.setHeader(
        "Set-Cookie",
        `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/ui; Max-Age=86400`,
      );
      res.statusCode = 303;
      res.setHeader("Location", "/ui");
      res.end();
      return;
    }
    if (!tokenMatches(token, cookies[COOKIE_NAME])) {
      sendHtml(
        res,
        401,
        "<!doctype html><meta charset=utf-8><title>Fons-Mnemosyne's local</title><h1>Token required</h1><p>Open <code>/ui?token=&lt;your token&gt;</code> once; the browser will keep an HttpOnly cookie for this session.</p>",
      );
      return;
    }
    const query = (url.searchParams.get("q") ?? "").slice(0, 200).trim();
    sendHtml(res, 200, renderDashboard(config, query));
    return;
  }

  const auth = req.headers.authorization;
  const bearer = auth && auth.startsWith("Bearer ") ? auth.slice(7).trim() : undefined;
  if (!tokenMatches(token, bearer)) {
    sendJson(res, 401, { error: "Unauthorized", code: "unauthorized" });
    return;
  }

  if (method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true, service: "fons-mnemosyne-local", schema: 1 });
    return;
  }
  if (method === "GET" && pathname === "/v1/status") {
    sendJson(res, 200, statusSnapshot(config));
    return;
  }
  if (method === "GET" && pathname === "/v1/sessions") {
    const openOnly = url.searchParams.get("open") === "1";
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 200;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const sessions = listVisibleSessions(config)
      .filter((session) => !openOnly || session.status === "open")
      .slice(0, Math.max(1, Math.min(1000, Math.floor(limit))));
    sendJson(res, 200, { sessions });
    return;
  }
  if (method === "POST" && pathname === "/v1/sessions") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const rawTags = body.tags;
    if (rawTags !== undefined && (!Array.isArray(rawTags) || rawTags.some((tag) => typeof tag !== "string"))) {
      throw new HttpError(400, "tags must be an array of strings");
    }
    const ledger = startSession(config, {
      title: optionalString(body, "title", 500),
      externalId: optionalString(body, "external_id", 512),
      agent: optionalString(body, "agent", 128),
      model: optionalString(body, "model", 256),
      parentId: optionalString(body, "parent_id", 128),
      tags: (rawTags as string[] | undefined)?.map((tag) => tag.slice(0, 64)),
    });
    sendJson(res, 201, { session: visibleSessionView(config, ledger).meta });
    return;
  }
  if (method === "POST" && pathname === "/v1/sessions/recover") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const sessions = recoverOpenSessions(config, {
      sessionId: optionalString(body, "session_id", 128),
      force: body.force === undefined ? true : body.force === true,
    });
    const latest = sessions.find((session) => session.latest_file) ?? sessions[0];
    sendJson(res, 200, {
      sessions,
      latest_markdown: latest?.latest_file ? readTextFile(latest.latest_file) : undefined,
      latest_full_markdown: latest?.latest_full_markdown_file
        ? readTextFile(latest.latest_full_markdown_file)
        : latest?.full_markdown_file
          ? readTextFile(latest.full_markdown_file)
          : undefined,
    });
    return;
  }
  const sessionMatch = pathname.match(/^\/v1\/sessions\/([^/]+)(?:\/(checkpoint|close))?$/);
  if (sessionMatch && (method === "GET" || method === "POST")) {
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(sessionMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    const action = sessionMatch[2];
    if (method === "GET" && !action) {
      const ledger = getVerifiedSessionReadOnly(config, sessionId, { checkMeta: false });
      sendJson(res, 200, { session: visibleSessionView(config, ledger).meta });
      return;
    }
    if (method !== "POST" || !action) throw new HttpError(405, "Method not allowed");
    const body = asObject(await readJsonBody(req, bodyLimit));
    if (action === "checkpoint") {
      requireRecording(config);
      requireOpenSession(config, sessionId);
      const note = optionalString(body, "note", 4000)?.trim();
      if (!note) throw new HttpError(400, "note is required");
      const result = checkpointSession(
        config,
        sessionId,
        note,
        optionalString(body, "summary", 20_000),
      );
      sendJson(res, 200, result);
      return;
    }
    const status = optionalString(body, "status", 20) ?? "closed";
    if (status !== "closed" && status !== "interrupted") {
      throw new HttpError(400, "status must be closed or interrupted");
    }
    requireRecording(config);
    requireOpenSession(config, sessionId);
    const result = closeSession(config, sessionId, {
      summary: optionalString(body, "summary", 100_000),
      reason: optionalString(body, "reason", 2000),
      status,
    });
    sendJson(res, 200, result);
    return;
  }
  if (method === "GET" && pathname === "/v1/changes") {
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam === null ? 50 : Number(limitParam);
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const flag = (key: string): boolean | undefined => {
      const value = url.searchParams.get(key);
      if (value === null) return undefined;
      return value === "1" || value.toLowerCase() === "true";
    };
    const maxDiffParam = url.searchParams.get("max_diff_chars");
    const maxDiffChars = maxDiffParam === null ? undefined : Number(maxDiffParam);
    if (maxDiffChars !== undefined && !Number.isFinite(maxDiffChars)) {
      throw new HttpError(400, "max_diff_chars must be a number");
    }
    const result = listFileChanges(config, {
      sessionId: url.searchParams.get("session_id") ?? undefined,
      path: url.searchParams.get("path") ?? undefined,
      query: url.searchParams.get("q") ?? url.searchParams.get("query") ?? undefined,
      from: url.searchParams.get("from") ?? undefined,
      to: url.searchParams.get("to") ?? undefined,
      messageId: url.searchParams.get("message_id") ?? undefined,
      callId: url.searchParams.get("call_id") ?? undefined,
      limit,
      includeContent: flag("include_content") === true,
      verify: flag("verify") !== false,
      maxDiffChars,
    });
    sendJson(res, 200, result);
    return;
  }
  const changeMatch = pathname.match(/^\/v1\/changes\/([^/]+)$/);
  if (method === "GET" && changeMatch) {
    let eventId: string;
    try {
      eventId = decodeURIComponent(changeMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    const flag = (key: string): boolean | undefined => {
      const value = url.searchParams.get(key);
      if (value === null) return undefined;
      return value === "1" || value.toLowerCase() === "true";
    };
    const change = getFileChange(config, eventId, {
      sessionId: url.searchParams.get("session_id") ?? undefined,
      includeContent: flag("include_content") !== false,
      verify: flag("verify") !== false,
    });
    if (!change) throw new HttpError(404, "Change not found");
    sendJson(res, 200, { change });
    return;
  }
  if (method === "GET" && pathname === "/v1/catalog") {
    let range: { from?: string; to?: string };
    try {
      range = resolveTimeRangeInputs(
        url.searchParams.get("from") ?? undefined,
        url.searchParams.get("to") ?? undefined,
      );
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error), "invalid_time_range");
    }
    const workType = url.searchParams.get("work_type") ?? undefined;
    try {
      parseWorkTypeFilter(workType);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const granularity = url.searchParams.get("granularity") ?? "day";
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam === null ? 200 : Number(limitParam);
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const ensureParam = url.searchParams.get("ensure");
    const ensure = ensureParam === "1" || ensureParam?.toLowerCase() === "true";
    const result = buildCatalog(config, {
      ...range,
      sessionId: url.searchParams.get("session_id") ?? undefined,
      workType,
      granularity: granularity as "hour" | "day" | "week" | "month",
      limit,
      ensurePages: ensure,
      query: url.searchParams.get("q") ?? url.searchParams.get("query") ?? undefined,
    });
    const segmentCompactions = listSegmentCompactions(config, {
      ...range,
      sessionId: url.searchParams.get("session_id") ?? undefined,
      limit,
      workType,
    });
    sendJson(res, 200, { ...result, segment_compactions: segmentCompactions });
    return;
  }
  if (method === "POST" && pathname === "/v1/search") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const query = optionalString(body, "query", 2000)?.trim() ?? "";
    if (!query) throw new HttpError(400, "query is required");
    const scope = optionalString(body, "scope", 20) ?? "memory";
    if (!["memory", "documents", "all"].includes(scope)) {
      throw new HttpError(400, "scope must be memory, documents, or all");
    }
    const space = optionalString(body, "space", 64);
    const limit = optionalNumber(body, "limit", 8, 1, 100);
    const range = normalizeRange(body);
    const fromMs = range.from ? Date.parse(range.from) : undefined;
    const toMs = range.to ? Date.parse(range.to) : undefined;
    if (scope === "memory") {
      sendJson(res, 200, { scope, memory: publicMemoryHits(config, query, body, range.from, range.to) });
      return;
    }
    if (scope === "documents") {
      sendJson(res, 200, {
        scope,
        documents: searchDocuments(config, query, { limit, space, fromMs, toMs, persist: false }),
      });
      return;
    }
    sendJson(res, 200, {
      scope,
      memory: publicMemoryHits(config, query, body, range.from, range.to),
      documents: searchDocuments(config, query, { limit, space, fromMs, toMs, persist: false }),
    });
    return;
  }
  if (method === "POST" && pathname === "/v1/context") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const query = optionalString(body, "query", 2000)?.trim() ?? "";
    const budget = optionalNumber(body, "budget", 3000, 128, 100000);
    const range = normalizeRange(body);
    sendJson(res, 200, buildContext(config, query, {
      budget,
      ...range,
      ensurePages: false,
      workType: bodyWorkType(body),
    }));
    return;
  }
  if (method === "POST" && pathname === "/v1/memory") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const query = optionalString(body, "query", 2000)?.trim() ?? "";
    const budget = optionalNumber(body, "budget", 3000, 0, 100000);
    const limit = optionalNumber(body, "limit", 8, 1, 100);
    const range = normalizeRange(body);
    sendJson(res, 200, buildHybridMemory(config, query, {
      budget,
      limit,
      sessionId: optionalString(body, "session_id", 128),
      ...range,
      ensurePages: false,
      workType: bodyWorkType(body),
    }));
    return;
  }
  if (method === "POST" && pathname === "/v1/memory/consolidate") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const limit = optionalNumber(body, "limit", 50, 1, 200);
    const range = normalizeRange(body);
    sendJson(res, 200, consolidateMemory(config, {
      query: optionalString(body, "query", 6000),
      limit,
      sessionId: optionalString(body, "session_id", 128),
      ...range,
      ensurePages: false,
      workType: bodyWorkType(body),
    }));
    return;
  }
  if (method === "POST" && pathname === "/v1/evidence") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const query = optionalString(body, "query", 2000)?.trim() ?? "";
    if (!query) throw new HttpError(400, "query is required");
    const budget = optionalNumber(body, "budget", 1200, 128, 100000);
    const limit = optionalNumber(body, "limit", 12, 1, 50);
    const range = normalizeRange(body);
    sendJson(res, 200, buildEvidenceBundle(config, query, { budget, limit, ...range }));
    return;
  }
  if (method === "POST" && pathname === "/v1/records") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const content = optionalString(body, "content", bodyLimit);
    const payload = body.payload;
    if (content !== undefined && payload !== undefined) {
      throw new HttpError(400, "content and payload are mutually exclusive");
    }
    if (content === "" || (content === undefined && (!payload || typeof payload !== "object" || Array.isArray(payload)))) {
      throw new HttpError(400, "content or payload object is required");
    }
    const type = optionalString(body, "type", 64) ?? "note";
    try {
      assertValidEventType(type);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    requireRecording(config);
    const requestedSession = optionalString(body, "session_id", 128);
    let sessionId = requestedSession;
    if (sessionId) {
      requireOpenSession(config, sessionId);
    } else {
      const current = getCurrentSession(config);
      if (!current || current.status !== "open") {
        throw new HttpError(
          409,
          "No open session; start one with fons-mnemosyne session start",
          "no_open_session",
        );
      }
      sessionId = current.id;
    }
    const dedupeKey = optionalString(body, "dedupe_key", 512);
    const ledger = getSession(config, sessionId);
    if (type === "user.message" && content !== undefined && !ledger.hasDedupeKey(dedupeKey)) {
      compactOnWorkTypeSwitch(config, ledger, content);
    }
    const event = ledger.append(
      type,
      content !== undefined ? { text: content, source: "api" } : payload,
      { dedupeKey },
    );
    if (!event) {
      if (!dedupeKey) throw new HttpError(500, "Event was not recorded");
      sendJson(res, 200, {
        event_id: null,
        session_id: sessionId,
        type,
        ts_utc: null,
        duplicate: true,
        dedupe_key: dedupeKey,
      });
      return;
    }
    sendJson(res, 201, {
      event_id: event.event_id,
      session_id: event.session_id,
      type: event.type,
      ts_utc: event.ts_utc,
      duplicate: false,
      ...(dedupeKey ? { dedupe_key: dedupeKey } : {}),
    });
    return;
  }
  if (method === "POST" && pathname === "/v1/ingest") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const rawItems = Array.isArray(body.documents) ? body.documents : [body];
    if (rawItems.length > 200) throw new HttpError(400, "At most 200 documents per request");
    const inputs = rawItems.map((item) => {
      const record = asObject(item);
      const name = optionalString(record, "name", 512);
      const content = optionalString(record, "content", bodyLimit);
      if (!name || content === undefined) throw new HttpError(400, "Each document needs name and content");
      return {
        name,
        content,
        space: optionalString(record, "space", 64),
        externalId: optionalString(record, "id", 512),
        mediaType: optionalString(record, "media_type", 128),
      };
    });
    const result = ingestDocuments(config, inputs);
    sendJson(res, 201, {
      session_id: result.session_id,
      created_session: result.created_session,
      results: result.results.map((entry) => ({
        document: entry.document,
        unchanged: entry.unchanged,
      })),
    });
    return;
  }
  if (method === "GET" && pathname === "/v1/documents") {
    const space = url.searchParams.get("space") ?? undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 100;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const includeDeleted = url.searchParams.get("include_deleted") === "1";
    const records = latestDocuments(config, {
      space,
      includeDeleted,
    }).slice(0, Math.max(1, Math.min(500, Math.floor(limit))));
    sendJson(res, 200, { documents: records, stats: documentsStats(config) });
    return;
  }
  const docMatch = pathname.match(/^\/v1\/documents\/([^/]+)$/);
  if (docMatch && (method === "GET" || method === "DELETE")) {
    let docId: string;
    try {
      docId = decodeURIComponent(docMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    const space = url.searchParams.get("space") ?? undefined;
    if (method === "GET") {
      const includeContent = url.searchParams.get("content") === "1";
      sendJson(res, 200, getDocument(config, docId, { space, includeContent }));
      return;
    }
    if (method === "DELETE") requireRecording(config);
    sendJson(res, 200, { document: deleteDocument(config, docId, { space }) });
    return;
  }
  if (method === "GET" && pathname === "/v1/products") {
    const space = url.searchParams.get("space") ?? undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 100;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const includeArchived = url.searchParams.get("include_archived") === "1";
    const records = latestProducts(config, { space, includeArchived }).slice(
      0,
      Math.max(1, Math.min(500, Math.floor(limit))),
    );
    sendJson(res, 200, { products: records, stats: productsStats(config) });
    return;
  }
  if (method === "POST" && pathname === "/v1/products") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const sessionId = optionalString(body, "session_id", 160) || undefined;
    const result = upsertProduct(config, productInputFromBody(body), { sessionId });
    sendJson(res, result.unchanged ? 200 : 201, result);
    return;
  }
  if (method === "POST" && pathname === "/v1/products/detect") {
    const body = asObject(await readJsonBody(req, bodyLimit));
    const text = optionalString(body, "text", bodyLimit);
    if (!text || !text.trim()) throw new HttpError(400, "text is required");
    const space = optionalString(body, "space", 64);
    let minConfidence: number | undefined;
    if (body.min_confidence !== undefined) {
      if (typeof body.min_confidence !== "number" || !Number.isFinite(body.min_confidence)) {
        throw new HttpError(400, "min_confidence must be a finite number");
      }
      minConfidence = Math.max(0, Math.min(1, body.min_confidence));
    }
    const detection = detectProductChanges(config, text, {
      space,
      defaultCurrency: optionalString(body, "default_currency", 8),
      minConfidence,
    });
    const apply = body.apply === true;
    if (!apply) {
      sendJson(res, 200, { detection, applied: [], skipped: [] });
      return;
    }
    requireRecording(config);
    const confirm = body.confirm === true;
    const sessionId = optionalString(body, "session_id", 160) || undefined;
    const applied: Array<{ kind: string; sku: string; product_id: string; unchanged: boolean }> = [];
    const skipped: string[] = [];
    for (const candidate of detection.candidates) {
      if (!candidate.should_store && !confirm) {
        skipped.push(`${candidate.kind}: needs confirmation`);
        continue;
      }
      if (candidate.requires_confirmation && !confirm) {
        skipped.push(`${candidate.kind}: needs confirm=true`);
        continue;
      }
      const result = applyDetectedCandidate(config, candidate, sessionId);
      if (result) applied.push(result);
      else skipped.push(`${candidate.kind}: no sku`);
    }
    sendJson(res, applied.length ? 201 : 200, { detection, applied, skipped });
    return;
  }
  if (method === "GET" && pathname === "/v1/products/search") {
    const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? "";
    const space = url.searchParams.get("space") ?? undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 20;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const hits = searchProducts(config, query, {
      space,
      limit: Math.max(1, Math.min(100, Math.floor(limit))),
      includeArchived: url.searchParams.get("include_archived") === "1",
    });
    sendJson(res, 200, { query, hits });
    return;
  }
  const productMatch = pathname.match(/^\/v1\/products\/([^/]+)$/);
  if (productMatch && (method === "GET" || method === "DELETE")) {
    let ref: string;
    try {
      ref = decodeURIComponent(productMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    const space = url.searchParams.get("space") ?? undefined;
    if (method === "GET") {
      sendJson(res, 200, { product: getProduct(config, ref, { space }) });
      return;
    }
    requireRecording(config);
    const hasBody =
      Number(req.headers["content-length"] ?? 0) > 0 || Boolean(req.headers["transfer-encoding"]);
    const body = hasBody ? asObject(await readJsonBody(req, bodyLimit)) : {};
    const sessionId = optionalString(body, "session_id", 160) || undefined;
    const result = archiveProduct(config, ref, {
      space,
      reason: optionalString(body, "reason", 2000),
      sessionId,
    });
    sendJson(res, 200, result);
    return;
  }
  if (method === "GET" && pathname === "/v1/memories") {
    const query = url.searchParams.get("query") ?? url.searchParams.get("q") ?? "";
    const category = url.searchParams.get("category") ?? undefined;
    const status = (url.searchParams.get("status") ?? undefined) as MemoryStatus | "all" | undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 50;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    if (query.trim()) {
      const hits = searchMemories(config, query, { category, status, limit: boundedLimit });
      sendJson(res, 200, { query, hits, stats: memoryStats(config) });
      return;
    }
    sendJson(res, 200, {
      memories: latestMemories(config, { category, status, limit: boundedLimit }),
      stats: memoryStats(config),
    });
    return;
  }
  if (method === "POST" && pathname === "/v1/memories") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const action = optionalString(body, "action", 20) ?? "create";
    const sessionId = optionalString(body, "session_id", 160) || undefined;
    if (action === "create") {
      const result = createMemory(
        config,
        {
          category: optionalString(body, "category", 64),
          title: optionalString(body, "title", 4000) ?? "",
          text: optionalString(body, "text", 4000) ?? "",
          tags: optionalStringArray(body.tags, "tags"),
          source: optionalString(body, "source", 200),
          supersedes: optionalString(body, "supersedes", 64),
        },
        { sessionId },
      );
      sendJson(res, result.unchanged ? 200 : 201, result);
      return;
    }
    if (action === "update") {
      const memoryId = optionalString(body, "memory_id", 64);
      if (!memoryId) throw new HttpError(400, "memory_id is required for update");
      const patch: MemoryPatch = {};
      if ("category" in body) patch.category = optionalString(body, "category", 64);
      if ("title" in body) patch.title = optionalString(body, "title", 4000);
      if ("text" in body) patch.text = optionalString(body, "text", 4000);
      if ("tags" in body) patch.tags = optionalStringArray(body.tags, "tags");
      if ("source" in body) patch.source = body.source === null ? null : optionalString(body, "source", 200);
      if ("supersedes" in body) {
        patch.supersedes = body.supersedes === null ? null : optionalString(body, "supersedes", 64);
      }
      const result = updateMemory(config, memoryId, patch, { sessionId });
      sendJson(res, result.unchanged ? 200 : 201, result);
      return;
    }
    if (action === "archive") {
      const memoryId = optionalString(body, "memory_id", 64);
      if (!memoryId) throw new HttpError(400, "memory_id is required for archive");
      const result = archiveMemory(config, memoryId, {
        reason: optionalString(body, "reason", 500),
        sessionId,
      });
      sendJson(res, result.unchanged ? 200 : 201, result);
      return;
    }
    throw new HttpError(400, "action must be create, update, or archive");
  }
  const memoryMatch = pathname.match(/^\/v1\/memories\/([^/]+)$/);
  if (memoryMatch && (method === "GET" || method === "DELETE")) {
    let memoryId: string;
    try {
      memoryId = decodeURIComponent(memoryMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    if (method === "GET") {
      sendJson(res, 200, { memory: getMemory(config, memoryId) });
      return;
    }
    requireRecording(config);
    const hasBody =
      Number(req.headers["content-length"] ?? 0) > 0 || Boolean(req.headers["transfer-encoding"]);
    const body = hasBody ? asObject(await readJsonBody(req, bodyLimit)) : {};
    const sessionId = optionalString(body, "session_id", 160) || undefined;
    const result = archiveMemory(config, memoryId, {
      reason: optionalString(body, "reason", 500),
      sessionId,
    });
    sendJson(res, 200, result);
    return;
  }
  if (method === "GET" && pathname === "/v1/profile") {
    sendJson(res, 200, buildProfile(config, { ensure: false }));
    return;
  }
  if (method === "GET" && pathname === "/v1/graph") {
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 200;
    if (!Number.isFinite(limit)) throw new HttpError(400, "limit must be a number");
    sendJson(res, 200, buildGraph(config, {
      limit: Math.max(1, Math.min(2000, Math.floor(limit))),
      ensure: false,
    }));
    return;
  }
  if (method === "GET" && pathname === "/v1/adaptation/status") {
    sendJson(res, 200, { status: getAdaptationStatus(config) });
    return;
  }
  if (method === "GET" && pathname === "/v1/adaptation") {
    sendJson(res, 200, listAdaptation(config));
    return;
  }
  if (method === "POST" && pathname === "/v1/adaptation/candidates") {
    requireRecording(config);
    const body = asObject(await readJsonBody(req, bodyLimit));
    const kind = optionalString(body, "kind", 64)?.trim();
    const value = optionalString(body, "value", 4000);
    const reason = optionalString(body, "reason", 4000);
    const sourceEventId = optionalString(body, "source_event_id", 160)?.trim();
    const sourceSessionId = optionalString(body, "source_session_id", 160)?.trim() || undefined;
    if (!kind || !value || !reason || !sourceEventId) {
      throw new HttpError(400, "kind, value, reason, and source_event_id are required");
    }
    if (!(ADAPTATION_KINDS as readonly string[]).includes(kind)) {
      throw new HttpError(400, "Invalid adaptation kind");
    }
    const candidate = proposeAdaptation(config, {
      kind: kind as AdaptationKind,
      value,
      reason,
      source_event_id: sourceEventId,
      ...(sourceSessionId === undefined ? {} : { source_session_id: sourceSessionId }),
    });
    sendJson(res, 201, { candidate });
    return;
  }
  const candidateMatch = pathname.match(/^\/v1\/adaptation\/candidates\/([^/]+)(?:\/(confirm))?$/);
  if (candidateMatch && (method === "POST" || method === "DELETE")) {
    let candidateId: string;
    try {
      candidateId = decodeURIComponent(candidateMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    if (!candidateId || candidateId.length > 160) {
      throw new HttpError(400, "Invalid adaptation candidate id");
    }
    const action = candidateMatch[2];
    if (method === "POST" && action === "confirm") {
      requireRecording(config);
      const body = asObject(await readJsonBody(req, bodyLimit));
      if (body.confirm !== true) {
        throw new HttpError(400, "Adaptation confirmation requires confirm=true");
      }
      if (body.value === null) throw new HttpError(400, "value must be a string");
      const value = optionalString(body, "value", 4000);
      const result = confirmAdaptation(config, candidateId, {
        confirm: true,
        ...(value === undefined ? {} : { value }),
      });
      sendJson(res, 200, result);
      return;
    }
    if (method !== "DELETE" || action) throw new HttpError(405, "Method not allowed");
    requireRecording(config);
    sendJson(res, 200, { candidate: dismissAdaptation(config, candidateId) });
    return;
  }
  const preferenceMatch = pathname.match(/^\/v1\/adaptation\/preferences\/([^/]+)$/);
  if (preferenceMatch && (method === "PATCH" || method === "DELETE")) {
    let preferenceId: string;
    try {
      preferenceId = decodeURIComponent(preferenceMatch[1]);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    if (!preferenceId || preferenceId.length > 160) {
      throw new HttpError(400, "Invalid adaptation preference id");
    }
    requireRecording(config);
    if (method === "PATCH") {
      const body = asObject(await readJsonBody(req, bodyLimit));
      const value = optionalString(body, "value", 4000);
      if (!value) throw new HttpError(400, "value is required");
      const sourceEventId = optionalString(body, "source_event_id", 160)?.trim();
      const sourceSessionId = optionalString(body, "source_session_id", 160)?.trim() || undefined;
      const preference = updateAdaptation(config, preferenceId, {
        value,
        ...(sourceEventId === undefined ? {} : { source_event_id: sourceEventId }),
        ...(sourceSessionId === undefined ? {} : { source_session_id: sourceSessionId }),
      });
      sendJson(res, 200, { preference });
      return;
    }
    sendJson(res, 200, deleteAdaptation(config, preferenceId));
    return;
  }
  sendJson(res, 404, { error: "Not found", code: "not_found" });
}

function renderDashboard(config: FonsConfig, query: string): string {
  const status = statusSnapshot(config);
  const docs = latestDocuments(config).slice(0, 50);
  const sessions = listSessions(config).slice(0, 20);
  const docsInfo = status.documents as Record<string, unknown>;
  const pagesInfo = status.pages as Record<string, unknown>;
  const lines: string[] = [];
  lines.push("<!doctype html><meta charset=utf-8><title>Fons-Mnemosyne's local</title>");
  lines.push(
    "<style>body{font-family:system-ui,sans-serif;max-width:980px;margin:2rem auto;padding:0 1rem;color:#1c1c1c}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.35rem;text-align:left;font-size:.9rem}code{background:#f2f2f2;padding:.1rem .25rem}h2{margin-top:2rem}input[type=search]{width:70%;padding:.4rem}</style>",
  );
  lines.push("<h1>Fons-Mnemosyne's local</h1>");
  lines.push("<p>Ledger-backed, offline, evidence-gated memory. The dashboard is read-only.</p>");
  lines.push(
    `<p><strong>${escapeHtml(status.sessions && (status.sessions as Record<string, unknown>).total)}</strong> sessions · <strong>${escapeHtml(pagesInfo.pages)}</strong> pages · <strong>${escapeHtml(docsInfo.documents)}</strong> documents · <strong>${escapeHtml((status.code as Record<string, unknown>).snapshots)}</strong> code snapshots</p>`,
  );
  lines.push(
    `<form method="get" action="/ui"><input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search memory and documents"><button type="submit">Search</button></form>`,
  );
  if (query) {
    const memory = search(config, query, { limit: 5, type: "all", ensurePages: false });
    const documents = searchDocuments(config, query, { limit: 5, persist: false });
    lines.push(`<h2>Results for “${escapeHtml(query)}”</h2>`);
    lines.push("<h3>Memory</h3>");
    if (!memory.length) lines.push("<p>No matches.</p>");
    for (const hit of memory) {
      lines.push(
        `<p><code>${escapeHtml(hit.kind)}</code> ${escapeHtml(hit.title ?? hit.id)} <small>${escapeHtml(hit.ts ?? "")}</small><br>${escapeHtml(hit.snippet)}</p>`,
      );
    }
    lines.push("<h3>Documents</h3>");
    if (!documents.length) lines.push("<p>No matches.</p>");
    for (const hit of documents) {
      lines.push(
        `<p>${escapeHtml(hit.name)} <small>${escapeHtml(hit.space)} · v${escapeHtml(hit.version)} · chunk ${escapeHtml(hit.chunk_index)}</small><br>${escapeHtml(hit.snippet)}</p>`,
      );
    }
  }
  lines.push("<h2>Sessions</h2><table><tr><th>Session</th><th>Status</th><th>Title</th></tr>");
  for (const session of sessions) {
    lines.push(
      `<tr><td><code>${escapeHtml(session.id)}</code></td><td>${escapeHtml(session.status)}</td><td>${escapeHtml(session.title)}</td></tr>`,
    );
  }
  lines.push("</table>");
  lines.push("<h2>Documents</h2><table><tr><th>Document</th><th>Space</th><th>Chunks</th><th>Version</th></tr>");
  for (const doc of docs) {
    lines.push(
      `<tr><td>${escapeHtml(doc.name)}<br><small><code>${escapeHtml(doc.doc_id)}</code></small></td><td>${escapeHtml(doc.space)}</td><td>${escapeHtml(doc.chunks)}</td><td>${escapeHtml(doc.version)}</td></tr>`,
    );
  }
  lines.push("</table>");
  return lines.join("\n");
}

export async function startHttpServer(config: FonsConfig, options: ServerOptions): Promise<RunningServer> {
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host) && !options.allowRemote) {
    throw new Error(`Refusing to bind ${host}: the local API is loopback-only unless allowRemote is set`);
  }
  if (typeof options.token !== "string" || options.token.length < 16) {
    throw new Error("API token must be at least 16 characters");
  }
  const bodyLimit = options.bodyLimitBytes ?? DEFAULT_BODY_LIMIT;
  if (!config.disabled && dirExists(config.dataRoot)) {
    recoverOpenSessions(config, { force: true });
  }
  const server = http.createServer((req, res) => {
    void handleRequest(config, options.token, bodyLimit, req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const httpError = toHttpError(error);
      sendJson(res, httpError.status, { error: httpError.message, code: httpError.code });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(options.port ?? 0, host, () => {
      server.removeListener("error", onError);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        server,
        host,
        port,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
  });
}