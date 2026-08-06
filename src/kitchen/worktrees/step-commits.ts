import type { StepCommit } from "../events.js";
import { HARNESS_COMMIT_PREFIXES } from "./child-commit.js";
import { createProcessGitRunner, runGitBestEffort, type GitRunner } from "./git-runner.js";

const FIELD_SEP = "\x1f";
const MAX_COMMITS = 200;

const HARNESS_MESSAGE_PREFIXES = [
  ...HARNESS_COMMIT_PREFIXES,
  "cook: step ",
  "cook: review fix",
] as const;

export function isHarnessAuthoredCommit(subject: string): boolean {
  return HARNESS_MESSAGE_PREFIXES.some((prefix) => subject.startsWith(prefix));
}

export function parseCommitLog(stdout: string): StepCommit[] {
  const commits: StepCommit[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const [sha, author, ts, ...subjectParts] = line.split(FIELD_SEP);
    if (!sha || !ts) continue;
    const subject = subjectParts.join(FIELD_SEP);
    commits.push({
      sha,
      author: author ?? "",
      ts: Number(ts),
      subject,
      harness: isHarnessAuthoredCommit(subject),
    });
  }
  return commits;
}

export function listCommitsSinceBase(
  cwd: string,
  baseSha: string,
  git: GitRunner = createProcessGitRunner(),
): StepCommit[] {
  if (!baseSha.trim()) return [];
  const result = runGitBestEffort(git, cwd, [
    "log",
    `--format=%H%x1f%an%x1f%at%x1f%s`,
    `--max-count=${MAX_COMMITS}`,
    `${baseSha}..HEAD`,
  ]);
  if (result.exitCode !== 0) return [];
  return parseCommitLog(result.stdout);
}

export function listChildStepCommits(
  childPath: string,
  parentBranch: string,
  git: GitRunner = createProcessGitRunner(),
): StepCommit[] {
  const base = runGitBestEffort(git, childPath, ["merge-base", "HEAD", parentBranch]);
  if (base.exitCode !== 0) return [];
  const baseSha = base.stdout.trim();
  if (!baseSha) return [];
  return listCommitsSinceBase(childPath, baseSha, git);
}

export function childHasCommitsSinceParentBase(
  childPath: string,
  parentBranch: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  return listChildStepCommits(childPath, parentBranch, git).length > 0;
}
