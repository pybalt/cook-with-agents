import type { ArtifactWriteResult } from "./findings-format.js";
import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GitRunner } from "../kitchen/worktrees/index.js";
import type { GrillConfig } from "../types/types.js";

export type ForageVerdict = "DONE" | "BLOCKED";

export class ProbeTransportExhaustedError extends Error {
  constructor(phaseLabel: string) {
    super(`transport retries exhausted during ${phaseLabel}`);
    this.name = "ProbeTransportExhaustedError";
  }
}

export interface ForagerRunInput {
  spec: ForagerSpec;
  prompt: string;
  cwd: string;
  findingPath: string;
}

export interface ForagerRunResult {
  output: string;
  reportBody: string;
}

export interface BurnerRunInput {
  config: GrillConfig;
  probe: ProbeSessionState;
  spec: ForagerSpec & { source: "burner" };
}

export interface BurnerRunResult {
  reportBody: string;
}

export interface ForagerPoolPorts {
  runForager(input: ForagerRunInput): Promise<ForagerRunResult>;
  runBurner(input: BurnerRunInput): Promise<BurnerRunResult>;
  writeAngleReport(
    config: GrillConfig,
    probe: ProbeSessionState,
    angleId: string,
    body: string,
  ): ArtifactWriteResult;
  logProbe(config: GrillConfig, probe: ProbeSessionState, message: string): void;
  git?: GitRunner;
}

export function parseForageVerdict(text: string): ForageVerdict | null {
  const matches = [...text.matchAll(/^\s*FORAGE:\s*(DONE|BLOCKED)\b/gim)];
  if (matches.length === 0) return null;
  return matches[matches.length - 1]![1]!.toUpperCase() as ForageVerdict;
}
