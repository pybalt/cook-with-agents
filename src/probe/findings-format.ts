import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { redactSecrets } from "../kitchen/secrets.js";
import { assertSafeSessionId, harnessRoot } from "../kitchen/state.js";
import type { BurnerOutcome, ForagerSource, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";

const PROBES_DIR = "probes";
const FINDINGS_SUBDIR = "findings";
const FINDINGS_FILE = "FINDINGS.md";
const FENCED_BLOCK_PATTERN = /```[\s\S]*?```/g;

export type ArtifactCaps = {
  maxLines: number;
  maxBytes: number;
};

export const ARTIFACT_CAPS = {
  angleReport: { maxLines: 80, maxBytes: 16_384 },
  findings: { maxLines: 120, maxBytes: 32_768 },
} as const satisfies Record<string, ArtifactCaps>;

export type EnforceArtifactCapsResult = {
  body: string;
  strippedFencedBlocks: number;
  truncatedLines: number;
  truncatedBytes: number;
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

function truncateToBytes(text: string, maxBytes: number): { body: string; truncatedBytes: number } {
  const encoded = Buffer.from(text, "utf8");
  if (encoded.length <= maxBytes) {
    return { body: text, truncatedBytes: 0 };
  }
  let end = maxBytes;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  const dropped = encoded.length - end;
  return {
    body: encoded.subarray(0, end).toString("utf8"),
    truncatedBytes: dropped,
  };
}

export function enforceArtifactCaps(body: string, caps: ArtifactCaps): EnforceArtifactCapsResult {
  const { text: withoutFences, strippedCount } = stripFencedCodeBlocks(body);
  const byteLimited = truncateToBytes(withoutFences, caps.maxBytes);
  const lines = byteLimited.body.split("\n");
  const maxLines = caps.maxLines;

  if (lines.length <= maxLines) {
    return {
      body: byteLimited.body,
      strippedFencedBlocks: strippedCount,
      truncatedLines: 0,
      truncatedBytes: byteLimited.truncatedBytes,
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
    truncatedBytes: byteLimited.truncatedBytes,
  };
}

export function validateAngleReportBody(body: string, source: ForagerSource): string | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return "empty angle report";
  }
  if (!/^#\s+\S+/m.test(trimmed)) {
    return "missing heading";
  }
  if (source === "burner") {
    if (!/^\s*hypothesis:/im.test(trimmed)) {
      return "missing hypothesis";
    }
    if (!/^\s*proposed:\s*(CONFIRMED|REJECTED|INCONCLUSIVE)\b/im.test(trimmed)) {
      return "missing proposed verdict";
    }
    if (!/^\s*iterations:\s*\d+\s*$/im.test(trimmed)) {
      return "missing iterations";
    }
    return null;
  }
  if (!/^\s*verdict:/im.test(trimmed)) {
    return "missing verdict";
  }
  if (!/^\s*confidence:\s*(high|med|low)\b/im.test(trimmed)) {
    return "missing confidence";
  }
  return null;
}

export function validateFindingsBody(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return "empty findings";
  }
  if (!/^#\s+FINDINGS:/im.test(trimmed)) {
    return "missing FINDINGS heading";
  }
  if (!/^\s*confidence:\s*(high|med|low)\b/im.test(trimmed)) {
    return "missing confidence";
  }
  if (!/^##\s+verdict/im.test(trimmed)) {
    return "missing verdict section";
  }
  if (!/^##\s+evidence/im.test(trimmed)) {
    return "missing evidence section";
  }
  return null;
}

export function readBoundedArtifact(path: string, maxBytes: number): string {
  if (!existsSync(path)) {
    return "";
  }
  const raw = readFileSync(path);
  if (raw.length <= maxBytes) {
    return raw.toString("utf8");
  }
  return raw.subarray(0, maxBytes).toString("utf8");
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
    truncatedBytes: enforced.truncatedBytes,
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

export function quarantineAngleReportOnDisk(
  config: GrillConfig,
  probe: ProbeSessionState,
  angleId: string,
): boolean {
  const path = angleReportPath(config, probe.probeId, angleId);
  if (!existsSync(path)) {
    return false;
  }
  rmSync(path, { force: true });
  return true;
}

export function redactAngleReportOnDisk(
  config: GrillConfig,
  probe: ProbeSessionState,
  angleId: string,
): boolean {
  return quarantineAngleReportOnDisk(config, probe, angleId);
}

export function writeFindings(
  config: GrillConfig,
  probe: ProbeSessionState,
  body: string,
): ArtifactWriteResult {
  const path = findingsFilePath(config, probe.probeId);
  return writeArtifact(config, path, body, ARTIFACT_CAPS.findings);
}
