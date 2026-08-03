import type { BurnerOutcome, BurnerVerdict, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
export interface BurnerReviewPorts {
    runChef(prompt: string): Promise<string>;
    logProbe(config: GrillConfig, probe: ProbeSessionState, message: string): void;
}
export declare function parseBurnerVerdict(text: string): BurnerVerdict | null;
export declare function buildBurnerReviewPromptForOutcome(config: GrillConfig, probe: ProbeSessionState, outcome: BurnerOutcome): string;
export declare function reviewBurner(config: GrillConfig, probe: ProbeSessionState, outcome: BurnerOutcome, ports: BurnerReviewPorts): Promise<void>;
export declare function reviewBurners(config: GrillConfig, probe: ProbeSessionState, ports: BurnerReviewPorts): Promise<void>;
