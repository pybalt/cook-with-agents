import type { SessionUsage } from "./usage.js";
import type { LoopPorts } from "../loop-ports.js";
export interface ModelParam {
    id: string;
    value: string;
}
export interface ModelConfig {
    id: string;
    params?: ModelParam[];
}
export interface GrillConfig {
    chef: ModelConfig;
    cook: ModelConfig;
    cwd: string;
    kitchenDir: string;
    testCommand: string;
    testCommands: string[];
    maxIterations: number;
    maxFixAttemptsPerSlice: number;
    persistExecutorSession: boolean;
    sessionTtlDays: number;
    maxSessions: number;
    apiKey: string;
}
export type Phase = "plan" | "implement" | "test" | "review" | "fix" | "done" | "failed";
export type Verdict = "PASS" | "FAIL" | "DONE";
export interface SessionState {
    sessionId: string;
    spec: string;
    phase: Phase;
    iteration: number;
    sliceIndex: number;
    fixAttempts: number;
    executorAgentId?: string;
    startedAt: string;
    updatedAt: string;
    lastVerdict?: Verdict;
    lastTestExitCode?: number;
    usage?: SessionUsage;
}
export type { SessionUsage } from "./usage.js";
export type GrillCommand = "run" | "dishes" | "sessions" | "status";
export interface GrillRunOptions extends GrillConfig {
    command: GrillCommand;
    resume: boolean;
    resumeSessionId?: string;
    force: boolean;
    dryRun: boolean;
    spec: string;
    ports?: LoopPorts;
}
export interface TestResult {
    exitCode: number;
    stdout: string;
    stderr: string;
    combined: string;
}
