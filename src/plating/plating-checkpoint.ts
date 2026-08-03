import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import type { PlatingCheckpoint, PlatingCourseSpec, SessionState } from "../types/types.js";
import { labelForPlatingSpec } from "./plating-labels.js";

export interface PlatingFingerprintInput {
  courseIds: readonly string[];
  parentHeadSha: string;
  sliceIndex: number;
  currentRankId?: string;
  currentRankStepIds?: readonly string[];
  parentPath?: string;
  worktreeDirtyHash?: string;
}

export function courseIdsFromPlatingSpecs(specs: readonly PlatingCourseSpec[]): string[] {
  return specs.map(labelForPlatingSpec);
}

const READ_PARENT_HEAD_SHA_TIMEOUT_MS = 30_000;
const GIT_PORCELAIN_TIMEOUT_MS = 30_000;

export function readWorktreeDirtyHash(parentPath: string): string {
  const result = spawnSync("git", ["status", "--porcelain"], {
    cwd: parentPath,
    encoding: "utf8",
    timeout: GIT_PORCELAIN_TIMEOUT_MS,
  });
  if (result.error) {
    throw new Error(
      `git status --porcelain failed in "${parentPath}": ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim() || `exit code ${result.status}`;
    throw new Error(`git status --porcelain failed in "${parentPath}": ${detail}`);
  }
  return createHash("sha256").update(result.stdout).digest("hex");
}

export function readParentHeadSha(parentPath: string): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: parentPath,
    encoding: "utf8",
    timeout: READ_PARENT_HEAD_SHA_TIMEOUT_MS,
  });
  if (result.error) {
    throw new Error(
      `git rev-parse HEAD failed in "${parentPath}": ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim() || `exit code ${result.status}`;
    throw new Error(`git rev-parse HEAD failed in "${parentPath}": ${detail}`);
  }
  return result.stdout.trim();
}

export function computePlatingFingerprint(input: PlatingFingerprintInput): string {
  const dirtyHash =
    input.worktreeDirtyHash ??
    (input.parentPath ? readWorktreeDirtyHash(input.parentPath) : "");
  const rankKey = [
    input.currentRankId ?? "",
    ...(input.currentRankStepIds ?? []),
  ].join("\0");
  const payload = [
    input.courseIds.join("\0"),
    input.parentHeadSha,
    dirtyHash,
    String(input.sliceIndex),
    rankKey,
  ].join("\n");
  return createHash("sha256").update(payload).digest("hex");
}

export function isValidPlatingCheckpoint(value: unknown): value is PlatingCheckpoint {
  if (!value || typeof value !== "object") {
    return false;
  }
  const checkpoint = value as PlatingCheckpoint;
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

export function createPlatingCheckpoint(fingerprint: string): PlatingCheckpoint {
  return {
    fingerprint,
    completed: [],
    nextIndex: 0,
  };
}

export function validatePlatingCheckpointForResume(
  checkpoint: PlatingCheckpoint | undefined,
  fingerprint: string,
): number {
  if (!checkpoint) {
    return 0;
  }
  if (checkpoint.fingerprint !== fingerprint) {
    return 0;
  }
  const failedIndices = checkpoint.completed
    .filter((entry) => entry.exitCode !== 0)
    .map((entry) => entry.index);
  if (failedIndices.length > 0) {
    return Math.min(checkpoint.nextIndex, Math.min(...failedIndices));
  }
  return checkpoint.nextIndex;
}

export function recordPlatingCourseCompleted(
  checkpoint: PlatingCheckpoint,
  index: number,
  courseId: string,
  exitCode: number,
  output: string,
): PlatingCheckpoint {
  const completed = checkpoint.completed.filter((entry) => entry.index !== index);
  completed.push({ index, courseId, exitCode, output });
  completed.sort((left, right) => left.index - right.index);
  return {
    fingerprint: checkpoint.fingerprint,
    completed,
    nextIndex: index + 1,
  };
}

export function clearPlatingCheckpoint(session: SessionState): void {
  if (session.platingCheckpoint !== undefined) {
    delete session.platingCheckpoint;
  }
}

export function invalidatePlatingCheckpoint(session: SessionState): void {
  clearPlatingCheckpoint(session);
}
