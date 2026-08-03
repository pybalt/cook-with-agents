import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  captureSandboxDiff,
  ensureSandboxWorktree,
  listOrphanSandboxIds,
  removeSandboxWorktree,
  runGitOrThrow,
  runGitBestEffort,
  type GitRunner,
  type SandboxWorktreeRef,
} from "../kitchen/worktrees/index.js";
import { redactSecrets } from "../kitchen/secrets.js";
import { buildForagerBurnerPrompt } from "../prompts/prompts.js";
import { ProviderFatalError } from "../agents/errors.js";
import type {
  BurnerOutcome,
  BurnerVerdict,
  ForagerSpec,
  ProbeSessionState,
} from "../types/probe.js";
import type { GrillConfig, TestResult } from "../types/types.js";
import { ProbeTransportExhaustedError } from "./probe-ports.js";
import {
  probeDir,
  probeHarnessRelativePath,
  probePathFor,
} from "./probe-state.js";

export interface BurnerForagerRunInput {
  spec: ForagerSpec & { source: "burner" };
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
  saveProbe?(config: GrillConfig, probe: ProbeSessionState): void;
}

export interface BurnerRunResult {
  reportBody: string;
}

function regressionTestCommands(config: GrillConfig): string[] {
  if (config.testCommands.length === 0) {
    return [];
  }
  return config.testCommands.slice(1);
}

function formatRegressionTestsLabel(commands: readonly string[]): string {
  if (commands.length === 0) {
    return "(none)";
  }
  return commands.join(", ");
}

function summarizeTestOutput(result: TestResult): string {
  const firstLine = result.combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) {
    return firstLine.slice(0, 200);
  }
  return `exit ${result.exitCode}`;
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

export function parseProposedBurnerVerdict(text: string): BurnerVerdict | null {
  const hypothesisMatches = [
    ...text.matchAll(/^\s*HYPOTHESIS:\s*(CONFIRMED|REJECTED|INCONCLUSIVE)\b/gim),
  ];
  if (hypothesisMatches.length > 0) {
    return hypothesisMatches[hypothesisMatches.length - 1]![1]!.toUpperCase() as BurnerVerdict;
  }

  const proposedMatches = [
    ...text.matchAll(/^\s*proposed:\s*(CONFIRMED|REJECTED|INCONCLUSIVE)\b/gim),
  ];
  if (proposedMatches.length > 0) {
    return proposedMatches[proposedMatches.length - 1]![1]!.toUpperCase() as BurnerVerdict;
  }

  return null;
}

function parseIterations(reportBody: string): number {
  const match = reportBody.match(/^\s*iterations:\s*(\d+)\s*$/im);
  if (!match) {
    return 0;
  }
  return Number.parseInt(match[1]!, 10);
}

