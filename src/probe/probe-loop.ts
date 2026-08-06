import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ProviderFatalError, RecoverableSessionError } from "../agents/errors.js";
import { createAgentProvider } from "../agents/create-agent-provider.js";
import { withEventContext, type AgentRunHooks } from "../agents/hooks.js";
import { probeEventSink } from "../kitchen/events.js";
import {
  acquireHarnessLock,
  HEARTBEAT_INTERVAL_MS,
  LockLostError,
  type AcquireHarnessLockOptions,
  type HarnessLock,
} from "../kitchen/lock.js";
import { redactSecrets } from "../kitchen/secrets.js";
import { createProcessGitRunner, removeSandboxWorktree } from "../kitchen/worktrees/index.js";
import { installSignalHandlers } from "../loop/signal-shutdown.js";
import { runArgvCommand } from "../plating/command-course.js";
import {
  buildAnglesPrompt,
  buildSynthesizePrompt,
} from "../prompts/prompts.js";
import type { AngleAdjustment, AngleLimits } from "./angles-parse.js";
import {
  AnglesValidationError,
  ensureWebAngle,
  parseAngles,
  validateAngles,
} from "./angles-parse.js";
import { reviewBurners, type BurnerReviewPorts } from "./burner-review.js";
import { reconcileOrphanSandboxes, runBurner, type BurnerSandboxPorts } from "./burner-sandbox.js";
import {
  ARTIFACT_CAPS,
  formatBlockedAnglesBlock,
  formatBurnerVerdictsBlock,
  readBoundedArtifact,
  validateAngleReportBody,
  validateFindingsBody,
  writeAngleReport,
  writeFindings,
} from "./findings-format.js";
import { runForagerPool } from "./forager-pool.js";
import { ProbeTransportExhaustedError, type ForagerPoolPorts } from "./probe-ports.js";
import {
  initProbe,
  loadProbeById,
  logProbe,
  probeDir,
  probeHarnessRelativePath,
  probePathFor,
  pruneProbes,
  resolveProbeId,
  saveProbe,
  writeCurrentProbeId,
} from "./probe-state.js";
import type { ForagerSpec, ProbePhase, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, GrillRunOptions } from "../types/types.js";
import { accumulateSessionUsage } from "../types/usage.js";
import { startKeepAwakeForCommand, type KeepAwakeHandle } from "../os/keep-awake-lifecycle.js";

type ProbeTransportOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "exhausted" };

const PROBE_SIGNAL_EXIT_CODE = 130;

export interface ProbeLoopPorts {
  runChef(prompt: string): Promise<string>;
  foragerPool: ForagerPoolPorts;
  burnerSandbox: BurnerSandboxPorts;
  acquireHarnessLock(config: GrillConfig, options?: AcquireHarnessLockOptions): HarnessLock;
}

export type ProbeLoopRunOptions = GrillRunOptions & {
  probePorts?: ProbeLoopPorts;
};

function transportBackoffMs(attempt: number): number {
  return Math.min(100 * 2 ** Math.max(attempt - 1, 0), 1000);
}

async function runProbeWithTransportRetry<T>(
  config: GrillConfig,
  probe: ProbeSessionState,
  phaseLabel: string,
  fn: () => Promise<T>,
): Promise<ProbeTransportOutcome<T>> {
  const budget = config.maxTransportRetries;
  let attempt = 0;

  while (true) {
    try {
      return { status: "ok", value: await fn() };
    } catch (err) {
      if (!(err instanceof RecoverableSessionError)) {
        throw err;
      }

      attempt += 1;
      saveProbe(config, probe);
      logProbe(config, probe, `transport stall — retrying ${phaseLabel} (${attempt}/${budget})`);

      if (attempt >= budget) {
        logProbe(
          config,
          probe,
          `transport retries exhausted for ${phaseLabel} — probe failed`,
        );
        return { status: "exhausted" };
      }

      await new Promise((resolveDelay) => setTimeout(resolveDelay, transportBackoffMs(attempt)));
    }
  }
}

