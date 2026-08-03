import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
import { type ForagerPoolPorts } from "./probe-ports.js";
export type ForagerPoolResult = {
    completedAngleIds: string[];
    blockedAngleIds: string[];
};
export declare function runForagerPool(config: GrillConfig, probe: ProbeSessionState, specs: readonly ForagerSpec[], ports: ForagerPoolPorts): Promise<ForagerPoolResult>;
