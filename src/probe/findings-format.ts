import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { redactSecrets } from "../kitchen/secrets.js";
import { assertSafeSessionId, harnessRoot } from "../kitchen/state.js";
import type { BurnerOutcome, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";

const PROBES_DIR = "probes";
const FINDINGS_SUBDIR = "findings";
const FINDINGS_FILE = "FINDINGS.md";
const FENCED_BLOCK_PATTERN = /```[\s\S]*?```/g;

export type ArtifactCaps = {
  maxLines: number;
};

export const ARTIFACT_CAPS = {
  angleReport: { maxLines: 80 },
  findings: { maxLines: 120 },
} as const satisfies Record<string, ArtifactCaps>;

export type EnforceArtifactCapsResult = {
  body: string;
  strippedFencedBlocks: number;
  truncatedLines: number;
};

export type ArtifactWriteResult = EnforceArtifactCapsResult & {
  path: string;
};

function pathEscapesRoot(root: string, target: string, allowEqual: boolean): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!allowEqual && rel === "") return true;
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function assertPathInsideRoot(root: string, target: string): void {
  if (pathEscapesRoot(root, target, false)) {
    throw new Error(`Path escapes probes root: ${target}`);
  }
}

function assertPathInsideProbe(probeRoot: string, target: string): void {
  if (pathEscapesRoot(probeRoot, target, true)) {
    throw new Error(`Path escapes probe directory: ${target}`);
  }
}

function probesRoot(config: GrillConfig): string {
  return join(harnessRoot(config), PROBES_DIR);
}

function probeDirectory(config: GrillConfig, probeId: string): string {
  assertSafeSessionId(probeId);
  const root = resolve(probesRoot(config));
  const dir = resolve(root, probeId);
  assertPathInsideRoot(root, dir);
  return dir;
}

function probePathFor(config: GrillConfig, probeId: string, name: string): string {
  const dir = probeDirectory(config, probeId);
  const target = resolve(dir, name);
  assertPathInsideProbe(dir, target);
  return target;
}

function angleReportPath(config: GrillConfig, probeId: string, angleId: string): string {
  assertSafeSessionId(angleId);
  return probePathFor(config, probeId, join(FINDINGS_SUBDIR, `${angleId}.md`));
}

function findingsFilePath(config: GrillConfig, probeId: string): string {
  return probePathFor(config, probeId, FINDINGS_FILE);
}

function stripFencedCodeBlocks(body: string): { text: string; strippedCount: number } {
  let strippedCount = 0;
  const text = body.replace(FENCED_BLOCK_PATTERN, () => {
    strippedCount += 1;
    return "";
  });
  return { text, strippedCount };
}

export function enforceArtifactCaps(body: string, caps: ArtifactCaps): EnforceArtifactCapsResult {
  const { text: withoutFences, strippedCount } = stripFencedCodeBlocks(body);
  const lines = withoutFences.split("\n");
  const maxLines = caps.maxLines;

  if (lines.length <= maxLines) {
    return {
      body: withoutFences,
      strippedFencedBlocks: strippedCount,
      truncatedLines: 0,
    };
  }

  const contentLineBudget = maxLines - 1;
  const droppedLines = lines.length - contentLineBudget;
  const kept = lines.slice(0, contentLineBudget);
  kept.push(`[truncated: ${droppedLines} lines dropped]`);
  return {
    body: kept.join("\n"),
    strippedFencedBlocks: strippedCount,
    truncatedLines: droppedLines,
  };
}

export function formatBurnerVerdictsBlock(outcomes: BurnerOutcome[]): string {
  if (outcomes.length === 0) {
    return "(none)";
  }
  return outcomes
    .map((outcome) => {
      const verdict = outcome.reviewedVerdict ?? outcome.proposedVerdict;
      return `${outcome.angleId}: ${verdict}`;
    })
    .join("\n");
}

export function formatBlockedAnglesBlock(ids: string[]): string {
  if (ids.length === 0) {
    return "(none)";
  }
  return ids.join(", ");
}

function writeArtifact(
  config: GrillConfig,
  targetPath: string,
  body: string,
  caps: ArtifactCaps,
): ArtifactWriteResult {
  const enforced = enforceArtifactCaps(body, caps);
  const redacted = redactSecrets(enforced.body, config.apiKey);
  mkdirSync(resolve(targetPath, ".."), { recursive: true });
  writeFileSync(targetPath, `${redacted}\n`);
  return {
    path: targetPath,
    body: redacted,
    strippedFencedBlocks: enforced.strippedFencedBlocks,
    truncatedLines: enforced.truncatedLines,
  };
}

export function writeAngleReport(
  config: GrillConfig,
  probe: ProbeSessionState,
  angleId: string,
  body: string,
): ArtifactWriteResult {
  const path = angleReportPath(config, probe.probeId, angleId);
  return writeArtifact(config, path, body, ARTIFACT_CAPS.angleReport);
}

export function redactAngleReportOnDisk(
  config: GrillConfig,
  probe: ProbeSessionState,
  angleId: string,
): boolean {
  const path = angleReportPath(config, probe.probeId, angleId);
  if (!existsSync(path)) {
    return false;
  }
  const raw = readFileSync(path, "utf8");
  writeFileSync(path, redactSecrets(raw, config.apiKey));
  return true;
}

export function writeFindings(
  config: GrillConfig,
  probe: ProbeSessionState,
  body: string,
): ArtifactWriteResult {
  const path = findingsFilePath(config, probe.probeId);
  return writeArtifact(config, path, body, ARTIFACT_CAPS.findings);
}
