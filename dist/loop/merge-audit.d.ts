import type { AgentRunHooks } from "../agents/hooks.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { LoopPorts } from "./loop-ports.js";
import { type MergeAuditPorts } from "./merge-audit-stub.js";
export declare function createChefMergeAuditPorts(harnessConfig: GrillConfig, chefConfig: GrillConfig, session: SessionState, runChef: LoopPorts["runChef"], hooks?: AgentRunHooks): MergeAuditPorts;
