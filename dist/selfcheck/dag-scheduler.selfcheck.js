import { parsePlanDag } from "../dag/parse-plan-dag.js";
import { listReadySteps, selectNextRankWave, selectReadyRank } from "../dag/rank-scheduler.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`dag-scheduler selfcheck failed: ${message}`);
    }
}
function runSchedulerSelfcheck() {
    const diamondPlan = [
        "# Plan",
        "- [x] Step 0: root (id: root)",
        "- [ ] Step 1: left (id: left) depends_on: [root]",
        "- [ ] Step 2: right (id: right) depends_on: [root]",
        "- [ ] Step 3: join (id: join) depends_on: [left, right]",
        "",
    ].join("\n");
    const steps = parsePlanDag(diamondPlan);
    const waveOne = selectReadyRank(steps, new Set(), 4);
    assert(waveOne.length === 2, "checked root should unlock left and right");
    assert(waveOne[0].id === "left" && waveOne[1].id === "right", "ready rank should preserve plan order");
    const afterRoot = selectReadyRank(steps, new Set(["root"]), 4);
    assert(afterRoot.length === 2, "completedIds containing root should still ready left and right");
    const afterSides = selectReadyRank(steps, new Set(["root", "left", "right"]), 4);
    assert(afterSides.length === 1 && afterSides[0].id === "join", "after sides, join should be ready");
    const fanOutPlan = [
        "# Plan",
        "- [x] Step 0: hub (id: hub)",
        "- [ ] Step 1: a (id: a) depends_on: [hub]",
        "- [ ] Step 2: b (id: b) depends_on: [hub]",
        "- [ ] Step 3: c (id: c) depends_on: [hub]",
        "- [ ] Step 4: d (id: d) depends_on: [hub]",
        "- [ ] Step 5: e (id: e) depends_on: [hub]",
        "",
    ].join("\n");
    const fanOut = parsePlanDag(fanOutPlan);
    const capped = selectReadyRank(fanOut, new Set(["hub"]), 2);
    assert(capped.length === 2, "maxParallelSteps should cap ready rank width");
    assert(capped[0].id === "a" && capped[1].id === "b", "capped rank should take first ready steps in plan order");
    const remainingAfterWave = listReadySteps(fanOut, new Set(["hub", "a", "b"]));
    assert(remainingAfterWave.length === 3, "recompute after wave should leave remaining ready steps");
    assert(remainingAfterWave[0].id === "c", "next ready set should continue in plan order after prior wave completes");
    const nextWave = selectNextRankWave(fanOut, new Set(["hub", "a", "b"]), 2);
    assert(nextWave.length === 2 && nextWave[0].id === "c", "selectNextRankWave should match wave policy");
    const legacyPlan = [
        "# Plan",
        "- [x] Step 0: mise",
        "- [ ] Step 1: cook",
        "- [ ] Step 2: plate",
        "",
    ].join("\n");
    const legacy = parsePlanDag(legacyPlan);
    const legacyWave = selectReadyRank(legacy, new Set(), 4);
    assert(legacyWave.length === 1 && legacyWave[0].id === "step-1", "legacy linear plan should ready one step");
    const legacyNext = selectNextRankWave(legacy, new Set(["step-1"]), 4);
    assert(legacyNext.length === 1 && legacyNext[0].id === "step-2", "legacy next wave should advance linearly");
}
runSchedulerSelfcheck();
//# sourceMappingURL=dag-scheduler.selfcheck.js.map