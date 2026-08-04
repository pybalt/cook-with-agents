import { buildBurnerReviewPrompt } from "../prompts/prompts.js";
import type {
  BurnerOutcome,
  BurnerVerdict,
  ForagerSpec,
  ProbeSessionState,
} from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
import { probeHarnessRelativePath } from "./probe-state.js";

export interface BurnerReviewPorts {
  runChef(prompt: string): Promise<string>;
  logProbe(config: GrillConfig, probe: ProbeSessionState, message: string): void;
  saveProbe?(config: GrillConfig, probe: ProbeSessionState): void;
}

export function parseBurnerVerdict(text: string): BurnerVerdict | null {
  const matches = [
    ...text.matchAll(/^\s*BURNER:\s*(CONFIRMED|REJECTED|INCONCLUSIVE)\b/gim),
  ];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as BurnerVerdict;
}

function regressionTestCommands(config: GrillConfig): string[] {
  if (config.testCommands.length === 0) {
    return [];
  }
  return config.testCommands.slice(1);
}

function formatRegressionSummary(
  regressionTests: readonly string[],
  results: Record<string, number>,
): string {
  if (regressionTests.length === 0) {
    return "(none)";
  }
  if (Object.keys(results).length === 0) {
    return "(skipped)";
  }
  return regressionTests.map((test) => `${test}=${results[test] ?? "?"}`).join(", ");
}

function findBurnerSpec(
  probe: ProbeSessionState,
  angleId: string,
): ForagerSpec & { source: "burner" } {
  const spec = (probe.angles ?? []).find((angle) => angle.id === angleId);
  if (!spec || spec.source !== "burner") {
    throw new Error(`burner angle not found: ${angleId}`);
  }
  return spec;
}

export function buildBurnerReviewPromptForOutcome(
  config: GrillConfig,
  probe: ProbeSessionState,
  outcome: BurnerOutcome,
): string {
  const spec = findBurnerSpec(probe, outcome.angleId);
  const findingPath = probeHarnessRelativePath(
    config,
    probe.probeId,
    `findings/${outcome.angleId}.md`,
  );
  const patchPath =
    outcome.patchPath ??
    probeHarnessRelativePath(config, probe.probeId, `patches/${outcome.angleId}.diff`);

  return buildBurnerReviewPrompt({
    angleId: outcome.angleId,
    hypothesis: spec.hypothesis,
    findingPath,
    patchPath,
    proposedVerdict: outcome.proposedVerdict,
    iterations: outcome.iterations,
    focalTest: spec.test,
    baselineExitCode: outcome.baselineExitCode,
    experimentExitCode: outcome.experimentExitCode,
    regressionSummary: formatRegressionSummary(
      regressionTestCommands(config),
      outcome.regressionResults,
    ),
  });
}

function applyReviewedVerdict(
  outcome: BurnerOutcome,
  verdict: BurnerVerdict,
): void {
  outcome.reviewedVerdict = verdict;
  outcome.discarded = verdict === "REJECTED";
}

export function reconcileBurnerVerdictWithExitCodes(
  outcome: BurnerOutcome,
  verdict: BurnerVerdict,
): BurnerVerdict {
  if (verdict !== "CONFIRMED") {
    return verdict;
  }
  if (outcome.experimentExitCode !== 0) {
    return "INCONCLUSIVE";
  }
  const regressionFailures = Object.values(outcome.regressionResults).some((code) => code !== 0);
  if (regressionFailures) {
    return "INCONCLUSIVE";
  }
  return verdict;
}

async function requestChefVerdict(
  ports: BurnerReviewPorts,
  prompt: string,
): Promise<BurnerVerdict | null> {
  const firstOutput = await ports.runChef(prompt);
  const firstVerdict = parseBurnerVerdict(firstOutput);
  if (firstVerdict) {
    return firstVerdict;
  }

  const retryPrompt = `${prompt}\n\nYour previous response had no verdict line. End your response with exactly one line: BURNER: CONFIRMED, BURNER: REJECTED, or BURNER: INCONCLUSIVE.`;
  const secondOutput = await ports.runChef(retryPrompt);
  return parseBurnerVerdict(secondOutput);
}

export async function reviewBurner(
  config: GrillConfig,
  probe: ProbeSessionState,
  outcome: BurnerOutcome,
  ports: BurnerReviewPorts,
): Promise<void> {
  if (outcome.reviewedVerdict !== undefined) {
    return;
  }

  const prompt = buildBurnerReviewPromptForOutcome(config, probe, outcome);
  let verdict = await requestChefVerdict(ports, prompt);
  if (!verdict) {
    ports.logProbe(
      config,
      probe,
      `burner ${outcome.angleId} — chef verdict missing, recording INCONCLUSIVE`,
    );
    verdict = "INCONCLUSIVE";
  }

  const reconciled = reconcileBurnerVerdictWithExitCodes(outcome, verdict);
  if (reconciled !== verdict) {
    ports.logProbe(
      config,
      probe,
      `burner ${outcome.angleId} — chef said ${verdict} but exit codes contradict, recording ${reconciled}`,
    );
    verdict = reconciled;
  }

  applyReviewedVerdict(outcome, verdict);
  ports.logProbe(config, probe, `burner ${outcome.angleId} — chef says ${verdict}`);
  ports.saveProbe?.(config, probe);
}

export async function reviewBurners(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: BurnerReviewPorts,
): Promise<void> {
  const outcomes = probe.burnerOutcomes ?? [];
  if (outcomes.length === 0) {
    return;
  }

  for (const outcome of outcomes) {
    await reviewBurner(config, probe, outcome, ports);
  }
}
