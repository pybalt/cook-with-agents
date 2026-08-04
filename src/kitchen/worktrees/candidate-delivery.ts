import {
  commitChildCandidateRecovery,
  candidateRecoveryCommitMessage,
  HARNESS_COMMIT_PREFIXES,
} from "./child-commit.js";
import {
  createProcessGitRunner,
  runGitBestEffort,
  runGitOrThrow,
  type GitRunner,
} from "./git-runner.js";

export { HARNESS_COMMIT_PREFIXES };

export function isHarnessCommitMessage(message: string): boolean {
  const trimmed = message.trim();
  return HARNESS_COMMIT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export type CandidateClassifyResult =
  | {
      kind: "reconciled";
      baselineSha: string;
      candidateSha: string;
      changedPaths: string[];
    }
  | { kind: "reject"; reason: string };

function revParse(git: GitRunner, cwd: string, ref: string): string {
  return runGitOrThrow(git, cwd, ["rev-parse", ref]).stdout.trim();
}

function isWorktreeDirty(git: GitRunner, worktreePath: string): boolean {
  const status = runGitBestEffort(git, worktreePath, ["status", "--porcelain"]);
  if (status.exitCode !== 0) {
    return true;
  }
  return status.stdout.trim() !== "";
}

function listCommitMessagesAhead(
  git: GitRunner,
  childPath: string,
  parentBranch: string,
): string[] {
  const range = parentBranch + "..HEAD";
  const result = runGitBestEffort(git, childPath, ["log", "--format=%s", range]);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout.split("\n").filter((line) => line.length > 0);
}

function listChangedPathsAgainstParent(
  git: GitRunner,
  childPath: string,
  parentBranch: string,
): string[] {
  const paths = new Set<string>();
  const committed = runGitBestEffort(git, childPath, [
    "diff",
    "--name-only",
    `${parentBranch}...HEAD`,
  ]);
  if (committed.exitCode === 0) {
    for (const line of committed.stdout.split("\n")) {
      if (line.length > 0) {
        paths.add(line);
      }
    }
  }
  if (isWorktreeDirty(git, childPath)) {
    const unstaged = runGitBestEffort(git, childPath, ["diff", "--name-only", parentBranch]);
    if (unstaged.exitCode === 0) {
      for (const line of unstaged.stdout.split("\n")) {
        if (line.length > 0) {
          paths.add(line);
        }
      }
    }
  }
  return [...paths];
}

export function classifyChildCandidateAgainstParent(
  git: GitRunner,
  parentPath: string,
  parentBranch: string,
  childPath: string,
): CandidateClassifyResult {
  const baselineSha = revParse(git, parentPath, parentBranch);
  const candidateSha = revParse(git, childPath, "HEAD");
  const changedPaths = listChangedPathsAgainstParent(git, childPath, parentBranch);
  if (changedPaths.length === 0) {
    return { kind: "reject", reason: "empty diff against parent" };
  }
  const commitsAhead = listCommitMessagesAhead(git, childPath, parentBranch);
  if (
    commitsAhead.length > 0 &&
    commitsAhead.every((message) => isHarnessCommitMessage(message))
  ) {
    return { kind: "reject", reason: "harness-only commit history" };
  }
  return {
    kind: "reconciled",
    baselineSha,
    candidateSha,
    changedPaths,
  };
}

export function deliverChildCandidate(
  git: GitRunner,
  parentPath: string,
  parentBranch: string,
  childPath: string,
  stepId: string,
  alreadyReconciled: boolean,
): CandidateClassifyResult {
  if (isWorktreeDirty(git, childPath)) {
    commitChildCandidateRecovery(childPath, stepId, git);
  }
  return classifyChildCandidateAgainstParent(git, parentPath, parentBranch, childPath);
}

export function formatCandidateRecoveryNote(
  stepId: string,
  result: CandidateClassifyResult & { kind: "reconciled" },
): string {
  return [
    "Candidate reconcile for step " + stepId,
    "baseline=" + result.baselineSha,
    "candidate=" + result.candidateSha,
    "paths=" + result.changedPaths.join(","),
  ].join("; ");
}

export function deliverChildCandidateWithDefaultGit(
  parentPath: string,
  parentBranch: string,
  childPath: string,
  stepId: string,
  alreadyReconciled: boolean,
): CandidateClassifyResult {
  return deliverChildCandidate(
    createProcessGitRunner(),
    parentPath,
    parentBranch,
    childPath,
    stepId,
    alreadyReconciled,
  );
}

export { candidateRecoveryCommitMessage };