export function parseAnglesVerdict(text: string): "READY" | "BLOCKED" | null {
  const matches = [...text.matchAll(/^\s*ANGLES:\s*(READY|BLOCKED)\b/gim)];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as "READY" | "BLOCKED";
}

export function parseProbeVerdict(text: string): "DONE" | "BLOCKED" | null {
  const matches = [...text.matchAll(/^\s*PROBE:\s*(DONE|BLOCKED)\b/gim)];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as "DONE" | "BLOCKED";
}

function angleLimits(config: GrillConfig): AngleLimits {
  return {
    maxForagers: config.maxParallelForagers ?? 4,
    maxBurners: config.maxBurners ?? 2,
    maxBurnerIterations: config.maxBurnerIterations ?? 5,
  };
}

function hasFocalTest(config: GrillConfig): boolean {
  return config.testCommands.length > 0;
}

function focalTestLabel(config: GrillConfig): string {
  return hasFocalTest(config) ? config.testCommands[0]! : "(none)";
}

function regressionTestsLabel(config: GrillConfig): string {
  const regression = config.testCommands.slice(1);
  if (regression.length === 0) {
    return "(none)";
  }
  return regression.join(", ");
}

function countAngleSources(specs: readonly ForagerSpec[]): {
  codebase: number;
  web: number;
  burner: number;
} {
  let codebase = 0;
  let web = 0;
  let burner = 0;
  for (const spec of specs) {
    if (spec.source === "codebase") codebase += 1;
    if (spec.source === "web") web += 1;
    if (spec.source === "burner") burner += 1;
  }
  return { codebase, web, burner };
}

function formatAnglePlanLog(specs: readonly ForagerSpec[]): string {
  const counts = countAngleSources(specs);
  return `angles ready — ${specs.length} foragers (${counts.codebase} codebase, ${counts.web} web, ${counts.burner} burner)`;
}

function logAngleAdjustments(
  config: GrillConfig,
  probe: ProbeSessionState,
  adjustments: readonly AngleAdjustment[],
): void {
  let loggedNoFocalTest = false;
  for (const adjustment of adjustments) {
    if (adjustment.kind === "injected-web") {
      logProbe(config, probe, "injected mandatory web angle — chef omitted one");
      continue;
    }
    if (adjustment.kind === "dropped-burner" && adjustment.detail.includes("no focal test")) {
      if (!loggedNoFocalTest) {
        logProbe(config, probe, "no focal test — burner angles dropped");
        loggedNoFocalTest = true;
      }
      continue;
    }
    logProbe(config, probe, adjustment.detail);
  }
}

function dropBurnersWithoutFocalTest(
  specs: ForagerSpec[],
  focalTestAvailable: boolean,
): { specs: ForagerSpec[]; adjustments: AngleAdjustment[] } {
  if (focalTestAvailable) {
    return { specs, adjustments: [] };
  }

  const kept: ForagerSpec[] = [];
  const adjustments: AngleAdjustment[] = [];
  let droppedAny = false;

  for (const spec of specs) {
    if (spec.source === "burner") {
      droppedAny = true;
      adjustments.push({
        kind: "dropped-burner",
        angleId: spec.id,
        detail: "no focal test — burner angles dropped",
      });
      continue;
    }
    kept.push(spec);
  }

  if (!droppedAny) {
    return { specs, adjustments: [] };
  }
  return { specs: kept, adjustments };
}

function normalizePlannedAngles(
  markdown: string,
  config: GrillConfig,
  probe: ProbeSessionState,
): ForagerSpec[] {
  const parsed = parseAngles(markdown);
  const focal = hasFocalTest(config) ? config.testCommands[0]! : null;
  const validated = validateAngles(parsed, angleLimits(config), focal);
  const withWeb = ensureWebAngle(validated.specs, probe.brief);
  const focalAvailable = hasFocalTest(config);
  const withoutBurners = dropBurnersWithoutFocalTest(withWeb.specs, focalAvailable);

  const adjustments = [
    ...validated.adjustments,
    ...withWeb.adjustments,
    ...withoutBurners.adjustments,
  ];
  logAngleAdjustments(config, probe, adjustments);

  if (withoutBurners.specs.length === 0) {
    throw new AnglesValidationError("(plan)", "no angles remain after validation");
  }

  return withoutBurners.specs;
}

