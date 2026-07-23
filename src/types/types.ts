import type { SessionUsage } from "./usage.js";
import type { LoopPorts } from "../loop/loop-ports.js";

export interface ModelParam {
  id: string;
  value: string;
}

export interface ModelConfig {
  id: string;
  params?: ModelParam[];
}

export type PlatingCourseSpec =
  | { kind: "command"; command: string }
  | { kind: "taster"; brief: string; label?: string };

export interface GrillConfig {
  chef: ModelConfig;
  cook: ModelConfig;
  taster?: ModelConfig;
  cwd: string;
  kitchenDir: string;
  testCommand: string;
  testCommands: string[];
  platingCourses: PlatingCourseSpec[];
  maxIterations: number;
  maxFixAttemptsPerSlice: number;
  maxParallelSteps: number;
  maxTransportRetries: number;
  persistExecutorSession: boolean;
  sessionTtlDays: number;
  maxSessions: number;
  apiKey: string;
  provider?: "cursor";
}

export type Phase =
  | "plan"
  | "implement"
  | "rank"
  | "merge-audit"
  | "test"
  | "review"
  | "fix"
  | "recovery"
  | "done"
  | "failed";

export type Verdict = "PASS" | "FAIL" | "DONE";

export interface SessionState {
  sessionId: string;
  spec: string;
  phase: Phase;
  iteration: number;
  sliceIndex: number;
  fixAttempts: number;
  executorAgentId?: string;
  executorAgentIds?: Record<string, string>;
  parentWorktreePath?: string;
  childWorktreePaths?: Record<string, string>;
  cookedRankStepIds?: string[];
  mergedRankStepIds?: string[];
  currentRankId?: string;
  currentRankStepIds?: string[];
  mergeAuditNotes?: string;
  recoveryNotes?: string;
  serviceSummaryPath?: string;
  sourceCheckoutPath?: string;
  startedAt: string;
  updatedAt: string;
  lastVerdict?: Verdict;
  lastTestExitCode?: number;
  usage?: SessionUsage;
}

export type { SessionUsage } from "./usage.js";

export type GrillCommand =
  | "run"
  | "dishes"
  | "sessions"
  | "status"
  | "wait"
  | "integrate";

export interface GrillRunOptions extends GrillConfig {
  command: GrillCommand;
  resume: boolean;
  resumeSessionId?: string;
  dishId?: string;
  force: boolean;
  dryRun: boolean;
  spec: string;
  ports?: LoopPorts;
  rankWidth1Deps?: import("../loop/rank-width1.js").RankWidth1Deps;
}

export interface TestResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  combined: string;
}
