import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { redactSecrets } from "../kitchen/secrets.js";
import { assertSafeSessionId, harnessRoot } from "../kitchen/state.js";
const PROBES_DIR = "probes";
const FINDINGS_SUBDIR = "findings";
const FINDINGS_FILE = "FINDINGS.md";
const FENCED_BLOCK_PATTERN = /```[\s\S]*?```/g;
export const ARTIFACT_CAPS = {
    angleReport: { maxLines: 80 },
    findings: { maxLines: 120 },
};
function pathEscapesRoot(root, target, allowEqual) {
    const rel = relative(resolve(root), resolve(target));
    if (!allowEqual && rel === "")
        return true;
    return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function assertPathInsideRoot(root, target) {
    if (pathEscapesRoot(root, target, false)) {
        throw new Error(`Path escapes probes root: ${target}`);
    }
}
function assertPathInsideProbe(probeRoot, target) {
    if (pathEscapesRoot(probeRoot, target, true)) {
        throw new Error(`Path escapes probe directory: ${target}`);
    }
}
function probesRoot(config) {
    return join(harnessRoot(config), PROBES_DIR);
}
function probeDirectory(config, probeId) {
    assertSafeSessionId(probeId);
    const root = resolve(probesRoot(config));
    const dir = resolve(root, probeId);
    assertPathInsideRoot(root, dir);
    return dir;
}
function probePathFor(config, probeId, name) {
    const dir = probeDirectory(config, probeId);
    const target = resolve(dir, name);
    assertPathInsideProbe(dir, target);
    return target;
}
function angleReportPath(config, probeId, angleId) {
    assertSafeSessionId(angleId);
    return probePathFor(config, probeId, join(FINDINGS_SUBDIR, `${angleId}.md`));
}
function findingsFilePath(config, probeId) {
    return probePathFor(config, probeId, FINDINGS_FILE);
}
function stripFencedCodeBlocks(body) {
    let strippedCount = 0;
    const text = body.replace(FENCED_BLOCK_PATTERN, () => {
        strippedCount += 1;
        return "";
    });
    return { text, strippedCount };
}
export function enforceArtifactCaps(body, caps) {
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
export function formatBurnerVerdictsBlock(outcomes) {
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
export function formatBlockedAnglesBlock(ids) {
    if (ids.length === 0) {
        return "(none)";
    }
    return ids.join(", ");
}
function writeArtifact(config, targetPath, body, caps) {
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
export function writeAngleReport(config, probe, angleId, body) {
    const path = angleReportPath(config, probe.probeId, angleId);
    return writeArtifact(config, path, body, ARTIFACT_CAPS.angleReport);
}
export function writeFindings(config, probe, body) {
    const path = findingsFilePath(config, probe.probeId);
    return writeArtifact(config, path, body, ARTIFACT_CAPS.findings);
}
//# sourceMappingURL=findings-format.js.map