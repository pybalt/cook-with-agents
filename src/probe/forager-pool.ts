import { ProviderFatalError } from "../agents/errors.js";
import {
  buildForagerCodebasePrompt,
  buildForagerWebPrompt,
} from "../prompts/prompts.js";
import {
  createProcessGitRunner,
  runGitBestEffort,
  type GitRunner,
} from "../kitchen/worktrees/index.js";
import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
import {
  quarantineAngleReportOnDisk,
  validateAngleReportBody,
  type ArtifactWriteResult,
} from "./findings-format.js";
import { probeHarnessRelativePath } from "./probe-state.js";
import {
  parseForageVerdict,
  ProbeTransportExhaustedError,
  type ForagerPoolPorts,
} from "./probe-ports.js";

export type ForagerPoolResult = {
  completedAngleIds: string[];
  blockedAngleIds: string[];
};

type AngleRunOutcome =
  | { angleId: string; status: "completed" }
  | { angleId: string; status: "blocked"; reason: string };

function maxParallelForagers(config: GrillConfig): number {
  return config.maxParallelForagers ?? 4;
}

function findingRelativePath(config: GrillConfig, probeId: string, angleId: string): string {
  return probeHarnessRelativePath(config, probeId, `findings/${angleId}.md`);
}

function rethrowIfFatal(err: unknown): void {
  if (err instanceof ProviderFatalError || err instanceof ProbeTransportExhaustedError) {
    throw err;
  }
}

function isFatalError(err: unknown): boolean {
  return err instanceof ProviderFatalError || err instanceof ProbeTransportExhaustedError;
}

function isKitchenRelativePath(path: string, kitchenDir: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const kitchen = kitchenDir.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized === kitchen || normalized.startsWith(`${kitchen}/`);
}

function captureCheckoutSnapshot(
  cwd: string,
  git: GitRunner,
  kitchenDir: string,
): string {
  const status = runGitBestEffort(git, cwd, ["status", "--porcelain"]).stdout;
  const filteredStatus = status
    .split(/\r?\n/)
    .filter((line) => {
      if (!line) return false;
      const path = line.slice(3).trim();
      return path.length > 0 && !isKitchenRelativePath(path, kitchenDir);
    })
    .join("\n");
  const diff = runGitBestEffort(git, cwd, ["diff", "--", `:(exclude)${kitchenDir}`]).stdout;
  return `${filteredStatus}\n---\n${diff}`;
}

function resolveGit(ports: ForagerPoolPorts): GitRunner {
  return ports.git ?? createProcessGitRunner();
}

function blockedOutcome(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ForagerPoolPorts,
  angleId: string,
  reason: string,
): AngleRunOutcome {
  if (quarantineAngleReportOnDisk(config, probe, angleId)) {
    ports.logProbe(config, probe, `forager ${angleId} left a partial report — quarantined on disk`);
  }
  return { angleId, status: "blocked", reason };
}

function logReportTrimNote(
  config: GrillConfig,
  probe: ProbeSessionState,
  ports: ForagerPoolPorts,
  angleId: string,
  written: ArtifactWriteResult,
): void {
  const notes: string[] = [];
  if (written.strippedFencedBlocks > 0) {
    notes.push(`stripped ${written.strippedFencedBlocks} fenced block(s)`);
  }
  if (written.truncatedLines > 0) {
    notes.push(`truncated ${written.truncatedLines} line(s)`);
  }
  if (written.truncatedBytes > 0) {
    notes.push(`truncated ${written.truncatedBytes} byte(s)`);
  }
  if (notes.length > 0) {
    ports.logProbe(config, probe, `forager ${angleId} report trimmed — ${notes.join(", ")}`);
  }
}

async function runBoundedParallelSettled<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let fatalErr: unknown = null;

  async function runWorker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      try {
        results[index] = await worker(items[index]!);
      } catch (err) {
        if (isFatalError(err)) {
          fatalErr = err;
        } else {
          throw err;
        }
      }
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (fatalErr) {
    throw fatalErr;
  }

  return results;
}

