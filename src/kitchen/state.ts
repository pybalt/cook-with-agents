import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { parsePlanDag } from "../dag/index.js";
import type { GrillConfig, ImmutableRunGates, RecoveryState, SessionState, Verdict } from "../types/types.js";
import { isValidPlatingCheckpoint } from "../plating/plating-checkpoint.js";
import { redactSecrets, serializeSessionState } from "./secrets.js";
import { writeFileAtomic } from "./service-summary.js";
import {
  createProcessGitRunner,
  dishTreesRoot,
  normalizeForCompare,
  runGitBestEffort,
} from "./worktrees/index.js";

const CURRENT_POINTER = "CURRENT";
const DISHES_DIR = "dishes";

const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9TZ-]+$/;

function pathEscapesRoot(root: string, target: string, allowEqual: boolean): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!allowEqual && rel === "") return true;
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function assertPathInsideRoot(root: string, target: string): void {
  if (pathEscapesRoot(root, target, false)) {
    throw new Error(`Path escapes dishes root: ${target}`);
  }
}

function assertPathInsideSession(sessionDirPath: string, target: string): void {
  if (pathEscapesRoot(sessionDirPath, target, true)) {
    throw new Error(`Path escapes session directory: ${target}`);
  }
}

export function assertKitchenDirContained(cwd: string, kitchenDir: string): void {
  const resolvedCwd = resolve(cwd);
  const resolvedRoot = resolve(cwd, kitchenDir);
  const rel = relative(resolvedCwd, resolvedRoot);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`kitchenDir "${kitchenDir}" must stay inside cwd "${cwd}"`);
  }
}

export function isSafeSessionId(sessionId: string): boolean {
  return (
    !!sessionId &&
    sessionId !== "." &&
    sessionId !== ".." &&
    !sessionId.includes("/") &&
    !sessionId.includes("\\") &&
    !sessionId.includes("..") &&
    SAFE_SESSION_ID_PATTERN.test(sessionId)
  );
}

export function assertSafeSessionId(sessionId: string): void {
  if (!isSafeSessionId(sessionId)) {
    throw new Error(`Invalid session id: "${sessionId}"`);
  }
}

export function harnessRoot(config: GrillConfig): string {
  assertKitchenDirContained(config.cwd, config.kitchenDir);
  return join(config.cwd, config.kitchenDir);
}

export function dishesRoot(config: GrillConfig): string {
  return join(harnessRoot(config), DISHES_DIR);
}

export function sessionDir(config: GrillConfig, sessionId: string): string {
  assertSafeSessionId(sessionId);
  const root = resolve(dishesRoot(config));
  const dir = resolve(root, sessionId);
  assertPathInsideRoot(root, dir);
  return dir;
}

export function ensureHarnessDir(config: GrillConfig): string {
  const root = harnessRoot(config);
  mkdirSync(root, { recursive: true });
  mkdirSync(dishesRoot(config), { recursive: true });
  return root;
}

function currentPointerPath(config: GrillConfig): string {
  return join(harnessRoot(config), CURRENT_POINTER);
}

function readCurrentSessionIdRaw(config: GrillConfig): string | null {
  const pointer = currentPointerPath(config);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, "utf8").trim();
  return id || null;
}

function clearCurrentSessionId(config: GrillConfig): void {
  const pointer = currentPointerPath(config);
  if (existsSync(pointer)) rmSync(pointer);
}

export function readCurrentSessionId(config: GrillConfig): string | null {
  const pointer = currentPointerPath(config);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, "utf8").trim();
  if (!id) return null;
  assertSafeSessionId(id);
  return id;
}

export function writeCurrentSessionId(config: GrillConfig, sessionId: string): void {
  assertSafeSessionId(sessionId);
  ensureHarnessDir(config);
  writeFileAtomic(currentPointerPath(config), `${sessionId}\n`);
}

