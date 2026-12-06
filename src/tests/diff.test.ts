import test from "node:test";
import assert from "node:assert/strict";
import { diffStats, unifiedDiff } from "../core/diff.js";

test("unifiedDiff reports additions, deletions, and a valid hunk", () => {
  const before = "alpha\nbeta\ngamma\n";
  const after = "alpha\nbeta changed\ngamma\ndelta\n";
  const result = unifiedDiff(before, after, "src/example.ts");
  assert.equal(result.additions, 2);
  assert.equal(result.deletions, 1);
  assert.equal(result.truncated, false);
  assert.match(result.diff, /^diff --git a\/src\/example\.ts b\/src\/example\.ts$/m);
  assert.match(result.diff, /^@@ /m);
  assert.match(result.diff, /^-beta$/m);
  assert.match(result.diff, /^\+beta changed$/m);
  assert.match(result.diff, /^\+delta$/m);

  const stats = diffStats(result.diff);
  assert.equal(stats.additions, 2);
  assert.equal(stats.deletions, 1);
});

test("unifiedDiff returns an empty diff for identical input", () => {
  const same = unifiedDiff("one\ntwo\n", "one\ntwo\n", "same.txt");
  assert.equal(same.diff, "");
  assert.equal(same.additions, 0);
  assert.equal(same.deletions, 0);
  assert.equal(same.truncated, false);
});
