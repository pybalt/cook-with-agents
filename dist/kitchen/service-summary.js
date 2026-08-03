import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parsePlanDag } from "../dag/index.js";
import { createProcessGitRunner, parentBranchName, runGitBestEffort, } from "./worktrees/index.js";
import { harnessRelativePath, log, pathFor, saveSession, } from "./state.js";
const SUMMARY_FILENAME = "SUMMARY.md";
export function serviceSummaryRelativePath(dishId) {
    return `dishes/${dishId}/${SUMMARY_FILENAME}`;
}
export function serviceSummaryHarnessPath(config, dishId) {
    return harnessRelativePath(config, dishId, SUMMARY_FILENAME);
}
export function serviceSummaryAbsolutePath(config, dishId) {
    return pathFor(config, dishId, SUMMARY_FILENAME);
}
function describePlatingOutcome(input) {
    if (input.lastTestExitCode !== undefined) {
        return input.lastTestExitCode === 0
            ? "plating passed"
            : `plating failed (exit ${input.lastTestExitCode})`;
    }
    if (input.lastVerdict) {
        return `last verdict ${input.lastVerdict}`;
    }
    return "no plating outcome recorded";
}
function completedStepsFromMergedRank(session) {
    if (session.mergedRankStepIds && session.mergedRankStepIds.length > 0) {
        return session.mergedRankStepIds.map((stepId) => `- ${stepId}`);
    }
    return ["(no completed plan steps recorded)"];
}
function completedStepsFromPlanParseFailure(session) {
    return completedStepsFromMergedRank(session);
}
function listCompletedPlanStepLines(config, session) {
    const planPath = pathFor(config, session.sessionId, "PLAN.md");
    if (existsSync(planPath)) {
        try {
            const completed = parsePlanDag(readFileSync(planPath, "utf8")).filter((step) => step.done);
            if (completed.length > 0) {
                return completed.map((step) => `- Step ${step.index}: ${step.title} (id: ${step.id})`);
            }
        }
        catch {
            return completedStepsFromPlanParseFailure(session);
        }
    }
    return completedStepsFromMergedRank(session);
}
function listParentDiffLines(sourceCheckout, parentBranch, git) {
    const branchExists = runGitBestEffort(git, sourceCheckout, [
        "show-ref",
        "--verify",
        `refs/heads/${parentBranch}`,
    ]).exitCode === 0;
    if (!branchExists) {
        return ["(parent branch not found in source checkout)"];
    }
    const diff = runGitBestEffort(git, sourceCheckout, [
        "diff",
        "--name-status",
        `HEAD...${parentBranch}`,
    ]);
    if (diff.exitCode !== 0) {
        return ["(could not diff parent branch against source checkout)"];
    }
    const lines = diff.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    if (lines.length === 0) {
        return ["(no file changes vs source checkout HEAD)"];
    }
    return lines.map((line) => `- ${line}`);
}
function buildWhatChangedLines(config, session, git = createProcessGitRunner()) {
    const lines = [
        "### Completed plan steps",
        ...listCompletedPlanStepLines(config, session),
        "",
        "### Parent branch diff (vs source checkout HEAD)",
    ];
    const sourceCheckout = normalizeSourceCheckoutPath(session);
    if (!sourceCheckout) {
        lines.push("(source checkout path not recorded)");
        return lines;
    }
    lines.push(...listParentDiffLines(sourceCheckout, parentBranchName(session.sessionId), git));
    return lines;
}
function writeFileAtomic(absolutePath, content) {
    const directory = dirname(absolutePath);
    mkdirSync(directory, { recursive: true });
    const tempPath = `${absolutePath}.${process.pid}.tmp`;
    writeFileSync(tempPath, content);
    try {
        renameSync(tempPath, absolutePath);
    }
    catch (renameError) {
        try {
            rmSync(tempPath, { force: true });
        }
        catch {
        }
        throw renameError;
    }
}
export function buildServiceSummaryContent(input) {
    const lines = [
        "# Service Summary",
        "",
        "## Dish",
        input.dishId,
        "",
        "## Parent worktree",
        `Path: ${input.parentWorktreePath ?? "(not recorded)"}`,
        `Branch: ${input.parentBranch}`,
        "",
        "## What changed",
        ...input.whatChangedLines,
        "",
        "## Outcome",
        `Phase: ${input.phase}`,
        `Plating: ${describePlatingOutcome(input)}`,
    ];
    if (input.lastVerdict) {
        lines.push(`Last verdict: ${input.lastVerdict}`);
    }
    if (input.recoveryNotes?.trim()) {
        lines.push("", "## Recovery", input.recoveryNotes.trim());
    }
    lines.push("", "## Integrate", "To merge the parent worktree into your original checkout:", "", "```", input.integrateCommand, "```", "");
    return lines.join("\n");
}
export function buildServiceSummaryInput(config, session, git = createProcessGitRunner()) {
    return {
        dishId: session.sessionId,
        phase: session.phase,
        parentWorktreePath: session.parentWorktreePath,
        parentBranch: parentBranchName(session.sessionId),
        whatChangedLines: buildWhatChangedLines(config, session, git),
        lastVerdict: session.lastVerdict,
        lastTestExitCode: session.lastTestExitCode,
        recoveryNotes: session.recoveryNotes,
        integrateCommand: `cook integrate ${session.sessionId}`,
    };
}
export function writeServiceSummary(config, session) {
    const absolutePath = serviceSummaryAbsolutePath(config, session.sessionId);
    const content = buildServiceSummaryContent(buildServiceSummaryInput(config, session));
    const previous = existsSync(absolutePath) ? readFileSync(absolutePath, "utf8") : null;
    if (previous === content) {
        return absolutePath;
    }
    writeFileAtomic(absolutePath, content);
    return absolutePath;
}
export function readServiceSummary(config, dishId) {
    const absolutePath = serviceSummaryAbsolutePath(config, dishId);
    if (!existsSync(absolutePath)) {
        return null;
    }
    return readFileSync(absolutePath, "utf8");
}
export function finalizeDishTerminalState(config, session) {
    if (session.phase !== "done" && session.phase !== "failed") {
        return;
    }
    writeServiceSummary(config, session);
    session.serviceSummaryPath = serviceSummaryHarnessPath(config, session.sessionId);
    saveSession(config, session);
    log(config, session, `service summary written to ${session.serviceSummaryPath}`);
}
export function ensureServiceSummaryForTerminalDish(config, session) {
    if (session.phase !== "done" && session.phase !== "failed") {
        return null;
    }
    const existing = readServiceSummary(config, session.sessionId);
    if (existing !== null) {
        return existing;
    }
    finalizeDishTerminalState(config, session);
    return readServiceSummary(config, session.sessionId);
}
export function normalizeSourceCheckoutPath(session) {
    const raw = session.sourceCheckoutPath?.trim();
    return raw ? resolve(raw) : null;
}
//# sourceMappingURL=service-summary.js.map