export function pathFor(config: GrillConfig, sessionId: string, name: string): string {
  const dir = sessionDir(config, sessionId);
  const target = resolve(dir, name);
  assertPathInsideSession(dir, target);
  return target;
}

export function harnessRelativePath(
  config: GrillConfig,
  sessionId: string,
  name: string,
): string {
  return `${config.kitchenDir}/${DISHES_DIR}/${sessionId}/${name}`;
}

export function harnessArtifactPath(
  config: GrillConfig,
  sessionId: string,
  name: string,
): string {
  return pathFor(config, sessionId, name);
}

export function planAllStepsDone(planMarkdown: string): boolean {
  try {
    const steps = parsePlanDag(planMarkdown);
    return steps.length > 0 && steps.every((step) => step.done);
  } catch {
    return false;
  }
}

export function sessionHasAcceptedRankWork(session: SessionState): boolean {
  if (session.lastVerdict === "PASS" && session.lastTestExitCode === 0) {
    return true;
  }
  if ((session.mergedRankStepIds?.length ?? 0) > 0) {
    return true;
  }
  if ((session.cookedRankStepIds?.length ?? 0) > 0) {
    return true;
  }
  if ((session.sliceIndex ?? 0) > 0) {
    return true;
  }
  return false;
}

export function clearExecutorAgentIds(session: SessionState): void {
  forgetParentExecutorAgentId(session);
  if (session.executorAgentIds !== undefined) {
    delete session.executorAgentIds;
  }
}

function newSessionId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const suffix = randomBytes(2).toString("hex");
  return `${stamp}-${suffix}`;
}

export interface SessionEntry {
  id: string;
  path: string;
  mtimeMs: number;
}

export interface SessionSummary {
  id: string;
  mtimeMs: number;
  phase?: SessionState["phase"];
  lastVerdict?: SessionState["lastVerdict"];
  parentWorktreePath?: string;
  serviceSummaryPath?: string;
  currentRankId?: string;
  isCurrent: boolean;
}

export function listSessionSummaries(config: GrillConfig): SessionSummary[] {
  const currentId = readCurrentSessionId(config);
  return listSessions(config).map((entry) => {
    const sessionPath = join(entry.path, "session.json");
    let phase: SessionState["phase"] | undefined;
    let lastVerdict: SessionState["lastVerdict"] | undefined;
    let parentWorktreePath: string | undefined;
    let serviceSummaryPath: string | undefined;
    let currentRankId: string | undefined;
    if (existsSync(sessionPath)) {
      try {
        const state = JSON.parse(readFileSync(sessionPath, "utf8")) as SessionState;
        phase = state.phase;
        lastVerdict = state.lastVerdict;
        parentWorktreePath = state.parentWorktreePath;
        serviceSummaryPath = state.serviceSummaryPath;
        currentRankId = state.currentRankId;
      } catch {
      }
    }
    return {
      id: entry.id,
      mtimeMs: entry.mtimeMs,
      phase,
      lastVerdict,
      parentWorktreePath,
      serviceSummaryPath,
      currentRankId,
      isCurrent: entry.id === currentId,
    };
  });
}

export function setCurrentSessionId(config: GrillConfig, sessionId: string): void {
  assertSafeSessionId(sessionId);
  const dir = sessionDir(config, sessionId);
  if (!existsSync(dir)) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  const sessionPath = pathFor(config, sessionId, "session.json");
  if (!existsSync(sessionPath)) {
    throw new Error(`Session missing session.json: ${sessionId}`);
  }
  writeCurrentSessionId(config, sessionId);
}

export function listSessions(config: GrillConfig): SessionEntry[] {
  const root = dishesRoot(config);
  if (!existsSync(root)) return [];

  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isSafeSessionId(d.name))
    .map((d) => {
      const path = join(root, d.name);
      return {
        id: d.name,
        path,
        mtimeMs: statSync(path).mtimeMs,
      };
    })
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
}

export interface SourceCheckoutBirthIdentity {
  branch: string;
  gitCommonDir: string;
  baseCommit: string;
}

