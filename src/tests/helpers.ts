import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureWorkspace, getConfig } from "../core/config.js";
import type { FonsConfig } from "../core/types.js";

export interface TestWorkspace {
  root: string;
  config: FonsConfig;
  cleanup: () => void;
}

/**
 * Every test gets an isolated workspace and data root. `fsync: false` keeps
 * the suite fast; the ledger still uses the same locking and hash chain.
 */
export function makeWorkspace(prefix = "fons-mnemosyne-test-"): TestWorkspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config = getConfig({
    workspaceRoot: root,
    dataRoot: path.join(root, ".fons-mnemosyne"),
    fsync: false,
    minSnapshotIntervalMs: 0,
  });
  ensureWorkspace(config);
  return {
    root,
    config,
    cleanup() {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows can briefly keep a file handle open; the OS temp cleaner
        // will remove the directory later.
      }
    },
  };
}
