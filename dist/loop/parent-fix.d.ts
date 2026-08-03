import type { GrillConfig, SessionState } from "../types/types.js";
import type { CookPort } from "./loop-ports.js";
export type ParentReviewFixOutcome = {
    type: "fixed";
} | {
    type: "blocked";
    output: string;
} | {
    type: "cancelled";
} | {
    type: "transport-exhausted";
} | {
    type: "cook-failed";
    detail: string;
} | {
    type: "provider-fatal";
};
export declare function runParentReviewFix(harnessConfig: GrillConfig, session: SessionState, parentCook: CookPort, fixPrompt: string, deps?: {
    isShutdownRequested?: () => boolean;
}): Promise<ParentReviewFixOutcome>;
export declare function handleParentReviewFixOutcome(config: GrillConfig, session: SessionState, outcome: ParentReviewFixOutcome): "continue" | "stop";