type SessionWithBirth = SessionState & {
  sourceCheckoutBirth?: SourceCheckoutBirthIdentity;
};

function normalizeIdentityPath(path: string): string {
  return resolve(path).replace(/\\/g, "/").toLowerCase();
}

export function recordSourceCheckoutBirth(
  session: SessionState,
  sourceCheckout: string,
  git: ReturnType<typeof createProcessGitRunner> = createProcessGitRunner(),
): void {
  const cwd = resolve(sourceCheckout);
  const branchResult = runGitBestEffort(git, cwd, ["symbolic-ref", "--short", "HEAD"]);
  const branch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : "HEAD";
  const commonDirStdout = runGitBestEffort(git, cwd, ["rev-parse", "--git-common-dir"]).stdout.trim();
  const gitCommonDir = resolve(cwd, commonDirStdout);
  const baseCommit = runGitBestEffort(git, cwd, ["rev-parse", "HEAD"]).stdout.trim();
  (session as SessionWithBirth).sourceCheckoutBirth = {
    branch,
    gitCommonDir,
    baseCommit,
  };
}

export function verifySourceCheckoutBirth(
  session: SessionState,
  sourceCheckout: string,
  git: ReturnType<typeof createProcessGitRunner> = createProcessGitRunner(),
): string | null {
  const birth = (session as SessionWithBirth).sourceCheckoutBirth;
  if (!birth) {
    return null;
  }
  const cwd = resolve(sourceCheckout);
  const commonDirResult = runGitBestEffort(git, cwd, ["rev-parse", "--git-common-dir"]);
  if (commonDirResult.exitCode !== 0) {
    return commonDirResult.stderr.trim() || "git rev-parse --git-common-dir failed";
  }
  const currentCommonDir = resolve(cwd, commonDirResult.stdout.trim());
  if (normalizeIdentityPath(birth.gitCommonDir) !== normalizeIdentityPath(currentCommonDir)) {
    return "Source checkout git common directory changed since dish opened — integrate refused";
  }
  const branchResult = runGitBestEffort(git, cwd, ["symbolic-ref", "--short", "HEAD"]);
  const currentBranch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : "HEAD";
  if (birth.branch !== currentBranch) {
    return `Source checkout branch changed from "${birth.branch}" to "${currentBranch}" since dish opened — integrate refused`;
  }
  return null;
}

function sessionHasLiveWorktrees(config: GrillConfig, session: SessionState): boolean {
  const paths = [
    session.parentWorktreePath,
    ...Object.values(session.childWorktreePaths ?? {}),
  ].filter((path): path is string => !!path);
  if (paths.length === 0) {
    return false;
  }

  const git = createProcessGitRunner();
  const listed = runGitBestEffort(git, config.cwd, ["worktree", "list", "--porcelain"]);
  if (listed.exitCode !== 0) {
    return paths.some((path) => existsSync(resolve(path)));
  }

  for (const path of paths) {
    const resolved = resolve(path);
    if (!existsSync(resolved)) {
      continue;
    }
    const resolvedCompare = normalizeForCompare(resolved);
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line.startsWith("worktree ")) {
        continue;
      }
      const listedPath = resolve(line.slice("worktree ".length).trim());
      if (normalizeForCompare(listedPath) === resolvedCompare) {
        return true;
      }
    }
  }
  return false;
}

function sessionHasDirtyWorktree(session: SessionState): boolean {
  const parentPath = session.parentWorktreePath;
  if (!parentPath || !existsSync(parentPath)) {
    return false;
  }
  const git = createProcessGitRunner();
  const status = runGitBestEffort(git, parentPath, ["status", "--porcelain"]);
  if (status.exitCode !== 0) {
    return true;
  }
  return status.stdout.trim() !== "";
}

function sessionIsTerminal(session: SessionState | null): boolean {
  return session?.phase === "done" || session?.phase === "failed";
}