function readAnglesMarkdown(config: GrillConfig, probeId: string): string {
  const anglesPath = probePathFor(config, probeId, "ANGLES.md");
  if (!existsSync(anglesPath)) {
    throw new AnglesValidationError("(plan)", "ANGLES.md missing after chef run");
  }
  return readFileSync(anglesPath, "utf8");
}

function redactAnglesFile(config: GrillConfig, probeId: string): void {
  const anglesPath = probePathFor(config, probeId, "ANGLES.md");
  if (!existsSync(anglesPath)) {
    return;
  }
  const raw = readFileSync(anglesPath, "utf8");
  writeFileSync(anglesPath, redactSecrets(raw, config.apiKey));
}

function angleReportIsComplete(
  config: GrillConfig,
  probeId: string,
  spec: ForagerSpec,
): boolean {
  const reportPath = probePathFor(config, probeId, `findings/${spec.id}.md`);
  if (!existsSync(reportPath)) {
    return false;
  }
  const body = readBoundedArtifact(reportPath, ARTIFACT_CAPS.angleReport.maxBytes);
  return validateAngleReportBody(body, spec.source) === null;
}

function pendingForageSpecs(config: GrillConfig, probe: ProbeSessionState): ForagerSpec[] {
  const angles = probe.angles ?? [];
  const completed = new Set(probe.completedAngleIds ?? []);
  return angles.filter((spec) => {
    if (!completed.has(spec.id)) {
      return true;
    }
    return !angleReportIsComplete(config, probe.probeId, spec);
  });
}

function burnerSpecs(probe: ProbeSessionState): Array<ForagerSpec & { source: "burner" }> {
  return (probe.angles ?? []).filter(
    (spec): spec is ForagerSpec & { source: "burner" } => spec.source === "burner",
  );
}

function failProbe(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
  reason: string,
): number {
  probe.phase = "failed";
  probe.failureReason = reason;
  saveProbe(config, probe);
  logProbe(config, probe, `probe went cold — ${reason}`);
  reconcileOrphanSandboxes(config, probe, ports.burnerSandbox);
  return 1;
}

function destroyAllSandboxes(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
): void {
  reconcileOrphanSandboxes(config, probe, ports.burnerSandbox);
  const sandboxPaths = probe.sandboxPaths ?? {};
  const probeDirectory = probeDir(config, probe.probeId);
  const sourceCheckout = probe.sourceCheckoutPath;
  for (const angleId of Object.keys(sandboxPaths)) {
    removeSandboxWorktree(sourceCheckout, probeDirectory, probe.probeId, angleId, ports.burnerSandbox.git);
    logProbe(config, probe, `burner ${angleId} — sandbox killed`);
  }
  probe.sandboxPaths = {};
}

function clearProbeArtifacts(config: GrillConfig, probeId: string): void {
  const artifactNames = ["ANGLES.md", "FINDINGS.md"];
  for (const name of artifactNames) {
    const path = probePathFor(config, probeId, name);
    if (existsSync(path)) {
      rmSync(path, { force: true });
    }
  }

  for (const subdir of ["findings", "patches"] as const) {
    const dir = probePathFor(config, probeId, subdir);
    if (!existsSync(dir)) {
      continue;
    }
    for (const entry of readdirSync(dir)) {
      rmSync(probePathFor(config, probeId, `${subdir}/${entry}`), { force: true });
    }
  }
}

