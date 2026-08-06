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

export interface ImmutableRunGates {
  chef: ModelConfig;
  cook: ModelConfig;
  taster?: ModelConfig;
  testCommand: string;
  testCommands: string[];
  platingCourses: PlatingCourseSpec[];
  maxParallelSteps: number;
  maxFixAttemptsPerSlice: number;
}

export interface GrillConfig {
  chef: ModelConfig;
  cook: ModelConfig;
  taster?: ModelConfig;
  forager?: ModelConfig;
  cwd: string;
  kitchenDir: string;
  testCommand: string;
  testCommands: string[];
  platingCourses: PlatingCourseSpec[];
  maxIterations: number;
  maxFixAttemptsPerSlice: number;
  maxParallelSteps: number;
  maxParallelForagers?: number;
  maxBurners?: number;
  maxBurnerIterations?: number;
  maxTransportRetries: number;
  agentDeadlineMs?: number;
  maxSupervisorRestartsWithoutProgress?: number;
  maxSupervisorRestartsWithoutPlanProgress?: number;
  supervisorBackoffMaxMs?: number;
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

export type RecoveryIntent =
  | "continue-rank"
  | "retry-child-audit"
  | "retry-parent-audit"
  | "fix-parent-audit"
  | "fix-on-parent"
  | "retry-plating"
  | "replan";

export interface RecoveryState {
  intent: RecoveryIntent;
  cause:
    | "transport"
    | "provider-fatal"
    | "invalid-agent-output"
    | "operational"
    | "infrastructure";
  stepId?: string;
  courseIndex?: number;
  attempts: number;
  madeProgress: boolean;
}

export interface PlatingCheckpointEntry {
  index: number;
  courseId: string;
  exitCode: number;
  output: string;
}

export interface PlatingCheckpoint {
  fingerprint: string;
  completed: PlatingCheckpointEntry[];
  nextIndex: number;
}

export interface SessionState {
  sessionId: string;
  spec: string;
  phase: Phase;
  iteration: number;
  sliceIndex: number;
  fixAttempts: number;
  parentExecutorAgentId?: string;
  executorAgentIds?: Record<string, string>;
  parentWorktreePath?: string;
  childWorktreePaths?: Record<string, string>;
  cookedRankStepIds?: string[];
  reconciledRankStepIds?: string[];
  mergedRankStepIds?: string[];
  currentRankId?: string;
  currentRankStepIds?: string[];
  preWaveParentSha?: string;
  mergeAuditNotes?: string;
  recoveryNotes?: string;
  recovery?: RecoveryState;
  mergeAuditFixAttempts?: number;
  parentAuditFixAttempts?: number;
  platingCheckpoint?: PlatingCheckpoint;
  currentStepScopeHash?: string;
  serviceSummaryPath?: string;
  sourceCheckoutPath?: string;
  startedAt: string;
  updatedAt: string;
  lastVerdict?: Verdict;
  lastTestExitCode?: number;
  runGates?: ImmutableRunGates;
  usage?: SessionUsage;
}

export type { SessionUsage } from "./usage.js";

export type GrillCommand =
  | "run"
  | "dishes"
  | "sessions"
  | "status"
  | "wait"
  | "integrate"
  | "investigate"
  | "probes"
  | "ui"
  | "accept";

export type AcceptKind = "merge" | "review";
export type AcceptMergeScope = "child" | "parent";

export interface GrillRunOptions extends GrillConfig {
  command: GrillCommand;
  resume: boolean;
  resumeSessionId?: string;
  dishId?: string;
  takeoverStale?: boolean;
  probeId?: string;
  briefFile?: string;
  statusKind?: "dish" | "probe";
  force: boolean;
  dryRun: boolean;
  allowDisplaySleep?: boolean;
  uiPort?: number;
  uiOpen?: boolean;
  acceptKind?: AcceptKind;
  acceptScope?: AcceptMergeScope;
  acceptStepId?: string;
  acceptVerdict?: string;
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