function sessionIsPrunable(config: GrillConfig, entry: SessionEntry): boolean {
  const session = loadSessionById(config, entry.id);
  if (!session) {
    return true;
  }
  if (!sessionIsTerminal(session)) {
    return false;
  }
  if (sessionHasLiveWorktrees(config, session)) {
    return false;
  }
  if (sessionHasDirtyWorktree(session)) {
    return false;
  }
  return true;
}

function removeSessionGitArtifacts(config: GrillConfig, sessionId: string, sessionPath: string): void {
  const git = createProcessGitRunner();
  const treesRoot = resolve(dishTreesRoot(sessionPath));
  try {
    const listed = runGitBestEffort(git, config.cwd, ["worktree", "list", "--porcelain"]);
    if (listed.exitCode === 0) {
      const paths = listed.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => resolve(line.slice("worktree ".length).trim()))
        .filter((path) => path === treesRoot || path.startsWith(`${treesRoot}${sep}`));
      for (const path of paths) {
        try {
          runGitBestEffort(git, config.cwd, ["worktree", "remove", "--force", path]);
        } catch {
        }
      }
    }
  } catch {
  }
  try {
    const listed = runGitBestEffort(git, config.cwd, ["branch", "--list", `dish/${sessionId}/*`]);
    if (listed.exitCode === 0) {
      const names = listed.stdout
        .split(/\r?\n/)
        .map((line) => line.replace(/^\*?\s*/, "").trim())
        .filter(Boolean);
      for (const name of names) {
        try {
          runGitBestEffort(git, config.cwd, ["branch", "-D", name]);
        } catch {
        }
      }
    }
  } catch {
  }
}

export function pruneSessions(
  config: GrillConfig,
  protectId?: string | null,
): string[] {
  if (protectId) assertSafeSessionId(protectId);
  ensureHarnessDir(config);
  const now = Date.now();
  const ttlMs = config.sessionTtlDays * 24 * 60 * 60 * 1000;
  const deleted: string[] = [];

  const root = resolve(dishesRoot(config));

  const protectedIds = new Set<string>();
  if (protectId) protectedIds.add(protectId);
  const currentId = readCurrentSessionId(config);
  if (currentId) protectedIds.add(currentId);

  const isProtected = (id: string) => protectedIds.has(id);

  for (const entry of listSessions(config)) {
    if (isProtected(entry.id)) continue;
    if (now - entry.mtimeMs <= ttlMs) continue;
    if (!sessionIsPrunable(config, entry)) continue;
    assertPathInsideRoot(root, entry.path);
    removeSessionGitArtifacts(config, entry.id, entry.path);
    rmSync(entry.path, { recursive: true, force: true });
    deleted.push(entry.id);
  }

  let remaining = listSessions(config);
  while (remaining.length > config.maxSessions) {
    const victim = remaining.find((s) => !isProtected(s.id) && sessionIsPrunable(config, s));
    if (!victim) break;
    assertPathInsideRoot(root, victim.path);
    removeSessionGitArtifacts(config, victim.id, victim.path);
    rmSync(victim.path, { recursive: true, force: true });
    deleted.push(victim.id);
    remaining = listSessions(config);
  }

  const currentIdRaw = readCurrentSessionIdRaw(config);
  if (currentIdRaw && deleted.includes(currentIdRaw)) {
    clearCurrentSessionId(config);
  }

  return deleted;
}