function countSandboxCommits(
  sandboxPath: string,
  baseCommit: string,
  git: GitRunner,
): number {
  const result = runGitBestEffort(git, sandboxPath, [
    "rev-list",
    "--count",
    `${baseCommit}..HEAD`,
  ]);
  if (result.exitCode !== 0) {
    return 0;
  }
  const parsed = Number.parseInt(result.stdout.trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rethrowIfFatal(err: unknown): void {
  if (err instanceof ProviderFatalError || err instanceof ProbeTransportExhaustedError) {
    throw err;
  }
}

function writePatchFile(
  config: GrillConfig,
  probeId: string,
  angleId: string,
  diff: string,
): string {
  const patchRelative = `patches/${angleId}.diff`;
  const patchPath = probePathFor(config, probeId, patchRelative);
  mkdirSync(resolve(patchPath, ".."), { recursive: true });
  writeFileSync(patchPath, redactSecrets(diff, config.apiKey));
  return probeHarnessRelativePath(config, probeId, patchRelative);
}

function appendBurnerOutcome(probe: ProbeSessionState, outcome: BurnerOutcome): void {
  probe.burnerOutcomes = [...(probe.burnerOutcomes ?? []), outcome];
}

function clearSandboxPath(probe: ProbeSessionState, angleId: string): void {
  if (!probe.sandboxPaths || !(angleId in probe.sandboxPaths)) {
    return;
  }
  const next = { ...probe.sandboxPaths };
  delete next[angleId];
  probe.sandboxPaths = next;
}

function setSandboxPath(probe: ProbeSessionState, angleId: string, path: string): void {
  probe.sandboxPaths = { ...(probe.sandboxPaths ?? {}), [angleId]: path };
}

function buildFallbackReport(
  angleId: string,
  spec: ForagerSpec & { source: "burner" },
  focalTest: string,
  baselineExitCode: number,
  experimentExitCode: number,
  regressionSummary: string,
  proposedVerdict: BurnerVerdict,
  iterations: number,
): string {
  return [
    `# ${angleId} [burner]`,
    `hypothesis: ${spec.hypothesis}`,
    `proposed: ${proposedVerdict}`,
    `iterations: ${iterations}`,
    `focal: ${focalTest} baseline=${baselineExitCode} experiment=${experimentExitCode}`,
    `regression: ${regressionSummary}`,
    "reasoning: harness recorded outcome without a complete forager report",
  ].join("\n");
}

function runRegressionTests(
  ports: BurnerSandboxPorts,
  sandboxPath: string,
  regressionTests: readonly string[],
  focalPassed: boolean,
): Record<string, number> {
  const results: Record<string, number> = {};
  if (!focalPassed) {
    return results;
  }
  for (const regressionTest of regressionTests) {
    const result = ports.runArgvCommand(sandboxPath, regressionTest);
    results[regressionTest] = result.exitCode;
  }
  return results;
}

export async function runBurner(
  config: GrillConfig,
  probe: ProbeSessionState,
  spec: ForagerSpec & { source: "burner" },
  ports: BurnerSandboxPorts,
): Promise<BurnerRunResult> {
  const sourceCheckout = probe.sourceCheckoutPath;
  const probeDirectory = probeDir(config, probe.probeId);
  const angleId = spec.id;
  const focalTest = spec.test;
  const regressionTests = regressionTestCommands(config);
  const regressionTestsLabel = formatRegressionTestsLabel(regressionTests);
  const findingPath = probePathFor(config, probe.probeId, `findings/${angleId}.md`);

  let sandboxRef: SandboxWorktreeRef | null = null;
  let baseCommit: string | null = null;

  try {
    sandboxRef = ensureSandboxWorktree(
      sourceCheckout,
      probeDirectory,
      probe.probeId,
      angleId,
      ports.git,
    );
    setSandboxPath(probe, angleId, sandboxRef.path);
    ports.saveProbe?.(config, probe);
    ports.logProbe(
      config,
      probe,
      `burner ${angleId} — lighting the sandbox at ${sandboxRef.path}`,
    );

    baseCommit = runGitOrThrow(ports.git, sourceCheckout, ["rev-parse", "HEAD"]).stdout.trim();

    const baseline = ports.runArgvCommand(sandboxRef.path, focalTest);
    ports.logProbe(config, probe, `burner ${angleId} — baseline exit=${baseline.exitCode}`);

    const prompt = buildForagerBurnerPrompt({
      sandboxPath: sandboxRef.path,
      sandboxBranch: sandboxRef.branch,
      angleId,
      hypothesis: spec.hypothesis,
      focalTest,
      regressionTests: regressionTestsLabel,
      maxIterations: spec.maxIterations,
      baselineExitCode: baseline.exitCode,
      baselineSummary: summarizeTestOutput(baseline),
      findingPath,
    });

    let foragerOutput = "";
    let reportBody = "";
    let proposedVerdict: BurnerVerdict = "INCONCLUSIVE";
    let iterations = 0;

    try {
      const foragerResult = await ports.runForager({
        spec,
        prompt,
        cwd: sandboxRef.path,
        findingPath,
      });
      foragerOutput = foragerResult.output;
      reportBody = foragerResult.reportBody.trim();
      proposedVerdict = parseProposedBurnerVerdict(`${foragerOutput}\n${reportBody}`) ?? "INCONCLUSIVE";
      iterations = parseIterations(reportBody);
    } catch (err) {
      rethrowIfFatal(err);
      proposedVerdict = "INCONCLUSIVE";
      iterations = 0;
    }

    if (baseCommit) {
      const commitCount = countSandboxCommits(sandboxRef.path, baseCommit, ports.git);
      if (commitCount > spec.maxIterations) {
        ports.logProbe(
          config,
          probe,
          `burner ${angleId} — iteration limit exceeded (${commitCount}/${spec.maxIterations})`,
        );
        proposedVerdict = "INCONCLUSIVE";
      }
      iterations = Math.min(iterations, spec.maxIterations);
    }

    const experiment = ports.runArgvCommand(sandboxRef.path, focalTest);
    const regressionResults = runRegressionTests(
      ports,
      sandboxRef.path,
      regressionTests,
      experiment.exitCode === 0,
    );
    const regressionSummary = formatRegressionSummary(regressionTests, regressionResults);

    ports.logProbe(
      config,
      probe,
      `burner ${angleId} — experiment exit=${experiment.exitCode}, regression ${regressionSummary}`,
    );

    ports.logProbe(
      config,
      probe,
      `burner ${angleId} — proposes ${proposedVerdict} after ${iterations} iteration(s)`,
    );

    const diff = captureSandboxDiff(
      probeDirectory,
      probe.probeId,
      sandboxRef.path,
      baseCommit,
      ports.git,
    );
    const patchPath = writePatchFile(config, probe.probeId, angleId, diff);

    const outcome: BurnerOutcome = {
      angleId,
      proposedVerdict,
      iterations,
      baselineExitCode: baseline.exitCode,
      experimentExitCode: experiment.exitCode,
      regressionResults,
      patchPath,
      discarded: proposedVerdict === "REJECTED",
    };
    appendBurnerOutcome(probe, outcome);

    if (!reportBody) {
      reportBody = buildFallbackReport(
        angleId,
        spec,
        focalTest,
        baseline.exitCode,
        experiment.exitCode,
        regressionSummary,
        proposedVerdict,
        iterations,
      );
    }

    return { reportBody };
  } finally {
    if (sandboxRef) {
      let cleanupFailed = false;
      try {
        removeSandboxWorktree(
          sourceCheckout,
          probeDirectory,
          probe.probeId,
          angleId,
          ports.git,
        );
      } catch (err) {
        cleanupFailed = true;
        const message = err instanceof Error ? err.message : String(err);
        ports.logProbe(config, probe, `burner ${angleId} — sandbox cleanup failed: ${message}`);
      }
      clearSandboxPath(probe, angleId);
      ports.saveProbe?.(config, probe);
      if (!cleanupFailed) {
        ports.logProbe(config, probe, `burner ${angleId} — sandbox killed`);
      }
    }
  }
}

export function reconcileOrphanSandboxes(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: Pick<BurnerSandboxPorts, "git" | "logProbe">,
): void {
  const probeDirectory = probeDir(config, probe.probeId);
  const preserveIds = new Set<string>([
    ...(probe.angles ?? []).map((angle) => angle.id),
    ...Object.keys(probe.sandboxPaths ?? {}),
  ]);
  const orphanIds = listOrphanSandboxIds(probeDirectory, [...preserveIds]);
  const sourceCheckout = probe.sourceCheckoutPath;

  for (const orphanId of orphanIds) {
    let cleanupFailed = false;
    try {
      removeSandboxWorktree(sourceCheckout, probeDirectory, probe.probeId, orphanId, ports.git);
    } catch (err) {
      cleanupFailed = true;
      const message = err instanceof Error ? err.message : String(err);
      ports.logProbe(config, probe, `burner ${orphanId} — sandbox cleanup failed: ${message}`);
    }
    clearSandboxPath(probe, orphanId);
    if (!cleanupFailed) {
      ports.logProbe(config, probe, `burner ${orphanId} — sandbox killed`);
    }
  }
}

export function snapshotCheckoutTree(rootPath: string): string {
  const root = resolve(rootPath);
  const entries: string[] = [];

  function walk(current: string): void {
    if (!existsSync(current)) {
      return;
    }
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = path.slice(root.length + 1).replace(/\\/g, "/");
      const body = readFileSync(path);
      entries.push(`${relativePath}\0${body.toString("base64")}`);
    }
  }

  walk(root);
  return entries.sort().join("\n");
}