function clearAngleProgress(config: GrillConfig, probe: ProbeSessionState): void {
  clearProbeArtifacts(config, probe.probeId);
  probe.angles = undefined;
  probe.completedAngleIds = [];
  probe.blockedAngleIds = [];
  probe.burnerOutcomes = [];
  probe.sandboxPaths = {};
  probe.findingsPath = undefined;
  probe.failureReason = undefined;
}

function buildAnglesPlanningPrompt(config: GrillConfig, probe: ProbeSessionState): string {
  const probeId = probe.probeId;
  return buildAnglesPrompt({
    anglesPath: probeHarnessRelativePath(config, probeId, "ANGLES.md"),
    briefPath: probeHarnessRelativePath(config, probeId, "BRIEF.md"),
    sourceCheckout: probe.sourceCheckoutPath,
    focalTest: focalTestLabel(config),
    regressionTests: regressionTestsLabel(config),
    maxForagers: angleLimits(config).maxForagers,
    maxBurners: angleLimits(config).maxBurners,
    maxBurnerIterations: angleLimits(config).maxBurnerIterations,
  });
}

function buildSynthesisPrompt(config: GrillConfig, probe: ProbeSessionState): string {
  const probeId = probe.probeId;
  return buildSynthesizePrompt({
    findingsPath: probeHarnessRelativePath(config, probeId, "FINDINGS.md"),
    briefPath: probeHarnessRelativePath(config, probeId, "BRIEF.md"),
    anglesPath: probeHarnessRelativePath(config, probeId, "ANGLES.md"),
    findingsDir: probeHarnessRelativePath(config, probeId, "findings"),
    patchesDir: probeHarnessRelativePath(config, probeId, "patches"),
    burnerVerdicts: formatBurnerVerdictsBlock(probe.burnerOutcomes ?? []),
    blockedAngles: formatBlockedAnglesBlock(probe.blockedAngleIds ?? []),
    probeId,
  });
}

async function phasePlanAngles(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
): Promise<number | null> {
  logProbe(config, probe, "chef is scouting angles");

  let replanFeedback: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const basePrompt = buildAnglesPlanningPrompt(config, probe);
    const prompt = replanFeedback
      ? `${basePrompt}\n\nYour previous ANGLES.md was rejected: ${replanFeedback}. Fix this and rewrite the file.`
      : basePrompt;
    const chefResult = await runProbeWithTransportRetry(config, probe, "chef angles", () =>
      ports.runChef(prompt),
    );
    if (chefResult.status === "exhausted") {
      return failProbe(config, probe, ports, "transport retries exhausted during chef angles");
    }

    const chefOutput = chefResult.value;
    const verdict = parseAnglesVerdict(chefOutput);
    if (verdict === "BLOCKED") {
      return failProbe(config, probe, ports, "chef blocked angle planning");
    }
    if (verdict !== "READY") {
      if (attempt === 1) {
        return failProbe(config, probe, ports, "chef angles missing ANGLES: READY verdict");
      }
      replanFeedback = "missing ANGLES: READY verdict line";
      logProbe(config, probe, `angle plan rejected — ${replanFeedback}`);
      continue;
    }

    try {
      const markdown = readAnglesMarkdown(config, probe.probeId);
      const specs = normalizePlannedAngles(markdown, config, probe);
      redactAnglesFile(config, probe.probeId);
      probe.angles = specs;
      logProbe(config, probe, formatAnglePlanLog(specs));
      probe.phase = "forage";
      saveProbe(config, probe);
      return null;
    } catch (err) {
      const reason =
        err instanceof AnglesValidationError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err);
      if (attempt === 1) {
        return failProbe(config, probe, ports, reason);
      }
      replanFeedback = reason;
      logProbe(config, probe, `angle plan rejected — ${reason}`);
    }
  }

  return failProbe(config, probe, ports, "angle planning failed");
}

