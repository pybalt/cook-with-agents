import { type GitRunner } from "../kitchen/worktrees/index.js";
import type { BurnerVerdict, ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, TestResult } from "../types/types.js";
export interface BurnerForagerRunInput {
    spec: ForagerSpec & {
        source: "burner";
    };
    prompt: string;
    cwd: string;
    findingPath: string;
}
export interface BurnerForagerRunResult {
    output: string;
    reportBody: string;
}
export interface BurnerSandboxPorts {
    git: GitRunner;
    runForager(input: BurnerForagerRunInput): Promise<BurnerForagerRunResult>;
    runArgvCommand(cwd: string, testCommand: string): TestResult;
    logProbe(config: GrillConfig, probe: ProbeSessionState, message: string): void;
}
export interface BurnerRunResult {
    reportBody: string;
}
export declare function parseProposedBurnerVerdict(text: string): BurnerVerdict | null;
export declare function runBurner(config: GrillConfig, probe: ProbeSessionState, spec: ForagerSpec & {
    source: "burner";
}, ports: BurnerSandboxPorts): Promise<BurnerRunResult>;
export declare function reconcileOrphanSandboxes(config: GrillConfig, probe: ProbeSessionState, ports: Pick<BurnerSandboxPorts, "git" | "logProbe">): void;
export declare function snapshotCheckoutTree(rootPath: string): string;
