import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findCurrentStepScope, parsePlanDag } from "../dag/index.js";
import { parentBranchName } from "../kitchen/worktrees/paths.js";
import { readPlanMarkdown } from "../kitchen/state.js";
import { platingCourseLabels } from "../plating/plating-labels.js";
import { parseFailedCourseFromCombined } from "../plating/run-tests-pipeline.js";
const promptsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");
function load(name) {
    return readFileSync(join(promptsDir, name), "utf8");
}
export const chefPlanPrompt = load("chef-plan.txt");
export const chefReviewPrompt = load("chef-review.txt");
export const chefMergeAuditChildPrompt = load("chef-merge-audit-child.txt");
export const chefMergeAuditParentPrompt = load("chef-merge-audit-parent.txt");
export const cookImplementPrompt = load("cook-implement.txt");
export const cookFixPrompt = load("cook-fix.txt");
export const cookMergeAuditFixPrompt = load("cook-merge-audit-fix.txt");
export const tasterCoursePrompt = load("taster-course.txt");
export const chefAnglesPrompt = load("chef-angles.txt");
export const foragerCodebasePrompt = load("forager-codebase.txt");
export const foragerWebPrompt = load("forager-web.txt");
export const foragerBurnerPrompt = load("forager-burner.txt");
export const chefBurnerReviewPrompt = load("chef-burner-review.txt");
export const chefSynthesizePrompt = load("chef-synthesize.txt");
export function fill(template, vars) {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? "");
}
export function buildTasterCoursePrompt(brief, cwd) {
    return fill(tasterCoursePrompt, { brief, cwd });
}
export function formatTestCommandsList(commands) {
    return commands.map((command, index) => `${index + 1}. ${command}`).join("\n");
}
export function buildPlatingPipelineVars(config) {
    const labels = platingCourseLabels(config);
    return {
        platingCourseCount: String(labels.length),
        testCommandsList: formatTestCommandsList(labels),
    };
}
export function buildCurrentStepRepairDirective(reason, waveStepIds) {
    if (!reason) {
        return "";
    }
    return [
        "CURRENT STEP REPAIR (mandatory — plan contract drift detected):",
        `Validation failure: ${reason}`,
        `Active scheduler wave step ids: ${waveStepIds.length > 0 ? waveStepIds.join(", ") : "(unknown)"}`,
        "Rewrite only the ## Current Step section. Each wave step must have its own block with a non-empty Files: line and Acceptance criteria: with at least one - bullet.",
        "",
    ].join("\n");
}
export function formatPlanStepAssignment(step) {
    const parts = [`Step ${step.index}: ${step.title}`, `(id: ${step.id})`];
    if (step.dependsOn.length > 0) {
        parts.push(`depends_on: [${step.dependsOn.join(", ")}]`);
    }
    return parts.join(" ");
}
export function buildImplementPromptForStep(config, session, stepId, promptVars) {
    const planMarkdown = readPlanMarkdown(config, session);
    const step = parsePlanDag(planMarkdown).find((candidate) => candidate.id === stepId);
    const assignedStepLine = step ? formatPlanStepAssignment(step) : stepId;
    return fill(cookImplementPrompt, {
        ...promptVars,
        ...buildPlatingPipelineVars(config),
        assignedStepLine,
        assignedStepScope: findCurrentStepScope(planMarkdown, stepId) ??
            `(no "## Current Step" entry for ${stepId} — treat the checklist line above as the full scope)`,
    });
}
export function buildReviewFixPromptVars(config, session) {
    const waveIds = session.currentRankStepIds ??
        (session.currentRankId ? [session.currentRankId] : []);
    return {
        parentWorktreePath: session.parentWorktreePath ?? config.cwd,
        parentBranch: parentBranchName(session.sessionId),
        currentRankStepIds: waveIds.length > 0 ? waveIds.join(", ") : "(none)",
    };
}
export function buildPlatingReviewVars(config, testResult) {
    const total = platingCourseLabels(config).length;
    const failed = testResult.exitCode !== 0 ? parseFailedCourseFromCombined(testResult.combined) : null;
    let platingFailure = "";
    if (failed) {
        platingFailure = `Plating failed on course ${failed.index}/${failed.total}: ${failed.command}`;
    }
    else if (testResult.exitCode !== 0) {
        platingFailure = `Plating pipeline exited with code ${testResult.exitCode}.`;
    }
    return {
        ...buildPlatingPipelineVars(config),
        platingFailure,
        failedCourseIndex: failed ? String(failed.index) : "",
        failedCourseTotal: failed ? String(failed.total) : String(total),
        failedCourseCommand: failed?.command ?? "",
    };
}
export function buildAnglesPrompt(params) {
    return fill(chefAnglesPrompt, {
        anglesPath: params.anglesPath,
        briefPath: params.briefPath,
        sourceCheckout: params.sourceCheckout,
        focalTest: params.focalTest,
        regressionTests: params.regressionTests,
        maxForagers: String(params.maxForagers),
        maxBurners: String(params.maxBurners),
        maxBurnerIterations: String(params.maxBurnerIterations),
    });
}
export function buildForagerCodebasePrompt(params) {
    return fill(foragerCodebasePrompt, {
        cwd: params.cwd,
        angleId: params.angleId,
        angleBrief: params.angleBrief,
        angleRefs: params.angleRefs,
        findingPath: params.findingPath,
    });
}
export function buildForagerWebPrompt(params) {
    return fill(foragerWebPrompt, {
        cwd: params.cwd,
        angleId: params.angleId,
        angleBrief: params.angleBrief,
        angleQueries: params.angleQueries,
        findingPath: params.findingPath,
    });
}
export function buildForagerBurnerPrompt(params) {
    return fill(foragerBurnerPrompt, {
        sandboxPath: params.sandboxPath,
        sandboxBranch: params.sandboxBranch,
        angleId: params.angleId,
        hypothesis: params.hypothesis,
        focalTest: params.focalTest,
        regressionTests: params.regressionTests,
        maxIterations: String(params.maxIterations),
        baselineExitCode: String(params.baselineExitCode),
        baselineSummary: params.baselineSummary,
        findingPath: params.findingPath,
    });
}
export function buildBurnerReviewPrompt(params) {
    return fill(chefBurnerReviewPrompt, {
        angleId: params.angleId,
        hypothesis: params.hypothesis,
        findingPath: params.findingPath,
        patchPath: params.patchPath,
        proposedVerdict: params.proposedVerdict,
        iterations: String(params.iterations),
        focalTest: params.focalTest,
        baselineExitCode: String(params.baselineExitCode),
        experimentExitCode: String(params.experimentExitCode),
        regressionSummary: params.regressionSummary,
    });
}
export function buildSynthesizePrompt(params) {
    return fill(chefSynthesizePrompt, {
        findingsPath: params.findingsPath,
        briefPath: params.briefPath,
        anglesPath: params.anglesPath,
        findingsDir: params.findingsDir,
        patchesDir: params.patchesDir,
        burnerVerdicts: params.burnerVerdicts,
        blockedAngles: params.blockedAngles,
        probeId: params.probeId,
    });
}
//# sourceMappingURL=prompts.js.map