async function phaseForage(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
): Promise<number | null> {
  reconcileOrphanSandboxes(config, probe, ports.burnerSandbox);

  const webAngles = (probe.angles ?? []).filter((spec) => spec.source === "web");
  if (webAngles.length > 0) {
    const provider = createAgentProvider(config);
    if (!provider.capabilities().webSearch) {
      return failProbe(config, probe, ports, "provider lacks web search capability for web angles");
    }
  }

  const pending = pendingForageSpecs(config, probe);
  if (pending.length > 0) {
    try {
      await runForagerPool(config, probe, pending, ports.foragerPool);
    } catch (err) {
      if (err instanceof ProbeTransportExhaustedError) {
        return failProbe(config, probe, ports, err.message);
      }
      if (err instanceof ProviderFatalError) {
        return failProbe(config, probe, ports, `provider fatal — ${err.message}`);
      }
      throw err;
    }
    saveProbe(config, probe);
  }

  const angles = probe.angles ?? [];
  const completed = new Set(probe.completedAngleIds ?? []);
  const blocked = new Set(probe.blockedAngleIds ?? []);

  if (angles.length > 0 && completed.size === 0 && blocked.size === angles.length) {
    return failProbe(config, probe, ports, "every forager blocked");
  }

  if (
    webAngles.length > 0 &&
    webAngles.every((spec) => blocked.has(spec.id) && !completed.has(spec.id))
  ) {
    return failProbe(config, probe, ports, "mandatory web angle blocked");
  }

  const incompleteCompleted = (probe.completedAngleIds ?? []).filter(
    (angleId) => {
      const spec = angles.find((angle) => angle.id === angleId);
      return spec ? !angleReportIsComplete(config, probe.probeId, spec) : true;
    },
  );
  if (incompleteCompleted.length > 0) {
    probe.completedAngleIds = (probe.completedAngleIds ?? []).filter(
      (angleId) => !incompleteCompleted.includes(angleId),
    );
    saveProbe(config, probe);
    return null;
  }

  probe.phase = burnerSpecs(probe).length > 0 ? "review-burners" : "synthesize";
  saveProbe(config, probe);
  return null;
}

function createTransportReviewPorts(
  config: GrillConfig,
  probe: ProbeSessionState,
  runChef: (prompt: string) => Promise<string>,
): BurnerReviewPorts {
  return {
    runChef: async (prompt) => {
      const result = await runProbeWithTransportRetry(config, probe, "burner review", () =>
        runChef(prompt),
      );
      if (result.status === "exhausted") {
        throw new ProbeTransportExhaustedError("burner review");
      }
      return result.value;
    },
    logProbe: (cfg, session, message) => logProbe(cfg, session, message),
    saveProbe: (cfg, session) => saveProbe(cfg, session),
  };
}

async function phaseReviewBurners(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
): Promise<number | null> {
  try {
    await reviewBurners(
      config,
      probe,
      createTransportReviewPorts(config, probe, (prompt) => ports.runChef(prompt)),
    );
  } catch (err) {
    if (err instanceof ProbeTransportExhaustedError) {
      return failProbe(config, probe, ports, err.message);
    }
    throw err;
  }

  probe.phase = "synthesize";
  saveProbe(config, probe);
  return null;
}

