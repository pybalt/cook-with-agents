import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { parsePlanDag } from "../dag/index.js";
import { isValidPlatingCheckpoint } from "../plating/plating-checkpoint.js";
import { redactSecrets, serializeSessionState } from "./secrets.js";
const CURRENT_POINTER = "CURRENT";
const DISHES_DIR = "dishes";
const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9TZ-]+$/;
function pathEscapesRoot(root, target, allowEqual) {
    const rel = relative(resolve(root), resolve(target));
    if (!allowEqual && rel === "")
        return true;
    return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function assertPathInsideRoot(root, target) {
    if (pathEscapesRoot(root, target, false)) {
        throw new Error(`Path escapes dishes root: ${target}`);
    }
}
function assertPathInsideSession(sessionDirPath, target) {
    if (pathEscapesRoot(sessionDirPath, target, true)) {
        throw new Error(`Path escapes session directory: ${target}`);
    }
}
export function assertKitchenDirContained(cwd, kitchenDir) {
    const resolvedCwd = resolve(cwd);
    const resolvedRoot = resolve(cwd, kitchenDir);
    const rel = relative(resolvedCwd, resolvedRoot);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new Error(`kitchenDir "${kitchenDir}" must stay inside cwd "${cwd}"`);
    }
}
export function isSafeSessionId(sessionId) {
    return (!!sessionId &&
        sessionId !== "." &&
        sessionId !== ".." &&
        !sessionId.includes("/") &&
        !sessionId.includes("\\") &&
        !sessionId.includes("..") &&
        SAFE_SESSION_ID_PATTERN.test(sessionId));
}
export function assertSafeSessionId(sessionId) {
    if (!isSafeSessionId(sessionId)) {
        throw new Error(`Invalid session id: "${sessionId}"`);
    }
}
export function harnessRoot(config) {
    assertKitchenDirContained(config.cwd, config.kitchenDir);
    return join(config.cwd, config.kitchenDir);
}
export function dishesRoot(config) {
    return join(harnessRoot(config), DISHES_DIR);
}
export function sessionDir(config, sessionId) {
    assertSafeSessionId(sessionId);
    const root = resolve(dishesRoot(config));
    const dir = resolve(root, sessionId);
    assertPathInsideRoot(root, dir);
    return dir;
}
export function ensureHarnessDir(config) {
    const root = harnessRoot(config);
    mkdirSync(root, { recursive: true });
    mkdirSync(dishesRoot(config), { recursive: true });
    return root;
}
function currentPointerPath(config) {
    return join(harnessRoot(config), CURRENT_POINTER);
}
function readCurrentSessionIdRaw(config) {
    const pointer = currentPointerPath(config);
    if (!existsSync(pointer))
        return null;
    const id = readFileSync(pointer, "utf8").trim();
    return id || null;
}
function clearCurrentSessionId(config) {
    const pointer = currentPointerPath(config);
    if (existsSync(pointer))
        rmSync(pointer);
}
export function readCurrentSessionId(config) {
    const pointer = currentPointerPath(config);
    if (!existsSync(pointer))
        return null;
    const id = readFileSync(pointer, "utf8").trim();
    if (!id)
        return null;
    assertSafeSessionId(id);
    return id;
}
export function writeCurrentSessionId(config, sessionId) {
    assertSafeSessionId(sessionId);
    ensureHarnessDir(config);
    writeFileSync(currentPointerPath(config), `${sessionId}\n`);
}
export function pathFor(config, sessionId, name) {
    const dir = sessionDir(config, sessionId);
    const target = resolve(dir, name);
    assertPathInsideSession(dir, target);
    return target;
}
export function harnessRelativePath(config, sessionId, name) {
    return `${config.kitchenDir}/${DISHES_DIR}/${sessionId}/${name}`;
}
function newSessionId() {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const suffix = randomBytes(2).toString("hex");
    return `${stamp}-${suffix}`;
}
export function listSessionSummaries(config) {
    const currentId = readCurrentSessionId(config);
    return listSessions(config).map((entry) => {
        const sessionPath = join(entry.path, "session.json");
        let phase;
        let lastVerdict;
        let parentWorktreePath;
        let serviceSummaryPath;
        let currentRankId;
        if (existsSync(sessionPath)) {
            const state = JSON.parse(readFileSync(sessionPath, "utf8"));
            phase = state.phase;
            lastVerdict = state.lastVerdict;
            parentWorktreePath = state.parentWorktreePath;
            serviceSummaryPath = state.serviceSummaryPath;
            currentRankId = state.currentRankId;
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
export function setCurrentSessionId(config, sessionId) {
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
export function listSessions(config) {
    const root = dishesRoot(config);
    if (!existsSync(root))
        return [];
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
export function pruneSessions(config, protectId) {
    if (protectId)
        assertSafeSessionId(protectId);
    ensureHarnessDir(config);
    const now = Date.now();
    const ttlMs = config.sessionTtlDays * 24 * 60 * 60 * 1000;
    const deleted = [];
    const root = resolve(dishesRoot(config));
    const protectedIds = new Set();
    if (protectId)
        protectedIds.add(protectId);
    const currentId = readCurrentSessionId(config);
    if (currentId)
        protectedIds.add(currentId);
    const isProtected = (id) => protectedIds.has(id);
    for (const entry of listSessions(config)) {
        if (isProtected(entry.id))
            continue;
        if (now - entry.mtimeMs <= ttlMs)
            continue;
        assertPathInsideRoot(root, entry.path);
        rmSync(entry.path, { recursive: true, force: true });
        deleted.push(entry.id);
    }
    let remaining = listSessions(config);
    while (remaining.length > config.maxSessions) {
        const victim = remaining.find((s) => !isProtected(s.id));
        if (!victim)
            break;
        assertPathInsideRoot(root, victim.path);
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
export function loadSessionById(config, sessionId) {
    assertSafeSessionId(sessionId);
    const sessionPath = pathFor(config, sessionId, "session.json");
    if (!existsSync(sessionPath))
        return null;
    const state = JSON.parse(readFileSync(sessionPath, "utf8"));
    if (state.executorAgentId !== undefined) {
        delete state.executorAgentId;
    }
    if (state.platingCheckpoint !== undefined && !isValidPlatingCheckpoint(state.platingCheckpoint)) {
        delete state.platingCheckpoint;
    }
    if (state.currentStepScopeHash !== undefined &&
        (typeof state.currentStepScopeHash !== "string" || !state.currentStepScopeHash)) {
        delete state.currentStepScopeHash;
    }
    if (!state.sessionId) {
        state.sessionId = sessionId;
    }
    else {
        assertSafeSessionId(state.sessionId);
    }
    return state;
}
export function resolveDishId(config, dishId) {
    if (dishId) {
        assertSafeSessionId(dishId);
        return dishId;
    }
    return readCurrentSessionId(config);
}
export function loadSession(config) {
    const sessionId = readCurrentSessionId(config);
    if (!sessionId)
        return null;
    return loadSessionById(config, sessionId);
}
export function saveSession(config, session) {
    assertSafeSessionId(session.sessionId);
    ensureHarnessDir(config);
    mkdirSync(sessionDir(config, session.sessionId), { recursive: true });
    session.updatedAt = new Date().toISOString();
    writeFileSync(pathFor(config, session.sessionId, "session.json"), serializeSessionState(session));
    writeCurrentSessionId(config, session.sessionId);
}
export function initSession(config, spec) {
    ensureHarnessDir(config);
    const sessionId = newSessionId();
    const dir = sessionDir(config, sessionId);
    mkdirSync(dir, { recursive: true });
    const session = {
        sessionId,
        spec,
        phase: "plan",
        iteration: 0,
        sliceIndex: 0,
        fixAttempts: 0,
        sourceCheckoutPath: resolve(config.cwd),
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    writeFileSync(pathFor(config, sessionId, "SPEC.md"), `# Spec\n\n${spec}\n`);
    writeFileSync(pathFor(config, sessionId, "PLAN.md"), `# Plan\n\n- [ ] Initial planning pending\n`);
    writeFileSync(pathFor(config, sessionId, "REVIEW.md"), `# Review\n\n`);
    saveSession(config, session);
    return session;
}
export function readReviewBody(config, session) {
    const reviewPath = pathFor(config, session.sessionId, "REVIEW.md");
    if (!existsSync(reviewPath))
        return "";
    const content = readFileSync(reviewPath, "utf8");
    const headerEnd = content.indexOf("\n\n");
    return headerEnd >= 0 ? content.slice(headerEnd + 2).trimEnd() : content.trim();
}
export function writeReview(config, session, body) {
    writeFileSync(pathFor(config, session.sessionId, "REVIEW.md"), `# Review\n\n${redactSecrets(body, config.apiKey)}\n`);
}
export function parseVerdict(text) {
    const matches = [...text.matchAll(/^\s*VERDICT:\s*(PASS|FAIL|DONE)\b/gim)];
    if (matches.length === 0)
        return null;
    return matches[matches.length - 1][1].toUpperCase();
}
/** Mark the checklist row for `sliceIndex` as [x]. On finalize, clear Current Step to recipe-complete. */
export function markPlanSliceComplete(planMarkdown, sliceIndex, options) {
    const sliceRe = new RegExp(`^(\\s*-\\s*)\\[ \\](\\s*Step\\s+${sliceIndex}\\b.*)$`, "im");
    let next = planMarkdown.replace(sliceRe, "$1[x]$2");
    if (options?.finalize) {
        next = next.replace(/## Current Step\s*\n[\s\S]*$/m, "## Current Step\n\n(none — recipe complete)\n");
    }
    return next;
}
export function markPlanSlicesComplete(planMarkdown, sliceIndices, options) {
    let next = planMarkdown;
    const unique = [...new Set(sliceIndices)].sort((a, b) => a - b);
    for (const sliceIndex of unique) {
        next = markPlanSliceComplete(next, sliceIndex);
    }
    if (options?.finalize) {
        next = next.replace(/## Current Step\s*\n[\s\S]*$/m, "## Current Step\n\n(none — recipe complete)\n");
    }
    return next;
}
export function completeCurrentPlanSlice(config, session, options) {
    const planPath = pathFor(config, session.sessionId, "PLAN.md");
    if (!existsSync(planPath))
        return;
    const before = readFileSync(planPath, "utf8");
    const after = markPlanSliceComplete(before, session.sliceIndex, options);
    if (after !== before) {
        writeFileSync(planPath, after);
    }
}
export function completePlanWaveSteps(config, session, stepIds, options) {
    const planPath = pathFor(config, session.sessionId, "PLAN.md");
    if (!existsSync(planPath) || stepIds.length === 0) {
        return session.sliceIndex + 1;
    }
    const before = readFileSync(planPath, "utf8");
    const steps = parsePlanDag(before);
    const indices = stepIds
        .map((stepId) => steps.find((step) => step.id === stepId)?.index)
        .filter((index) => index !== undefined);
    if (indices.length === 0) {
        return session.sliceIndex + 1;
    }
    const after = markPlanSlicesComplete(before, indices, options);
    if (after !== before) {
        writeFileSync(planPath, after);
    }
    return Math.max(...indices) + 1;
}
export function readPlanMarkdown(config, session) {
    const planPath = pathFor(config, session.sessionId, "PLAN.md");
    if (!existsSync(planPath)) {
        return "";
    }
    return readFileSync(planPath, "utf8");
}
export function setParentWorktreePath(session, path) {
    session.parentWorktreePath = path;
}
export function recordChildWorktreePath(session, stepId, path) {
    const existing = session.childWorktreePaths ?? {};
    session.childWorktreePaths = { ...existing, [stepId]: path };
}
export function clearChildWorktreePath(session, stepId) {
    if (!session.childWorktreePaths?.[stepId]) {
        return;
    }
    const next = { ...session.childWorktreePaths };
    delete next[stepId];
    session.childWorktreePaths = Object.keys(next).length > 0 ? next : undefined;
}
export function recordCookedRankStep(session, stepId) {
    const existing = session.cookedRankStepIds ?? [];
    if (existing.includes(stepId)) {
        return;
    }
    session.cookedRankStepIds = [...existing, stepId];
}
export function clearCookedRankStep(session, stepId) {
    if (!session.cookedRankStepIds?.includes(stepId)) {
        return;
    }
    const next = session.cookedRankStepIds.filter((id) => id !== stepId);
    session.cookedRankStepIds = next.length > 0 ? next : undefined;
}
export function clearCookedRankSteps(session, stepIds) {
    if (!stepIds || stepIds.length === 0) {
        session.cookedRankStepIds = undefined;
        return;
    }
    const drop = new Set(stepIds);
    const next = (session.cookedRankStepIds ?? []).filter((id) => !drop.has(id));
    session.cookedRankStepIds = next.length > 0 ? next : undefined;
}
export function recordReconciledRankStep(session, stepId) {
    const existing = session.reconciledRankStepIds ?? [];
    if (existing.includes(stepId)) {
        return;
    }
    session.reconciledRankStepIds = [...existing, stepId];
}
export function clearReconciledRankStep(session, stepId) {
    if (!session.reconciledRankStepIds?.includes(stepId)) {
        return;
    }
    const next = session.reconciledRankStepIds.filter((id) => id !== stepId);
    session.reconciledRankStepIds = next.length > 0 ? next : undefined;
}
export function clearReconciledRankSteps(session, stepIds) {
    if (!stepIds || stepIds.length === 0) {
        session.reconciledRankStepIds = undefined;
        return;
    }
    const drop = new Set(stepIds);
    const next = (session.reconciledRankStepIds ?? []).filter((id) => !drop.has(id));
    session.reconciledRankStepIds = next.length > 0 ? next : undefined;
}
export function promoteReconciledToCooked(session, stepId) {
    if (!session.reconciledRankStepIds?.includes(stepId)) {
        return;
    }
    clearReconciledRankStep(session, stepId);
    recordCookedRankStep(session, stepId);
}
export function recordMergedRankStep(session, stepId) {
    const existing = session.mergedRankStepIds ?? [];
    if (existing.includes(stepId)) {
        return;
    }
    session.mergedRankStepIds = [...existing, stepId];
}
export function clearMergedRankStep(session, stepId) {
    if (!session.mergedRankStepIds?.includes(stepId)) {
        return;
    }
    const next = session.mergedRankStepIds.filter((id) => id !== stepId);
    session.mergedRankStepIds = next.length > 0 ? next : undefined;
}
export function clearMergedRankSteps(session, stepIds) {
    if (!stepIds || stepIds.length === 0) {
        session.mergedRankStepIds = undefined;
        return;
    }
    const drop = new Set(stepIds);
    const next = (session.mergedRankStepIds ?? []).filter((id) => !drop.has(id));
    session.mergedRankStepIds = next.length > 0 ? next : undefined;
}
export function recordParentExecutorAgentId(session, agentId) {
    session.parentExecutorAgentId = agentId;
}
export function resolveParentExecutorAgentId(session, persistExecutorSession) {
    if (!persistExecutorSession) {
        return undefined;
    }
    return session.parentExecutorAgentId;
}
export function forgetParentExecutorAgentId(session) {
    if (session.parentExecutorAgentId !== undefined) {
        delete session.parentExecutorAgentId;
    }
}
export function recordExecutorAgentId(session, stepId, agentId) {
    const existing = session.executorAgentIds ?? {};
    session.executorAgentIds = { ...existing, [stepId]: agentId };
}
export function resolveExecutorAgentId(session, stepId, persistExecutorSession) {
    if (!persistExecutorSession) {
        return undefined;
    }
    return session.executorAgentIds?.[stepId];
}
export function forgetExecutorAgentId(session, stepId) {
    if (!session.executorAgentIds?.[stepId]) {
        return;
    }
    const next = { ...session.executorAgentIds };
    delete next[stepId];
    session.executorAgentIds = Object.keys(next).length > 0 ? next : undefined;
}
export function setCurrentRankStep(session, stepId) {
    session.currentRankId = stepId;
}
export function setCurrentRankStepIds(session, stepIds) {
    if (!stepIds || stepIds.length === 0) {
        session.currentRankStepIds = undefined;
        return;
    }
    session.currentRankStepIds = [...stepIds];
}
export function clearCurrentRankWave(session) {
    const waveIds = session.currentRankStepIds ??
        (session.currentRankId ? [session.currentRankId] : []);
    clearCookedRankSteps(session, waveIds);
    clearReconciledRankSteps(session, waveIds);
    clearMergedRankSteps(session, waveIds);
    session.currentRankStepIds = undefined;
    session.currentRankId = undefined;
}
export function clearRankTracking(session) {
    session.currentRankStepIds = undefined;
    session.currentRankId = undefined;
    session.cookedRankStepIds = undefined;
    session.reconciledRankStepIds = undefined;
    session.mergedRankStepIds = undefined;
    session.childWorktreePaths = undefined;
}
export function appendRecoveryNotes(session, note) {
    session.recoveryNotes = session.recoveryNotes ? `${session.recoveryNotes}\n${note}` : note;
}
export function setSessionRecovery(session, recovery) {
    session.recovery = recovery;
}
export function clearSessionRecovery(session) {
    if (session.recovery !== undefined) {
        delete session.recovery;
    }
}
export { clearPlatingCheckpoint, invalidatePlatingCheckpoint } from "../plating/plating-checkpoint.js";
export function appendMergeAuditNotes(session, label, note) {
    const entry = `[${label}]\n${note.trim()}`;
    session.mergeAuditNotes = session.mergeAuditNotes
        ? `${session.mergeAuditNotes}\n\n${entry}`
        : entry;
}
export function resetMergeAuditNotes(session) {
    session.mergeAuditNotes = undefined;
}
function splitMergeAuditEntries(notes) {
    const headings = [...notes.matchAll(/^\[([^\]\n]+)\]$/gm)];
    return headings.map((heading, position) => {
        const start = heading.index;
        const end = headings[position + 1]?.index ?? notes.length;
        return { label: heading[1], text: notes.slice(start, end).trim() };
    });
}
export function selectMergeAuditNotesForStep(session, stepId) {
    const notes = session.mergeAuditNotes?.trim();
    if (!notes || !stepId) {
        return notes || undefined;
    }
    const scoped = splitMergeAuditEntries(notes)
        .filter((entry) => entry.label.slice(entry.label.indexOf(":") + 1) === stepId)
        .map((entry) => entry.text);
    return scoped.length > 0 ? scoped.join("\n\n") : undefined;
}
export function formatLogLine(message, iso = new Date().toISOString()) {
    return `[cook ${iso}] ${message}\n`;
}
export function log(config, session, message) {
    const safeMessage = redactSecrets(message, config.apiKey);
    const line = formatLogLine(safeMessage);
    process.stdout.write(line);
    if (!session)
        return;
    const dir = sessionDir(config, session.sessionId);
    if (!existsSync(dir))
        return;
    const logPath = pathFor(config, session.sessionId, "run.log");
    const prev = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    writeFileSync(logPath, prev + line);
}
//# sourceMappingURL=state.js.map