export function loadSessionById(config: GrillConfig, sessionId: string): SessionState | null {
  assertSafeSessionId(sessionId);
  const sessionPath = pathFor(config, sessionId, "session.json");
  if (!existsSync(sessionPath)) return null;
  let state: SessionState & {
    executorAgentId?: string;
  };
  try {
    state = JSON.parse(readFileSync(sessionPath, "utf8")) as SessionState & {
      executorAgentId?: string;
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log(config, null, `session.json for dish ${sessionId} is corrupt (${detail}) — cannot load`);
    return null;
  }
  if (state.executorAgentId !== undefined) {
    delete state.executorAgentId;
  }
  if (state.platingCheckpoint !== undefined && !isValidPlatingCheckpoint(state.platingCheckpoint)) {
    delete state.platingCheckpoint;
  }
  if (
    state.currentStepScopeHash !== undefined &&
    (typeof state.currentStepScopeHash !== "string" || !state.currentStepScopeHash)
  ) {
    delete state.currentStepScopeHash;
  }
  if (!state.sessionId) {
    state.sessionId = sessionId;
  } else {
    assertSafeSessionId(state.sessionId);
  }
  return state;
}

export function resolveDishId(config: GrillConfig, dishId?: string): string | null {
  if (dishId) {
    assertSafeSessionId(dishId);
    return dishId;
  }
  return readCurrentSessionId(config);
}

export function loadSession(config: GrillConfig): SessionState | null {
  const sessionId = readCurrentSessionId(config);
  if (!sessionId) return null;
  return loadSessionById(config, sessionId);
}

export function saveSession(config: GrillConfig, session: SessionState): void {
  assertSafeSessionId(session.sessionId);
  ensureHarnessDir(config);
  mkdirSync(sessionDir(config, session.sessionId), { recursive: true });
  session.updatedAt = new Date().toISOString();
  writeFileAtomic(
    pathFor(config, session.sessionId, "session.json"),
    serializeSessionState(session),
  );
  writeCurrentSessionId(config, session.sessionId);
}

export function initSession(
  config: GrillConfig,
  spec: string,
  runGates?: ImmutableRunGates,
): SessionState {
  ensureHarnessDir(config);
  const sessionId = newSessionId();

  const dir = sessionDir(config, sessionId);
  mkdirSync(dir, { recursive: true });

  const session: SessionState = {
    sessionId,
    spec,
    phase: "plan",
    iteration: 0,
    sliceIndex: 0,
    fixAttempts: 0,
    sourceCheckoutPath: resolve(config.cwd),
    runGates,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  recordSourceCheckoutBirth(session, config.cwd);

  writeFileSync(pathFor(config, sessionId, "SPEC.md"), `# Spec\n\n${spec}\n`);
  writeFileSync(
    pathFor(config, sessionId, "PLAN.md"),
    `# Plan\n\n- [ ] Initial planning pending\n`,
  );
  writeFileSync(pathFor(config, sessionId, "REVIEW.md"), `# Review\n\n`);
  saveSession(config, session);
  return session;
}

export function readReviewBody(config: GrillConfig, session: SessionState): string {
  const reviewPath = pathFor(config, session.sessionId, "REVIEW.md");
  if (!existsSync(reviewPath)) return "";
  const content = readFileSync(reviewPath, "utf8");
  const headerEnd = content.indexOf("\n\n");
  return headerEnd >= 0 ? content.slice(headerEnd + 2).trimEnd() : content.trim();
}

export function writeReview(config: GrillConfig, session: SessionState, body: string): void {
  writeFileSync(
    pathFor(config, session.sessionId, "REVIEW.md"),
    `# Review\n\n${redactSecrets(body, config.apiKey)}\n`,
  );
}

export function parseVerdict(text: string): Verdict | null {
  const matches = [...text.matchAll(/^\s*VERDICT:\s*(PASS|FAIL|DONE)\b/gim)];
  if (matches.length === 0) return null;
  return matches[matches.length - 1][1].toUpperCase() as Verdict;
}

/** Mark the checklist row for `sliceIndex` as [x]. On finalize, clear Current Step to recipe-complete. */
export function markPlanSliceComplete(
  planMarkdown: string,
  sliceIndex: number,
  options?: { finalize?: boolean },
): string {
  const sliceRe = new RegExp(
    `^(\\s*-\\s*)\\[ \\](\\s*Step\\s+${sliceIndex}\\b.*)$`,
    "im",
  );
  let next = planMarkdown.replace(sliceRe, "$1[x]$2");

  if (options?.finalize) {
    next = next.replace(
      /## Current Step\s*\n[\s\S]*$/m,
      "## Current Step\n\n(none — recipe complete)\n",
    );
  }

  return next;
}

export function markPlanSlicesComplete(
  planMarkdown: string,
  sliceIndices: readonly number[],
  options?: { finalize?: boolean },
): string {
  let next = planMarkdown;
  const unique = [...new Set(sliceIndices)].sort((a, b) => a - b);
  for (const sliceIndex of unique) {
    next = markPlanSliceComplete(next, sliceIndex);
  }
  if (options?.finalize) {
    next = next.replace(
      /## Current Step\s*\n[\s\S]*$/m,
      "## Current Step\n\n(none — recipe complete)\n",
    );
  }
  return next;
}

export function completeCurrentPlanSlice(
  config: GrillConfig,
  session: SessionState,
  options?: { finalize?: boolean },
): void {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (!existsSync(planPath)) return;
  const before = readFileSync(planPath, "utf8");
  const after = markPlanSliceComplete(before, session.sliceIndex, options);
  if (after !== before) {
    writeFileSync(planPath, after);
  }
}

export function completePlanWaveSteps(
  config: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  options?: { finalize?: boolean },
): number {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (!existsSync(planPath) || stepIds.length === 0) {
    return session.sliceIndex + 1;
  }
  const before = readFileSync(planPath, "utf8");
  const steps = parsePlanDag(before);
  const indices = stepIds
    .map((stepId) => steps.find((step) => step.id === stepId)?.index)
    .filter((index): index is number => index !== undefined);
  if (indices.length === 0) {
    return session.sliceIndex + 1;
  }
  const after = markPlanSlicesComplete(before, indices, options);
  if (after !== before) {
    writeFileSync(planPath, after);
  }
  return Math.max(...indices) + 1;
}

export function completeAllPlanSteps(
  config: GrillConfig,
  session: SessionState,
  options?: { finalize?: boolean },
): void {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (!existsSync(planPath)) return;
  const before = readFileSync(planPath, "utf8");
  const steps = parsePlanDag(before);
  const indices = steps.map((step) => step.index);
  if (indices.length === 0) return;
  const after = markPlanSlicesComplete(before, indices, options);
  if (after !== before) {
    writeFileSync(planPath, after);
  }
}

export function readPlanMarkdown(config: GrillConfig, session: SessionState): string {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (!existsSync(planPath)) {
    return "";
  }
  return readFileSync(planPath, "utf8");
}

export function setParentWorktreePath(session: SessionState, path: string): void {
  session.parentWorktreePath = path;
}

export function recordChildWorktreePath(
  session: SessionState,
  stepId: string,
  path: string,
): void {
  const existing = session.childWorktreePaths ?? {};
  session.childWorktreePaths = { ...existing, [stepId]: path };
}

export function clearChildWorktreePath(session: SessionState, stepId: string): void {
  if (!session.childWorktreePaths?.[stepId]) {
    return;
  }
  const next = { ...session.childWorktreePaths };
  delete next[stepId];
  session.childWorktreePaths = Object.keys(next).length > 0 ? next : undefined;
}

export function recordCookedRankStep(session: SessionState, stepId: string): void {
  const existing = session.cookedRankStepIds ?? [];
  if (existing.includes(stepId)) {
    return;
  }
  session.cookedRankStepIds = [...existing, stepId];
}

export function clearCookedRankStep(session: SessionState, stepId: string): void {
  if (!session.cookedRankStepIds?.includes(stepId)) {
    return;
  }
  const next = session.cookedRankStepIds.filter((id) => id !== stepId);
  session.cookedRankStepIds = next.length > 0 ? next : undefined;
}

export function clearCookedRankSteps(
  session: SessionState,
  stepIds?: readonly string[],
): void {
  if (!stepIds || stepIds.length === 0) {
    session.cookedRankStepIds = undefined;
    return;
  }
  const drop = new Set(stepIds);
  const next = (session.cookedRankStepIds ?? []).filter((id) => !drop.has(id));
  session.cookedRankStepIds = next.length > 0 ? next : undefined;
}

export function recordReconciledRankStep(session: SessionState, stepId: string): void {
  const existing = session.reconciledRankStepIds ?? [];
  if (existing.includes(stepId)) {
    return;
  }
  session.reconciledRankStepIds = [...existing, stepId];
}

export function clearReconciledRankStep(session: SessionState, stepId: string): void {
  if (!session.reconciledRankStepIds?.includes(stepId)) {
    return;
  }
  const next = session.reconciledRankStepIds.filter((id) => id !== stepId);
  session.reconciledRankStepIds = next.length > 0 ? next : undefined;
}

export function clearReconciledRankSteps(
  session: SessionState,
  stepIds?: readonly string[],
): void {
  if (!stepIds || stepIds.length === 0) {
    session.reconciledRankStepIds = undefined;
    return;
  }
  const drop = new Set(stepIds);
  const next = (session.reconciledRankStepIds ?? []).filter((id) => !drop.has(id));
  session.reconciledRankStepIds = next.length > 0 ? next : undefined;
}

export function promoteReconciledToCooked(session: SessionState, stepId: string): void {
  if (!session.reconciledRankStepIds?.includes(stepId)) {
    return;
  }
  clearReconciledRankStep(session, stepId);
  recordCookedRankStep(session, stepId);
}

export function recordMergedRankStep(session: SessionState, stepId: string): void {
  const existing = session.mergedRankStepIds ?? [];
  if (existing.includes(stepId)) {
    return;
  }
  session.mergedRankStepIds = [...existing, stepId];
}

export function clearMergedRankStep(session: SessionState, stepId: string): void {
  if (!session.mergedRankStepIds?.includes(stepId)) {
    return;
  }
  const next = session.mergedRankStepIds.filter((id) => id !== stepId);
  session.mergedRankStepIds = next.length > 0 ? next : undefined;
}

export function clearMergedRankSteps(
  session: SessionState,
  stepIds?: readonly string[],
): void {
  if (!stepIds || stepIds.length === 0) {
    session.mergedRankStepIds = undefined;
    return;
  }
  const drop = new Set(stepIds);
  const next = (session.mergedRankStepIds ?? []).filter((id) => !drop.has(id));
  session.mergedRankStepIds = next.length > 0 ? next : undefined;
}

export function recordParentExecutorAgentId(session: SessionState, agentId: string): void {
  session.parentExecutorAgentId = agentId;
}

export function resolveParentExecutorAgentId(
  session: SessionState,
  persistExecutorSession: boolean,
): string | undefined {
  if (!persistExecutorSession) {
    return undefined;
  }
  return session.parentExecutorAgentId;
}

export function forgetParentExecutorAgentId(session: SessionState): void {
  if (session.parentExecutorAgentId !== undefined) {
    delete session.parentExecutorAgentId;
  }
}

export function recordExecutorAgentId(
  session: SessionState,
  stepId: string,
  agentId: string,
): void {
  const existing = session.executorAgentIds ?? {};
  session.executorAgentIds = { ...existing, [stepId]: agentId };
}

export function resolveExecutorAgentId(
  session: SessionState,
  stepId: string,
  persistExecutorSession: boolean,
): string | undefined {
  if (!persistExecutorSession) {
    return undefined;
  }
  return session.executorAgentIds?.[stepId];
}

export function forgetExecutorAgentId(session: SessionState, stepId: string): void {
  if (!session.executorAgentIds?.[stepId]) {
    return;
  }
  const next = { ...session.executorAgentIds };
  delete next[stepId];
  session.executorAgentIds = Object.keys(next).length > 0 ? next : undefined;
}

export function setCurrentRankStep(session: SessionState, stepId: string | undefined): void {
  session.currentRankId = stepId;
}

export function setCurrentRankStepIds(
  session: SessionState,
  stepIds: readonly string[] | undefined,
): void {
  if (!stepIds || stepIds.length === 0) {
    session.currentRankStepIds = undefined;
    return;
  }
  session.currentRankStepIds = [...stepIds];
}

export function clearCurrentRankWave(session: SessionState): void {
  const waveIds =
    session.currentRankStepIds ??
    (session.currentRankId ? [session.currentRankId] : []);
  clearCookedRankSteps(session, waveIds);
  clearReconciledRankSteps(session, waveIds);
  clearMergedRankSteps(session, waveIds);
  session.currentRankStepIds = undefined;
  session.currentRankId = undefined;
}

export function clearRankTracking(session: SessionState): void {
  session.currentRankStepIds = undefined;
  session.currentRankId = undefined;
  session.cookedRankStepIds = undefined;
  session.reconciledRankStepIds = undefined;
  session.mergedRankStepIds = undefined;
  session.childWorktreePaths = undefined;
}

export function appendRecoveryNotes(session: SessionState, note: string): void {
  const safeNote = redactSecrets(note);
  session.recoveryNotes = session.recoveryNotes
    ? `${session.recoveryNotes}\n${safeNote}`
    : safeNote;
}

export function setSessionRecovery(session: SessionState, recovery: RecoveryState): void {
  session.recovery = recovery.stepId
    ? { ...recovery, stepId: redactSecrets(recovery.stepId) }
    : recovery;
}

export function clearSessionRecovery(session: SessionState): void {
  if (session.recovery !== undefined) {
    delete session.recovery;
  }
}

export { clearPlatingCheckpoint, invalidatePlatingCheckpoint } from "../plating/plating-checkpoint.js";

const FAKE_MERGE_AUDIT_SCOPE_HEADER = /^\[(child|parent|rebase):[^\]\n]+\]$/gm;

function sanitizeMergeAuditNoteBody(note: string): string {
  return note.replace(FAKE_MERGE_AUDIT_SCOPE_HEADER, (line) => `(${line.slice(1, -1)})`);
}

export function appendMergeAuditNotes(
  session: SessionState,
  label: string,
  note: string,
): void {
  const entry = `[${label}]\n${sanitizeMergeAuditNoteBody(redactSecrets(note.trim()))}`;
  session.mergeAuditNotes = session.mergeAuditNotes
    ? `${session.mergeAuditNotes}\n\n${entry}`
    : entry;
}

export function resetMergeAuditNotes(session: SessionState): void {
  session.mergeAuditNotes = undefined;
}

function splitMergeAuditEntries(notes: string): { label: string; text: string }[] {
  const headings = [...notes.matchAll(/^\[([^\]\n]+)\]$/gm)];
  return headings.map((heading, position) => {
    const start = heading.index!;
    const end = headings[position + 1]?.index ?? notes.length;
    return { label: heading[1]!, text: notes.slice(start, end).trim() };
  });
}

export function selectMergeAuditNotesForStep(
  session: SessionState,
  stepId: string | undefined,
): string | undefined {
  const notes = session.mergeAuditNotes?.trim();
  if (!notes || !stepId) {
    return notes || undefined;
  }
  const scoped = splitMergeAuditEntries(notes)
    .filter((entry) => entry.label.slice(entry.label.indexOf(":") + 1) === stepId)
    .map((entry) => entry.text);
  return scoped.length > 0 ? scoped.join("\n\n") : undefined;
}

export function formatLogLine(message: string, iso: string = new Date().toISOString()): string {
  return `[cook ${iso}] ${message}\n`;
}

export function log(config: GrillConfig, session: SessionState | null, message: string): void {
  const safeMessage = redactSecrets(message, config.apiKey);
  const line = formatLogLine(safeMessage);
  process.stdout.write(line);
  if (!session) return;
  const dir = sessionDir(config, session.sessionId);
  if (!existsSync(dir)) return;
  const logPath = pathFor(config, session.sessionId, "run.log");
  appendFileSync(logPath, line);
}