async function phaseSynthesize(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ProbeLoopPorts,
): Promise<number> {
  logProbe(config, probe, "foragers back from the field — chef synthesizing");

  let synthesisFeedback: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const basePrompt = buildSynthesisPrompt(config, probe);
    const prompt = synthesisFeedback
      ? `${basePrompt}\n\nYour previous synthesis attempt was rejected: ${synthesisFeedback}. Fix this and try again.`
      : basePrompt;
    const chefResult = await runProbeWithTransportRetry(config, probe, "chef synthesize", () =>
      ports.runChef(prompt),
    );
    if (chefResult.status === "exhausted") {
      return failProbe(config, probe, ports, "transport retries exhausted during synthesis");
    }

    const verdict = parseProbeVerdict(chefResult.value);
    if (verdict === "BLOCKED") {
      return failProbe(config, probe, ports, "chef blocked synthesis");
    }

    const findingsDiskPath = probePathFor(config, probe.probeId, "FINDINGS.md");
    const diskBody = existsSync(findingsDiskPath)
      ? readBoundedArtifact(findingsDiskPath, ARTIFACT_CAPS.findings.maxBytes)
      : "";

    if (verdict === "DONE") {
      const schemaError = validateFindingsBody(diskBody);
      if (schemaError) {
        synthesisFeedback = schemaError;
        logProbe(config, probe, `synthesis incomplete — ${synthesisFeedback}`);
        continue;
      }
      const writeResult = writeFindings(config, probe, diskBody);
      const findingsPath = probeHarnessRelativePath(config, probe.probeId, "FINDINGS.md");
      probe.findingsPath = findingsPath;
      probe.phase = "done";
      saveProbe(config, probe);
      reconcileOrphanSandboxes(config, probe, ports.burnerSandbox);
      logProbe(config, probe, `recon complete — findings at ${findingsPath}`);
      console.log(writeResult.path);
      return 0;
    }

    synthesisFeedback =
      verdict === null
        ? "missing the PROBE: DONE verdict line"
        : `FINDINGS.md missing or empty at ${probeHarnessRelativePath(config, probe.probeId, "FINDINGS.md")}`;
    logProbe(config, probe, `synthesis incomplete — ${synthesisFeedback}`);
  }

  return failProbe(config, probe, ports, synthesisFeedback ?? "synthesis failed");
}

function resolveResumePhase(
  probe: ProbeSessionState,
  options: GrillRunOptions,
): ProbePhase | "exit-done" | "exit-failed" | "force-replan" {
  if (options.force && probe.phase !== "done") {
    return "force-replan";
  }

  switch (probe.phase) {
    case "done":
      return "exit-done";
    case "failed":
      return options.force ? "force-replan" : "exit-failed";
    case "plan-angles":
    case "forage":
    case "review-burners":
    case "synthesize":
      return probe.phase;
    default:
      return probe.phase;
  }
}

export function createDefaultProbeLoopPorts(
  config: GrillConfig,
  getProbe: () => ProbeSessionState,
  hooks?: AgentRunHooks,
): ProbeLoopPorts {
  const provider = createAgentProvider(config);
  const git = createProcessGitRunner();

  const burnerSandbox: BurnerSandboxPorts = {
    git,
    async runForager(input) {
      const probe = getProbe();
      const foragerResult = await runProbeWithTransportRetry(
        config,
        probe,
        `forager ${input.spec.id}`,
        () =>
          provider.runForager({
            source: input.spec.source,
            prompt: input.prompt,
            cwd: input.cwd,
            hooks: withEventContext(hooks, { angleId: input.spec.id }),
          }),
      );
      if (foragerResult.status === "exhausted") {
        throw new ProbeTransportExhaustedError(`forager ${input.spec.id}`);
      }
      const diskPath = probePathFor(config, probe.probeId, `findings/${input.spec.id}.md`);
      const reportBody = existsSync(diskPath) ? readFileSync(diskPath, "utf8") : "";
      return { output: foragerResult.value, reportBody };
    },
    runArgvCommand,
    logProbe: (cfg, probe, message) => logProbe(cfg, probe, message),
    saveProbe: (cfg, session) => saveProbe(cfg, session),
  };

  const foragerPool: ForagerPoolPorts = {
    git,
    runForager: burnerSandbox.runForager,
    async runBurner(input) {
      return runBurner(input.config, input.probe, input.spec, burnerSandbox);
    },
    writeAngleReport: (cfg, probe, angleId, body) => writeAngleReport(cfg, probe, angleId, body),
    logProbe: (cfg, probe, message) => logProbe(cfg, probe, message),
  };

  return {
    runChef: (prompt) => provider.runChef(prompt, hooks),
    foragerPool,
    burnerSandbox,
    acquireHarnessLock,
  };
}

