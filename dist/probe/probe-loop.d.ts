import type { AgentRunHooks } from "../agents/hooks.js";
import { type HarnessLock } from "../kitchen/lock.js";
import { type BurnerSandboxPorts } from "./burner-sandbox.js";
import type { ForagerPoolPorts } from "./probe-ports.js";
import type { ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, GrillRunOptions } from "../types/types.js";
export interface ProbeLoopPorts {
    runChef(prompt: string): Promise<string>;
    foragerPool: ForagerPoolPorts;
    burnerSandbox: BurnerSandboxPorts;
    acquireHarnessLock(config: GrillConfig): HarnessLock;
}
export type ProbeLoopRunOptions = GrillRunOptions & {
    probePorts?: ProbeLoopPorts;
};
export declare function parseAnglesVerdict(text: string): "READY" | "BLOCKED" | null;
export declare function parseProbeVerdict(text: string): "DONE" | "BLOCKED" | null;
export declare function createDefaultProbeLoopPorts(config: GrillConfig, getProbe: () => ProbeSessionState, hooks?: AgentRunHooks): ProbeLoopPorts;
export declare function runProbeLoop(options: ProbeLoopRunOptions): Promise<number>;