async function runCodebaseOrWebAngle(
  config: GrillConfig,
  probe: ProbeSessionState,
  spec: ForagerSpec,
  ports: ForagerPoolPorts,
): Promise<AngleRunOutcome> {
  const findingPath = findingRelativePath(config, probe.probeId, spec.id);
  const cwd = probe.sourceCheckoutPath;
  const git = resolveGit(ports);
  const checkoutBefore = captureCheckoutSnapshot(cwd, git, config.kitchenDir);

  if (spec.source !== "codebase" && spec.source !== "web") {
    throw new Error(`expected codebase or web angle, got ${spec.source}`);
  }

  let prompt: string;
  if (spec.source === "codebase") {
    ports.logProbe(config, probe, `forager ${spec.id} [codebase] heading out`);
    prompt = buildForagerCodebasePrompt({
      cwd,
      angleId: spec.id,
      angleBrief: spec.brief,
      angleRefs: (spec.refs ?? []).join(", "),
      findingPath,
    });
  } else {
    ports.logProbe(config, probe, `forager ${spec.id} [web] heading out`);
    prompt = buildForagerWebPrompt({
      cwd,
      angleId: spec.id,
      angleBrief: spec.brief,
      angleQueries: (spec.queries ?? []).join(", "),
      findingPath,
    });
  }

  let runResult;
  try {
    runResult = await ports.runForager({ spec, prompt, cwd, findingPath });
  } catch (err) {
    rethrowIfFatal(err);
    const reason = err instanceof Error ? err.message : String(err);
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
    return blockedOutcome(config, probe, ports, spec.id, reason);
  }

  const checkoutAfter = captureCheckoutSnapshot(cwd, git, config.kitchenDir);
  if (checkoutBefore !== checkoutAfter) {
    ports.logProbe(
      config,
      probe,
      `forager ${spec.id} mutated source checkout — blocked without restoring user work`,
    );
    return blockedOutcome(
      config,
      probe,
      ports,
      spec.id,
      "source checkout mutated during read-only forage",
    );
  }

  const output = runResult.output.trim();
  if (!output) {
    const reason = "no agent output";
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
    return blockedOutcome(config, probe, ports, spec.id, reason);
  }

  const verdict = parseForageVerdict(output);
  if (verdict === null) {
    const reason = "missing FORAGE verdict";
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
    return blockedOutcome(config, probe, ports, spec.id, reason);
  }

  if (verdict === "BLOCKED") {
    return blockedOutcome(config, probe, ports, spec.id, "FORAGE: BLOCKED");
  }

  const reportBody = runResult.reportBody.trim();
  if (!reportBody) {
    const reason = "empty angle report";
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
    return blockedOutcome(config, probe, ports, spec.id, reason);
  }

  const written = ports.writeAngleReport(config, probe, spec.id, reportBody);
  logReportTrimNote(config, probe, ports, spec.id, written);
  const schemaError = validateAngleReportBody(written.body, spec.source);
  if (schemaError) {
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${schemaError}`);
    return blockedOutcome(config, probe, ports, spec.id, schemaError);
  }
  return { angleId: spec.id, status: "completed" };
}

async function runBurnerAngle(
  config: GrillConfig,
  probe: ProbeSessionState,
  spec: ForagerSpec & { source: "burner" },
  ports: ForagerPoolPorts,
): Promise<AngleRunOutcome> {
  try {
    const result = await ports.runBurner({ config, probe, spec });
    const reportBody = result.reportBody.trim();
    if (!reportBody) {
      const reason = "empty burner report";
      ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
      return blockedOutcome(config, probe, ports, spec.id, reason);
    }
    const written = ports.writeAngleReport(config, probe, spec.id, reportBody);
    logReportTrimNote(config, probe, ports, spec.id, written);
    const schemaError = validateAngleReportBody(written.body, "burner");
    if (schemaError) {
      ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${schemaError}`);
      return blockedOutcome(config, probe, ports, spec.id, schemaError);
    }
    return { angleId: spec.id, status: "completed" };
  } catch (err) {
    rethrowIfFatal(err);
    const reason = err instanceof Error ? err.message : String(err);
    ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
    return blockedOutcome(config, probe, ports, spec.id, reason);
  }
}

async function runAngle(
  config: GrillConfig,
  probe: ProbeSessionState,
  spec: ForagerSpec,
  ports: ForagerPoolPorts,
): Promise<AngleRunOutcome> {
  if (spec.source === "burner") {
    return runBurnerAngle(config, probe, spec, ports);
  }
  return runCodebaseOrWebAngle(config, probe, spec, ports);
}

export async function runForagerPool(
  config: GrillConfig,
  probe: ProbeSessionState,
  specs: readonly ForagerSpec[],
  ports: ForagerPoolPorts,
): Promise<ForagerPoolResult> {
  const outcomes = await runBoundedParallelSettled(
    specs,
    maxParallelForagers(config),
    (spec) => runAngle(config, probe, spec, ports),
  );

  const completedAngleIds: string[] = [];
  const blockedAngleIds: string[] = [];

  for (const outcome of outcomes) {
    if (outcome.status === "completed") {
      completedAngleIds.push(outcome.angleId);
      continue;
    }
    blockedAngleIds.push(outcome.angleId);
  }

  const completedSet = new Set(probe.completedAngleIds ?? []);
  for (const angleId of completedAngleIds) {
    completedSet.add(angleId);
  }

  const blockedSet = new Set(probe.blockedAngleIds ?? []);
  for (const angleId of completedAngleIds) {
    blockedSet.delete(angleId);
  }
  for (const angleId of blockedAngleIds) {
    if (!completedSet.has(angleId)) {
      blockedSet.add(angleId);
    }
  }

  probe.completedAngleIds = [...completedSet];
  probe.blockedAngleIds = [...blockedSet];

  return { completedAngleIds, blockedAngleIds };
}
