import type { GrillConfig, GrillRunOptions, TestResult } from "../types/types.js";
import type { AgentRunHooks } from "../agents/hooks.js";
import type { LoopPorts } from "./loop-ports.js";
export declare function runTests(config: GrillConfig, hooks?: AgentRunHooks): Promise<TestResult>;
export declare function createDefaultLoopPorts(): LoopPorts;
export declare function runGrillLoop(options: GrillRunOptions): Promise<number>;
