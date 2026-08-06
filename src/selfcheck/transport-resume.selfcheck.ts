import assert from "node:assert/strict";
import {
  buildTransportResumeBrief,
  wrapPromptWithTransportResume,
} from "../kitchen/transport-resume.js";
import type { SequencedKitchenEvent } from "../kitchen/events.js";

function ev(
  partial: Omit<SequencedKitchenEvent, "ts" | "seq"> & { seq: number },
): SequencedKitchenEvent {
  return { ts: "2026-01-01T00:00:00.000Z", ...partial };
}

const events: SequencedKitchenEvent[] = [
  ev({ seq: 1, role: "chef", kind: "thinking", text: "I should", phase: "plan" }),
  ev({ seq: 2, role: "chef", kind: "thinking", text: "split the plan.", phase: "plan" }),
  ev({ seq: 3, role: "chef", kind: "assistant", text: "Drafted steps.", phase: "plan" }),
  ev({
    seq: 4,
    role: "cook",
    kind: "tool_call",
    toolName: "Edit",
    toolStatus: "completed",
    text: "src/a.ts",
    stepId: "step-a",
  }),
  ev({
    seq: 5,
    role: "cook",
    kind: "assistant",
    text: "Wired the endpoint.",
    stepId: "step-a",
  }),
];

const chefBrief = buildTransportResumeBrief(events, { role: "chef" });
assert(chefBrief.includes("Transport resume context"), "brief should include header");
assert(chefBrief.includes("THINKING:"), "brief should coalesce thinking");
assert(chefBrief.includes("split the plan."), "brief should keep thinking text");
assert(chefBrief.includes("ASSISTANT:"), "brief should include assistant");
assert(!chefBrief.includes("TOOL Edit"), "chef filter should exclude cook tools");

const cookBrief = buildTransportResumeBrief(events, { role: "cook", stepId: "step-a" });
assert(cookBrief.includes("TOOL Edit"), "cook brief should include tool call");
assert(cookBrief.includes("Wired the endpoint."), "cook brief should include assistant");
assert(!cookBrief.includes("split the plan."), "cook filter should exclude chef thinking");

assert.equal(buildTransportResumeBrief([], { role: "chef" }), "", "empty events => empty brief");
assert.equal(
  wrapPromptWithTransportResume("BASE", ""),
  "BASE",
  "empty brief leaves prompt unchanged",
);
assert(
  wrapPromptWithTransportResume("BASE", chefBrief).startsWith("## Transport resume context"),
  "resume brief should prepend prompt",
);
assert(wrapPromptWithTransportResume("BASE", chefBrief).endsWith("BASE"), "base prompt preserved");

console.log("transport-resume selfcheck passed");
