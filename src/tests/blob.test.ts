import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { BlobRef } from "../core/types.js";
import { listBlobs, resolveBlob, storeBlob } from "../core/blob.js";
import { makeWorkspace } from "./helpers.js";

test("blob reads reject traversal references and do not fall back to previews", () => {
  const ws = makeWorkspace("fons-mnemosyne-blob-ref-");
  try {
    const outside = path.join(ws.root, "outside-secret.txt");
    fs.writeFileSync(outside, "outside-secret-canary", "utf8");
    const traversal = {
      kind: "blob",
      id: "../../../outside-secret",
      bytes: 21,
      sha256: "a".repeat(64),
      preview: "preview-canary",
    } satisfies BlobRef;
    assert.throws(() => resolveBlob(ws.config, traversal), /invalid blob reference/);

    const stored = storeBlob(ws.config, "verified-content-canary");
    assert.equal(resolveBlob(ws.config, stored), "verified-content-canary");
    fs.writeFileSync(path.join(ws.config.paths.blobs, `${stored.id}.txt`), "tampered", "utf8");
    assert.throws(() => resolveBlob(ws.config, stored), /blob integrity mismatch/);

    fs.rmSync(path.join(ws.config.paths.blobs, `${stored.id}.txt`));
    assert.throws(() => resolveBlob(ws.config, stored), /ENOENT/);
    assert.deepEqual(listBlobs(ws.config), []);
  } finally {
    ws.cleanup();
  }
});

test("blob references with inconsistent metadata are rejected before reading", () => {
  const ws = makeWorkspace("fons-mnemosyne-blob-meta-");
  try {
    const stored = storeBlob(ws.config, "metadata-canary");
    assert.throws(
      () => resolveBlob(ws.config, { ...stored, sha256: "b".repeat(64) }),
      /invalid blob reference/,
    );
    assert.throws(
      () => resolveBlob(ws.config, { ...stored, bytes: -1 }),
      /invalid blob reference/,
    );
    assert.throws(
      () => resolveBlob(ws.config, { ...stored, preview: undefined } as unknown as BlobRef),
      /invalid blob reference/,
    );
  } finally {
    ws.cleanup();
  }
});