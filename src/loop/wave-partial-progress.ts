export type SalvageableCookEarlyOutcome =
  | { type: "transport-exhausted"; stepId: string; madeProgress: boolean }
  | { type: "cook-failed"; stepId: string; madeProgress: boolean };

export type WavePartialMergeInput =
  | { kind: "no-ready" }
  | { kind: "outcome"; outcome: WavePartialMergeOutcome };

export type WavePartialMergeOutcome =
  | { type: "merged" }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-invalid-output"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-transport-exhausted"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string };

export type WavePartialCookOutcome =
  | { type: "implemented"; stepId: string; stepIds: string[] }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-invalid-output"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-transport-exhausted"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "transport-exhausted"; stepId: string; madeProgress: boolean }
  | { type: "cook-failed"; stepId: string; madeProgress: boolean };

export type WavePartialProgressInput = {
  earlyOutcome: SalvageableCookEarlyOutcome;
  mergeInput: WavePartialMergeInput;
  mergedThisIteration: readonly string[];
  stepsStillNeedingCook: readonly string[];
  stepsStillUnmerged: readonly string[];
};

function mapMergeFailureToOutcome(
  outcome: Exclude<WavePartialMergeOutcome, { type: "merged" }>,
): WavePartialCookOutcome {
  switch (outcome.type) {
    case "merge-conflict":
      return { type: "merge-conflict", stepId: outcome.stepId };
    case "merge-recovery-failed":
      return { type: "merge-recovery-failed", stepId: outcome.stepId };
    case "audit-fix":
      return {
        type: "audit-fix",
        stepId: outcome.stepId,
        scope: outcome.scope,
      };
    case "audit-invalid-output":
      return {
        type: "audit-invalid-output",
        stepId: outcome.stepId,
        scope: outcome.scope,
      };
    case "audit-transport-exhausted":
      return {
        type: "audit-transport-exhausted",
        stepId: outcome.stepId,
        scope: outcome.scope,
      };
    case "audit-rollback":
      return {
        type: "audit-rollback",
        stepId: outcome.stepId,
        scope: outcome.scope,
      };
  }
}

export function resolveWavePartialProgress(
  input: WavePartialProgressInput,
): WavePartialCookOutcome {
  const {
    earlyOutcome,
    mergeInput,
    mergedThisIteration,
    stepsStillNeedingCook,
    stepsStillUnmerged,
  } = input;

  if (mergeInput.kind === "outcome" && mergeInput.outcome.type !== "merged") {
    return mapMergeFailureToOutcome(mergeInput.outcome);
  }

  const waveComplete =
    stepsStillNeedingCook.length === 0 && stepsStillUnmerged.length === 0;

  if (waveComplete && mergedThisIteration.length > 0) {
    return {
      type: "implemented",
      stepId: mergedThisIteration[0]!,
      stepIds: [...mergedThisIteration],
    };
  }

  return {
    type: earlyOutcome.type,
    stepId: earlyOutcome.stepId,
    madeProgress: mergedThisIteration.length > 0,
  };
}
