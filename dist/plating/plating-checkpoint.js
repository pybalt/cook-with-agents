import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { labelForPlatingSpec } from "./plating-labels.js";
export function courseIdsFromPlatingSpecs(specs) {
    return specs.map(labelForPlatingSpec);
}
export function readParentHeadSha(parentPath) {
    const result = spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: parentPath,
        encoding: "utf8",
    });
    if (result.status !== 0) {
        return "";
    }
    return result.stdout.trim();
}
export function computePlatingFingerprint(input) {
    const rankKey = [
        input.currentRankId ?? "",
        ...(input.currentRankStepIds ?? []),
    ].join("\0");
    const payload = [
        input.courseIds.join("\0"),
        input.parentHeadSha,
        String(input.sliceIndex),
        rankKey,
    ].join("\n");
    return createHash("sha256").update(payload).digest("hex");
}
export function isValidPlatingCheckpoint(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const checkpoint = value;
    if (typeof checkpoint.fingerprint !== "string" || !checkpoint.fingerprint) {
        return false;
    }
    if (!Array.isArray(checkpoint.completed)) {
        return false;
    }
    if (typeof checkpoint.nextIndex !== "number" || checkpoint.nextIndex < 0) {
        return false;
    }
    for (const entry of checkpoint.completed) {
        if (!entry || typeof entry !== "object") {
            return false;
        }
        if (typeof entry.index !== "number" || entry.index < 0) {
            return false;
        }
        if (typeof entry.courseId !== "string") {
            return false;
        }
        if (typeof entry.exitCode !== "number") {
            return false;
        }
        if (typeof entry.output !== "string") {
            return false;
        }
    }
    return true;
}
export function createPlatingCheckpoint(fingerprint) {
    return {
        fingerprint,
        completed: [],
        nextIndex: 0,
    };
}
export function validatePlatingCheckpointForResume(checkpoint, fingerprint) {
    if (!checkpoint) {
        return 0;
    }
    if (checkpoint.fingerprint !== fingerprint) {
        return 0;
    }
    return checkpoint.nextIndex;
}
export function recordPlatingCourseCompleted(checkpoint, index, courseId, exitCode, output) {
    const completed = checkpoint.completed.filter((entry) => entry.index !== index);
    completed.push({ index, courseId, exitCode, output });
    completed.sort((left, right) => left.index - right.index);
    return {
        fingerprint: checkpoint.fingerprint,
        completed,
        nextIndex: index + 1,
    };
}
export function clearPlatingCheckpoint(session) {
    if (session.platingCheckpoint !== undefined) {
        delete session.platingCheckpoint;
    }
}
export function invalidatePlatingCheckpoint(session) {
    clearPlatingCheckpoint(session);
}
//# sourceMappingURL=plating-checkpoint.js.map