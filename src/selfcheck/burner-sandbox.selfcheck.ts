import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createProcessGitRunner,
  runGitOrThrow,
  type GitRunner,
} from "../kitchen/worktrees/index.js";
import { ProviderFatalError } from "../agents/errors.js";
import {
  parseProposedBurnerVerdict,
  reconcileOrphanSandboxes,
  runBurner,
  snapshotCheckoutTree,
} from "../probe/burner-sandbox.js";
import { ProbeTransportExhaustedError } from "../probe/probe-ports.js";
import { initProbe } from "../probe/probe-state.js";
import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, TestResult } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`burner-sandbox selfcheck failed: ${message}`);
  }
}

function makeConfig(
  rootCwd: string,
  kitchenDir: string,
  testCommands: string[],
): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd: rootCwd,
    kitchenDir,
    testCommand: testCommands[0] ?? "true",
    testCommands,
    platingCourses: testCommands.map((command) => ({ kind: "command", command })),
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function probeDirFromConfig(config: GrillConfig, probeId: string): string {
  return resolve(config.cwd, config.kitchenDir, "probes", probeId);
}

function initGitRepo(repoPath: string, git: GitRunner): string {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "burner-sandbox-selfcheck@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "burner sandbox selfcheck"]);
  writeFileSync(join(repoPath, "file.txt"), "base\n");
  runGitOrThrow(git, repoPath, ["add", "file.txt"]);
  runGitOrThrow(git, repoPath, ["commit", "-m", "init"]);
  return runGitOrThrow(git, repoPath, ["rev-parse", "HEAD"]).stdout.trim();
}

type HarnessPorts = {
  git: GitRunner;
  runForager: (input: {
    spec: ForagerSpec & { source: "burner" };
    prompt: string;
    cwd: string;
    findingPath: string;
  }) => Promise<{ output: string; reportBody: string }>;
  runArgvCommand: (cwd: string, testCommand: string) => TestResult;
  logProbe: (config: GrillConfig, probe: ProbeSessionState, message: string) => void;
};

function makeHarnessPorts(
  git: GitRunner,
  options?: {
    foragerThrows?: boolean;
    foragerOutput?: string;
    foragerReport?: string;
    commandResults?: Record<string, TestResult>;
    onRunArgvCommand?: (cwd: string, testCommand: string) => void;
  },
): HarnessPorts {
  const commandResults = options?.commandResults ?? {};
  const defaultResult: TestResult = {
    exitCode: 0,
    stdout: "ok",
    stderr: "",
    combined: "ok",
  };

  return {
    git,
  async runForager() {
      if (options?.foragerThrows) {
        throw new Error("forager transport failed");
      }
      return {
        output: options?.foragerOutput ?? "HYPOTHESIS: CONFIRMED",
        reportBody:
          options?.foragerReport ??
          [
            "# burner-angle [burner]",
            "hypothesis: test hypothesis",
            "proposed: CONFIRMED",
            "iterations: 2",
            "reasoning: focal passed after patch",
          ].join("\n"),
      };
    },
    runArgvCommand(cwd, testCommand) {
      options?.onRunArgvCommand?.(cwd, testCommand);
      return commandResults[testCommand] ?? defaultResult;
    },
    logProbe() {},
  };
}

function runParseProposedVerdictSelfcheck(): void {
  assert(
    parseProposedBurnerVerdict("noise\nHYPOTHESIS: CONFIRMED\n") === "CONFIRMED",
    "should parse HYPOTHESIS CONFIRMED",
  );
  assert(
    parseProposedBurnerVerdict("HYPOTHESIS: rejected\nlater\nHYPOTHESIS: REJECTED") === "REJECTED",
    "last HYPOTHESIS line wins",
  );
  assert(
    parseProposedBurnerVerdict("proposed: INCONCLUSIVE") === "INCONCLUSIVE",
    "should parse proposed line fallback",
  );
  assert(parseProposedBurnerVerdict("no verdict") === null, "missing verdict is null");
}

function runImportBoundarySelfcheck(): void {
  const source = readFileSync(resolve(process.cwd(), "src/probe/burner-sandbox.ts"), "utf8");
  assert(!source.includes("../loop/"), "burner-sandbox must not import from src/loop/");
}

async function runSourceCheckoutPreservedSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-source-"));
  try {
  const kitchenDir = ".kitchen-burner-source";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);
  writeFileSync(join(sourceCheckout, "untouched.txt"), "stay\n");

  const failingFocal = "node -e process.exit(1)";
  const config = makeConfig(root, kitchenDir, [failingFocal]);
  const probe = initProbe(config, "preserve source checkout");
  probe.sourceCheckoutPath = sourceCheckout;
  const before = snapshotCheckoutTree(sourceCheckout);

  const ports = makeHarnessPorts(git, {
    commandResults: {
      [failingFocal]: {
        exitCode: 1,
        stdout: "",
        stderr: "baseline failed",
        combined: "baseline failed",
      },
    },
  });

  await runBurner(config, probe, {
    id: "preserve-source",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: failingFocal,
    maxIterations: 2,
  }, ports);

  const after = snapshotCheckoutTree(sourceCheckout);
  assert(before === after, "source checkout must be byte-identical including untracked files");
  assert(
  !existsSync(join(probeDirFromConfig(config, probe.probeId), "sandboxes", "preserve-source")),
    "sandbox must be destroyed after run",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runAngleFocalTestSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-angle-focal-"));
  try {
  const kitchenDir = ".kitchen-burner-angle-focal";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const configFocal = "true";
  const angleFocal = "node -e process.exit(1)";
  const config = makeConfig(root, kitchenDir, [configFocal]);
  const probe = initProbe(config, "angle focal test");
  probe.sourceCheckoutPath = sourceCheckout;

  const observedCommands: string[] = [];
  const ports = makeHarnessPorts(git, {
    commandResults: {
      [angleFocal]: {
        exitCode: 1,
        stdout: "",
        stderr: "angle focal failed",
        combined: "angle focal failed",
      },
    },
    onRunArgvCommand(_cwd, testCommand) {
      observedCommands.push(testCommand);
    },
  });

  await runBurner(config, probe, {
    id: "angle-focal",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: angleFocal,
    maxIterations: 2,
  }, ports);

  assert(
    observedCommands.every((command) => command === angleFocal),
    "harness must run the angle focal test, not config.testCommand",
  );
  assert(
    !observedCommands.includes(configFocal),
    "config.testCommand must not be used when angle test differs",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runHarnessExitCodesSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-exit-"));
  try {
  const kitchenDir = ".kitchen-burner-exit";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const focal = "node -e process.exit(1)";
  const regression = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [focal, regression]);
  const probe = initProbe(config, "harness exit codes");
  probe.sourceCheckoutPath = sourceCheckout;

  const observedCommands: string[] = [];
  const ports = makeHarnessPorts(git, {
    foragerOutput: "HYPOTHESIS: CONFIRMED\nexperiment=0 regression=0",
    foragerReport: [
      "# burner-angle [burner]",
      "hypothesis: h",
      "proposed: CONFIRMED",
      "iterations: 1",
      "focal: node baseline=1 experiment=0",
      "regression: node=0",
    ].join("\n"),
    commandResults: {
      [focal]: {
        exitCode: 1,
        stdout: "",
        stderr: "first fail",
        combined: "first fail",
      },
      [regression]: {
        exitCode: 0,
        stdout: "regression ok",
        stderr: "",
        combined: "regression ok",
      },
    },
    onRunArgvCommand(_cwd, testCommand) {
      observedCommands.push(testCommand);
    },
  });

  await runBurner(config, probe, {
    id: "exit-codes",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: focal,
    maxIterations: 2,
  }, ports);

  const outcome = (probe.burnerOutcomes ?? []).find((entry) => entry.angleId === "exit-codes");
  assert(outcome !== undefined, "burner outcome must be recorded");
  const recorded = outcome!;
  assert(recorded.baselineExitCode === 1, "baseline exit must come from harness");
  assert(recorded.experimentExitCode === 1, "experiment exit must come from harness, not agent text");
  assert(
    observedCommands.filter((command) => command === regression).length === 0,
    "regression must not run when focal experiment fails",
  );
  assert(
    Object.keys(recorded.regressionResults).length === 0,
    "regression results must be empty when focal fails",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runRegressionWhenFocalPassesSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-regression-"));
  try {
  const kitchenDir = ".kitchen-burner-regression";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const focal = "node -e process.exit(0)";
  const regression = "node -pe 1";
  const config = makeConfig(root, kitchenDir, [focal, regression]);
  const probe = initProbe(config, "regression when focal passes");
  probe.sourceCheckoutPath = sourceCheckout;

  let regressionRuns = 0;
  const ports = makeHarnessPorts(git, {
    commandResults: {
      [focal]: {
        exitCode: 0,
        stdout: "focal ok",
        stderr: "",
        combined: "focal ok",
      },
      [regression]: {
        exitCode: 0,
        stdout: "regression ok",
        stderr: "",
        combined: "regression ok",
      },
    },
    onRunArgvCommand(_cwd, testCommand) {
      if (testCommand === regression) {
        regressionRuns += 1;
      }
    },
  });

  await runBurner(config, probe, {
    id: "regression-pass",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: focal,
    maxIterations: 2,
  }, ports);

  assert(regressionRuns === 1, "regression must run once when focal passes");
  const outcome = (probe.burnerOutcomes ?? []).find((entry) => entry.angleId === "regression-pass");
  assert(outcome?.regressionResults[regression] === 0, "regression exit must be recorded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runForagerThrowSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-throw-"));
  try {
  const kitchenDir = ".kitchen-burner-throw";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const passingFocal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [passingFocal]);
  const probe = initProbe(config, "forager throw");
  probe.sourceCheckoutPath = sourceCheckout;

  const ports = makeHarnessPorts(git, { foragerThrows: true });

  const result = await runBurner(config, probe, {
    id: "forager-throw",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: passingFocal,
    maxIterations: 2,
  }, ports);

  assert(result.reportBody.length > 0, "throw path must still return a report body");
  const outcome = (probe.burnerOutcomes ?? []).find((entry) => entry.angleId === "forager-throw");
  assert(outcome?.proposedVerdict === "INCONCLUSIVE", "throw must record INCONCLUSIVE");
  assert(
    !existsSync(join(probeDirFromConfig(config, probe.probeId), "sandboxes", "forager-throw")),
    "sandbox must be destroyed after forager throw",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runEmptyDiffSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-empty-diff-"));
  try {
  const kitchenDir = ".kitchen-burner-empty-diff";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const passingFocal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [passingFocal]);
  const probe = initProbe(config, "empty diff");
  probe.sourceCheckoutPath = sourceCheckout;

  await runBurner(config, probe, {
    id: "empty-diff",
    source: "burner",
    brief: "brief",
    hypothesis: "h",
    test: passingFocal,
    maxIterations: 2,
  }, makeHarnessPorts(git));

  const patchPath = join(probeDirFromConfig(config, probe.probeId), "patches", "empty-diff.diff");
  assert(existsSync(patchPath), "patch file must exist even when sandbox changed nothing");
  const patchBody = readFileSync(patchPath, "utf8");
  assert(patchBody === "", "patch must be empty string, not absent, when nothing changed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runFocalTestThrowSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-focal-throw-"));
  try {
  const kitchenDir = ".kitchen-burner-focal-throw";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const focal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [focal]);
  const probe = initProbe(config, "focal test throw");
  probe.sourceCheckoutPath = sourceCheckout;

  const ports = makeHarnessPorts(git, {
    onRunArgvCommand() {
      throw new Error("focal test timeout");
    },
  });

  let threw = false;
  try {
    await runBurner(config, probe, {
      id: "focal-throw",
      source: "burner",
      brief: "brief",
      hypothesis: "h",
      test: focal,
      maxIterations: 2,
    }, ports);
  } catch {
    threw = true;
  }

  assert(threw, "focal test throw must propagate");
  assert(
    !existsSync(join(probeDirFromConfig(config, probe.probeId), "sandboxes", "focal-throw")),
    "sandbox must be destroyed after focal test throw",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runReconcileOrphansSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-orphan-"));
  try {
  const kitchenDir = ".kitchen-burner-orphan";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const passingFocal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [passingFocal]);
  const probe = initProbe(config, "orphan reconcile");
  probe.sourceCheckoutPath = sourceCheckout;
  probe.angles = [
    {
      id: "planned-only",
      source: "codebase",
      brief: "brief",
    },
  ];
  const livePath = join(probeDirFromConfig(config, probe.probeId), "sandboxes", "in-flight");
  mkdirSync(livePath, { recursive: true });
  writeFileSync(join(livePath, "wip.txt"), "keep\n");
  probe.sandboxPaths = { "in-flight": livePath };

  const probeDirectory = probeDirFromConfig(config, probe.probeId);
  const orphanPath = join(probeDirectory, "sandboxes", "orphan-angle");
  mkdirSync(orphanPath, { recursive: true });
  writeFileSync(join(orphanPath, "stale.txt"), "stale\n");
  const plannedOnlyPath = join(probeDirectory, "sandboxes", "planned-only");
  mkdirSync(plannedOnlyPath, { recursive: true });
  writeFileSync(join(plannedOnlyPath, "stale.txt"), "stale\n");

  reconcileOrphanSandboxes(config, probe, makeHarnessPorts(git));
  assert(!existsSync(orphanPath), "orphan sandbox directory must be removed");
  assert(!existsSync(plannedOnlyPath), "planned angle without sandboxPaths must be treated as orphan");
  assert(existsSync(livePath), "in-flight sandboxPaths entry must be preserved");
  assert(probe.sandboxPaths?.["in-flight"] === livePath, "in-flight sandbox path must remain recorded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runForagerFatalRethrowSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-fatal-"));
  try {
  const kitchenDir = ".kitchen-burner-fatal";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const passingFocal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [passingFocal]);
  const probe = initProbe(config, "forager fatal");
  probe.sourceCheckoutPath = sourceCheckout;

  const ports = makeHarnessPorts(git, {
    foragerThrows: false,
  });
  ports.runForager = async () => {
    throw new ProviderFatalError("forager 401 unauthorized");
  };

  let threw = false;
  try {
    await runBurner(config, probe, {
      id: "forager-fatal",
      source: "burner",
      brief: "brief",
      hypothesis: "h",
      test: passingFocal,
      maxIterations: 2,
    }, ports);
  } catch (err) {
    threw = err instanceof ProviderFatalError;
  }

  assert(threw, "provider fatal must propagate from burner sandbox");
  assert(
    !existsSync(join(probeDirFromConfig(config, probe.probeId), "sandboxes", "forager-fatal")),
    "sandbox must be destroyed after provider fatal",
  );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runTransportFatalRethrowSelfcheck(git: GitRunner): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "cook-burner-transport-fatal-"));
  try {
  const kitchenDir = ".kitchen-burner-transport-fatal";
  const sourceCheckout = join(root, "source");
  mkdirSync(sourceCheckout, { recursive: true });
  initGitRepo(sourceCheckout, git);

  const passingFocal = "node -e process.exit(0)";
  const config = makeConfig(root, kitchenDir, [passingFocal]);
  const probe = initProbe(config, "transport fatal");
  probe.sourceCheckoutPath = sourceCheckout;

  const ports = makeHarnessPorts(git);
  ports.runForager = async () => {
    throw new ProbeTransportExhaustedError("forager angle");
  };

  let threw = false;
  try {
    await runBurner(config, probe, {
      id: "transport-fatal",
      source: "burner",
      brief: "brief",
      hypothesis: "h",
      test: passingFocal,
      maxIterations: 2,
    }, ports);
  } catch (err) {
    threw = err instanceof ProbeTransportExhaustedError;
  }

  assert(threw, "transport exhausted must propagate from burner sandbox");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runBurnerSandboxSelfcheck(): Promise<void> {
  const git = createProcessGitRunner();
  runParseProposedVerdictSelfcheck();
  runImportBoundarySelfcheck();
  await runSourceCheckoutPreservedSelfcheck(git);
  await runAngleFocalTestSelfcheck(git);
  await runHarnessExitCodesSelfcheck(git);
  await runRegressionWhenFocalPassesSelfcheck(git);
  await runForagerThrowSelfcheck(git);
  await runForagerFatalRethrowSelfcheck(git);
  await runTransportFatalRethrowSelfcheck(git);
  await runFocalTestThrowSelfcheck(git);
  await runEmptyDiffSelfcheck(git);
  await runReconcileOrphansSelfcheck(git);
}

void runBurnerSandboxSelfcheck();
