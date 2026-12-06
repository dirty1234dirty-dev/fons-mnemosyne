import fs from "node:fs";
import path from "node:path";
import type { BlobRef, JsonValue, FonsConfig } from "./types.js";
import { atomicWrite, ensureDir, sha256 } from "./util.js";

const BLOB_ID_RE = /^[a-f0-9]{64}$/;

export function isBlobRef(value: unknown): value is BlobRef {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as BlobRef).kind === "blob" &&
      typeof (value as BlobRef).id === "string",
  );
}

export function assertBlobRef(value: unknown): asserts value is BlobRef {
  if (!isBlobRef(value)) throw new Error("invalid blob reference");
  const ref = value as BlobRef;
  if (
    !BLOB_ID_RE.test(ref.id) ||
    ref.sha256 !== ref.id ||
    !Number.isSafeInteger(ref.bytes) ||
    ref.bytes < 0 ||
    typeof ref.preview !== "string"
  ) {
    throw new Error(`invalid blob reference ${ref.id}`);
  }
}

export function storeBlob(config: FonsConfig, text: string): BlobRef {
  const bytes = Buffer.byteLength(text, "utf8");
  const hash = sha256(text);
  const file = path.join(config.paths.blobs, `${hash}.txt`);
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file);
    if (existing.length === bytes && sha256(existing) === hash) {
      return {
        kind: "blob",
        id: hash,
        bytes,
        sha256: hash,
        preview: text.slice(0, 500),
      };
    }
  }
  ensureDir(config.paths.blobs);
  atomicWrite(file, text);
  return {
    kind: "blob",
    id: hash,
    bytes,
    sha256: hash,
    preview: text.slice(0, 500),
  };
}

export function resolveBlob(config: FonsConfig, ref: BlobRef): string {
  assertBlobRef(ref);
  const bytes = fs.readFileSync(path.join(config.paths.blobs, `${ref.id}.txt`));
  if (bytes.length !== ref.bytes || sha256(bytes) !== ref.sha256) {
    throw new Error(`blob integrity mismatch ${ref.id}`);
  }
  return bytes.toString("utf8");
}

export function maybeBlob(config: FonsConfig, value: unknown, threshold = config.blobThresholdBytes): JsonValue {
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > threshold) {
      return storeBlob(config, value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v) => maybeBlob(config, v, threshold));
  }
  if (value && typeof value === "object") {
    if (isBlobRef(value)) {
      assertBlobRef(value);
      return value;
    }
    const out: Record<string, JsonValue> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[key] = maybeBlob(config, v, threshold);
    }
    return out;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return String(value);
}

export function materialize(config: FonsConfig, value: JsonValue): unknown {
  if (isBlobRef(value)) return resolveBlob(config, value);
  if (Array.isArray(value)) return value.map((v) => materialize(config, v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = materialize(config, v as JsonValue);
    }
    return out;
  }
  return value;
}

export function payloadText(config: FonsConfig, value: JsonValue): string {
  const resolved = materialize(config, value);
  if (typeof resolved === "string") return resolved;
  return JSON.stringify(resolved, null, 2);
}

export function listBlobs(config: FonsConfig): string[] {
  try {
    return fs
      .readdirSync(config.paths.blobs)
      .filter((f) => f.endsWith(".txt") && BLOB_ID_RE.test(f.slice(0, -4)))
      .map((f) => path.join(config.paths.blobs, f));
  } catch {
    return [];
  }
}