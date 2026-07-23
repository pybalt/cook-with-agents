import { parseMergeVerdict } from "../loop/merge-audit-stub.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`merge-audit-verdict selfcheck failed: ${message}`);
  }
}

function runMergeAuditVerdictSelfcheck(): void {
  assert(parseMergeVerdict("noise\nMERGE: pass") === "PASS", "last line should win (case insensitive)");
  assert(parseMergeVerdict("MERGE: FIX\nmore\nMERGE: PASS") === "PASS", "last MERGE line is authoritative");
  assert(parseMergeVerdict("MERGE: rollback_rank") === "ROLLBACK_RANK", "rollback token should parse");
  assert(parseMergeVerdict("no verdict here") === null, "missing verdict must not parse as PASS");
  assert(parseMergeVerdict("MERGE: MAYBE") === null, "unknown token must not parse as PASS");
}

runMergeAuditVerdictSelfcheck();
console.log("merge-audit-verdict selfcheck passed");
