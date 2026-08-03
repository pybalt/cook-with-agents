import { markPlanSliceComplete, parseVerdict } from "../kitchen/state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`harness-contract selfcheck failed: ${message}`);
    }
}
function runHarnessContractSelfcheck() {
    const lastWins = [
        "Step looks good overall.",
        "An earlier line mentions VERDICT: PASS in prose only.",
        "VERDICT: FAIL",
        "Still working.",
        "VERDICT: PASS",
    ].join("\n");
    assert(parseVerdict(lastWins) === "PASS", "last VERDICT line should win");
    assert(parseVerdict("no verdict in this text") === null, "missing verdict should be null");
    const trailingDone = ["Review complete.", "VERDICT: DONE"].join("\n");
    assert(parseVerdict(trailingDone) === "DONE", "trailing VERDICT: DONE should parse");
    const proseOnly = [
        "The cook noted VERDICT in discussion but did not emit a verdict line.",
        "VERDICT: FAIL",
    ].join("\n");
    assert(parseVerdict(proseOnly) === "FAIL", "line-form VERDICT should still parse");
    const plan = [
        "# Plan",
        "- [x] Step 0: mise en place",
        "- [ ] Step 6: plate the API",
        "",
        "## Current Step",
        "Step 6: plate the API",
        "Files: src/loop.ts",
        "Acceptance criteria:",
        "- close the loop",
        "",
    ].join("\n");
    const finalized = markPlanSliceComplete(plan, 6, { finalize: true });
    assert(finalized.includes("- [x] Step 6:"), "DONE must mark current step [x]");
    assert(finalized.includes("(none — recipe complete)"), "DONE must clear Current Step to recipe-complete");
    assert(!finalized.includes("- [ ] Step 6:"), "current step must not stay unchecked");
    assert(!finalized.includes("## Current Slice"), "finalize must not leave Current Slice heading");
}
runHarnessContractSelfcheck();
//# sourceMappingURL=harness-contract.selfcheck.js.map