export async function runProbeLoop(options: ProbeLoopRunOptions): Promise<number> {
  const config: GrillConfig = options;
  let probe: ProbeSessionState | null = null;
  let ports = options.probePorts;
  const harnessLock = (ports ?? { acquireHarnessLock }).acquireHarnessLock(config, {
    takeoverStale: options.takeoverStale ?? false,
  });

  let shutdownRequested = false;
  let lockOwnershipLost = false;
  const heartbeatTimer = setInterval(() => {
    try {
      harnessLock.heartbeat();
    } catch (err) {
      lockOwnershipLost = true;
      if (probe) {
        logProbe(
          config,
          probe,
          err instanceof LockLostError
            ? "kitchen.lock ownership lost — aborting probe"
            : "kitchen.lock heartbeat failed — aborting probe",
        );
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  const stopHeartbeatAndReleaseLock = (): void => {
    clearInterval(heartbeatTimer);
    if (!lockOwnershipLost) {
      harnessLock.release();
    }
  };

  let keepAwakeHandle: KeepAwakeHandle | null = null;
  let pendingKeepAwakeLogLine: string | undefined;

  const flushPendingKeepAwakeLog = (): void => {
    if (pendingKeepAwakeLogLine === undefined || probe === null) {
      return;
    }
    logProbe(config, probe, pendingKeepAwakeLogLine);
    pendingKeepAwakeLogLine = undefined;
  };

  const releaseKeepAwake = (): void => {
    try {
      keepAwakeHandle?.release();
    } catch {
    }
    keepAwakeHandle = null;
  };

  keepAwakeHandle = startKeepAwakeForCommand({
    allowDisplaySleep: options.allowDisplaySleep,
    reason: "cook probe loop",
    log: (line) => {
      if (probe !== null) {
        logProbe(config, probe, line);
        return;
      }
      pendingKeepAwakeLogLine = line;
    },
  });

  const removeSignalHandlers = installSignalHandlers({
    onForceExit: () => {
      releaseKeepAwake();
      stopHeartbeatAndReleaseLock();
      process.exit(PROBE_SIGNAL_EXIT_CODE);
    },
    onGracefulShutdown: async () => {
      if (shutdownRequested) return;
      shutdownRequested = true;
      if (probe) {
        logProbe(config, probe, "shutdown requested — killing burner sandboxes");
      }
      if (probe && ports) {
        try {
          destroyAllSandboxes(config, probe, ports);
        } catch {
        }
        try {
          saveProbe(config, probe);
        } catch {
        }
      }
      releaseKeepAwake();
      stopHeartbeatAndReleaseLock();
      process.exit(PROBE_SIGNAL_EXIT_CODE);
    },
  });

  try {
    if (!ports) {
      const emitProbeEvent = (event: Parameters<NonNullable<AgentRunHooks["onEvent"]>>[0]) => {
        if (!probe) return;
        probeEventSink(config, probe.probeId, () => ({ phase: probe!.phase }))(event);
      };
      const agentHooks: AgentRunHooks = {
        onUsage: (role, usage) => {
          if (!usage || !probe) return;
          probe.usage = accumulateSessionUsage(probe.usage, role, usage);
          saveProbe(config, probe);
        },
        onEvent: emitProbeEvent,
      };
      ports = createDefaultProbeLoopPorts(config, () => probe!, agentHooks);
    }

    const probeId = resolveProbeId(config, options.probeId);
    if (options.resume) {
      if (!probeId) {
        throw new Error(
          `No probe to resume (missing ${config.kitchenDir}/CURRENT_PROBE or session.json)`,
        );
      }
      probe = loadProbeById(config, probeId);
      if (!probe) {
        throw new Error(`Probe not found: ${probeId}`);
      }
      writeCurrentProbeId(config, probeId);
      logProbe(config, probe, `reheating probe ${probe.probeId} (phase=${probe.phase})`);
    } else {
      const brief = options.spec.trim();
      if (!brief) {
        throw new Error("Provide a brief string or use --resume");
      }
      const deleted = pruneProbes(config);
      probe = initProbe(config, brief);
      if (deleted.length > 0) {
        logProbe(config, probe, `clearing stale tickets from the rail (${deleted.length} probes)`);
      }
      logProbe(config, probe, `opening recon — probe ${probe.probeId}`);
    }
    flushPendingKeepAwakeLog();

    if (!probe.sourceCheckoutPath) {
      probe.sourceCheckoutPath = resolve(config.cwd);
      saveProbe(config, probe);
    }

    if (options.resume) {
      const resumeAction = resolveResumePhase(probe, options);
      if (resumeAction === "exit-done") {
        const findingsDiskPath = probePathFor(config, probe.probeId, "FINDINGS.md");
        const findingsBody = existsSync(findingsDiskPath)
          ? readBoundedArtifact(findingsDiskPath, ARTIFACT_CAPS.findings.maxBytes)
          : "";
        const schemaError = validateFindingsBody(findingsBody);
        if (schemaError) {
          return failProbe(config, probe, ports, `probe marked done but FINDINGS invalid — ${schemaError}`);
        }
        const findingsPath =
          probe.findingsPath ?? probeHarnessRelativePath(config, probe.probeId, "FINDINGS.md");
        console.log(findingsPath);
        return 0;
      }
      if (resumeAction === "exit-failed") {
        const reason = probe.failureReason ?? "probe failed";
        console.log(reason);
        return 1;
      }
      if (resumeAction === "force-replan") {
        clearAngleProgress(config, probe);
        destroyAllSandboxes(config, probe, ports);
        probe.phase = "plan-angles";
        saveProbe(config, probe);
        logProbe(config, probe, "force restart — artifacts cleared, sandboxes torn down, replanning angles");
      }
    }

    if (options.dryRun) {
      const exitCode = await phasePlanAngles(config, probe, ports);
      if (exitCode !== null) {
        return exitCode;
      }
      const anglesPath = probeHarnessRelativePath(config, probe.probeId, "ANGLES.md");
      console.log(anglesPath);
      return 0;
    }

    while (probe.phase !== "done" && probe.phase !== "failed") {
      if (lockOwnershipLost) {
        return failProbe(config, probe, ports, "kitchen.lock ownership lost");
      }
      let exitCode: number | null = null;

      switch (probe.phase) {
        case "plan-angles":
          exitCode = await phasePlanAngles(config, probe, ports);
          break;
        case "forage":
          exitCode = await phaseForage(config, probe, ports);
          break;
        case "review-burners":
          exitCode = await phaseReviewBurners(config, probe, ports);
          break;
        case "synthesize":
          return await phaseSynthesize(config, probe, ports);
        default:
          return failProbe(config, probe, ports, `unknown probe phase ${probe.phase}`);
      }

      if (exitCode !== null) {
        return exitCode;
      }
    }

    if (probe.phase === "done") {
      const findingsDiskPath = probePathFor(config, probe.probeId, "FINDINGS.md");
      const findingsBody = existsSync(findingsDiskPath)
        ? readBoundedArtifact(findingsDiskPath, ARTIFACT_CAPS.findings.maxBytes)
        : "";
      const schemaError = validateFindingsBody(findingsBody);
      if (schemaError) {
        return failProbe(config, probe, ports, `probe marked done but FINDINGS invalid — ${schemaError}`);
      }
      const findingsPath =
        probe.findingsPath ?? probeHarnessRelativePath(config, probe.probeId, "FINDINGS.md");
      console.log(findingsPath);
      return 0;
    }

    return 1;
  } catch (err) {
    if (probe && ports) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        failProbe(config, probe, ports, message);
      } catch {
      }
      try {
        reconcileOrphanSandboxes(config, probe, ports.burnerSandbox);
      } catch {
      }
    }
    throw err;
  } finally {
    removeSignalHandlers();
    releaseKeepAwake();
    stopHeartbeatAndReleaseLock();
  }
}
