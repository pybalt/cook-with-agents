import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildAnglesPrompt, buildBurnerReviewPrompt, buildForagerBurnerPrompt, buildForagerCodebasePrompt, buildForagerWebPrompt, buildSynthesizePrompt, chefAnglesPrompt, chefBurnerReviewPrompt, chefSynthesizePrompt, foragerBurnerPrompt, foragerCodebasePrompt, foragerWebPrompt, } from "../prompts/prompts.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`probe-prompts selfcheck failed: ${message}`);
    }
}
function readRepoFile(relativePath) {
    return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}
function templateVars(template) {
    const vars = new Set();
    for (const match of template.matchAll(/\{\{(\w+)\}\}/g)) {
        vars.add(match[1]);
    }
    return vars;
}
function assertVarCoverage(name, template, vars) {
    const needed = templateVars(template);
    const supplied = new Set(Object.keys(vars));
    for (const key of needed) {
        assert(supplied.has(key), `${name}: builder must supply {{${key}}}`);
    }
    for (const key of supplied) {
        assert(needed.has(key), `${name}: builder supplies unused key ${key}`);
    }
}
function normalizeNewlines(text) {
    return text.replace(/\r\n/g, "\n");
}
function extractSpecTemplate(spec, section, filename) {
    const normalized = normalizeNewlines(spec);
    const escapedSection = section.replace(".", "\\.");
    const pattern = new RegExp(`### ${escapedSection} \`prompts/${filename}\`\\s*\\n\\n\`\`\`\\n([\\s\\S]*?)\\n\`\`\``, "m");
    const match = normalized.match(pattern);
    if (!match) {
        throw new Error(`probe-prompts selfcheck failed: PROBE_SPEC must contain section ${section} for ${filename}`);
    }
    return match[1];
}
function assertContainsVerdictBlock(template, tokens) {
    const endMarker = template.includes("End your response")
        ? template.slice(template.lastIndexOf("End your response"))
        : template.trimEnd().split("\n").slice(-12).join("\n");
    for (const token of tokens) {
        assert(endMarker.includes(token), `template must include verdict token ${token}`);
    }
}
function assertNeverPasteAndNumericCap(template, label) {
    assert(template.includes("Never paste"), `${label} must contain the phrase Never paste`);
    assert(/\d+/.test(template), `${label} must contain an explicit numeric cap`);
}
function assertNoUnresolvedPlaceholders(prompt, label) {
    assert(!/\{\{\w+\}\}/.test(prompt), `${label} must not leave unresolved placeholders`);
}
function runProbePromptsSelfcheck() {
    const spec = readRepoFile("PROBE_SPEC.md");
    const specTemplates = [
        { section: "5.1", file: "chef-angles.txt", content: chefAnglesPrompt },
        { section: "5.2", file: "forager-codebase.txt", content: foragerCodebasePrompt },
        { section: "5.3", file: "forager-web.txt", content: foragerWebPrompt },
        { section: "5.4", file: "forager-burner.txt", content: foragerBurnerPrompt },
        { section: "5.5", file: "chef-burner-review.txt", content: chefBurnerReviewPrompt },
        { section: "5.6", file: "chef-synthesize.txt", content: chefSynthesizePrompt },
    ];
    for (const entry of specTemplates) {
        const expected = extractSpecTemplate(spec, entry.section, entry.file);
        assert(normalizeNewlines(entry.content).trimEnd() === expected.trimEnd(), `prompts/${entry.file} must match PROBE_SPEC section ${entry.section} verbatim`);
    }
    assertContainsVerdictBlock(chefAnglesPrompt, ["ANGLES: READY", "ANGLES: BLOCKED"]);
    assertContainsVerdictBlock(foragerCodebasePrompt, ["FORAGE: DONE", "FORAGE: BLOCKED"]);
    assertContainsVerdictBlock(foragerWebPrompt, ["FORAGE: DONE", "FORAGE: BLOCKED"]);
    assertContainsVerdictBlock(foragerBurnerPrompt, [
        "HYPOTHESIS: CONFIRMED",
        "HYPOTHESIS: REJECTED",
        "HYPOTHESIS: INCONCLUSIVE",
    ]);
    assertContainsVerdictBlock(chefBurnerReviewPrompt, [
        "BURNER: CONFIRMED",
        "BURNER: REJECTED",
        "BURNER: INCONCLUSIVE",
    ]);
    assertContainsVerdictBlock(chefSynthesizePrompt, ["PROBE: DONE", "PROBE: BLOCKED"]);
    assertNeverPasteAndNumericCap(foragerCodebasePrompt, "forager-codebase");
    assertNeverPasteAndNumericCap(foragerWebPrompt, "forager-web");
    assertNeverPasteAndNumericCap(foragerBurnerPrompt, "forager-burner");
    assertNeverPasteAndNumericCap(chefSynthesizePrompt, "chef-synthesize");
    const anglesVars = {
        anglesPath: ".kitchen/probes/test/ANGLES.md",
        briefPath: ".kitchen/probes/test/BRIEF.md",
        sourceCheckout: "/repo",
        focalTest: "npm run typecheck",
        regressionTests: "npm test",
        maxForagers: "4",
        maxBurners: "2",
        maxBurnerIterations: "5",
    };
    assertVarCoverage("buildAnglesPrompt", chefAnglesPrompt, anglesVars);
    const anglesPrompt = buildAnglesPrompt({
        anglesPath: anglesVars.anglesPath,
        briefPath: anglesVars.briefPath,
        sourceCheckout: anglesVars.sourceCheckout,
        focalTest: anglesVars.focalTest,
        regressionTests: anglesVars.regressionTests,
        maxForagers: 4,
        maxBurners: 2,
        maxBurnerIterations: 5,
    });
    assertNoUnresolvedPlaceholders(anglesPrompt, "buildAnglesPrompt");
    const codebaseVars = {
        cwd: "/repo",
        angleId: "rank-state",
        angleBrief: "trace rank lifecycle",
        angleRefs: "src/loop/rank-parallel.ts",
        findingPath: ".kitchen/probes/test/findings/rank-state.md",
    };
    assertVarCoverage("buildForagerCodebasePrompt", foragerCodebasePrompt, codebaseVars);
    const codebasePrompt = buildForagerCodebasePrompt({
        cwd: codebaseVars.cwd,
        angleId: codebaseVars.angleId,
        angleBrief: codebaseVars.angleBrief,
        angleRefs: codebaseVars.angleRefs,
        findingPath: codebaseVars.findingPath,
    });
    assertNoUnresolvedPlaceholders(codebasePrompt, "buildForagerCodebasePrompt");
    const webVars = {
        cwd: "/repo",
        angleId: "sdk-transport",
        angleBrief: "Cursor SDK transport behavior",
        angleQueries: "cursor sdk ECONNRESET, cursor agent retry",
        findingPath: ".kitchen/probes/test/findings/sdk-transport.md",
    };
    assertVarCoverage("buildForagerWebPrompt", foragerWebPrompt, webVars);
    const webPrompt = buildForagerWebPrompt({
        cwd: webVars.cwd,
        angleId: webVars.angleId,
        angleBrief: webVars.angleBrief,
        angleQueries: webVars.angleQueries,
        findingPath: webVars.findingPath,
    });
    assertNoUnresolvedPlaceholders(webPrompt, "buildForagerWebPrompt");
    const burnerVars = {
        sandboxPath: ".kitchen/probes/test/sandboxes/rank-id-fix",
        sandboxBranch: "probe/test/rank-id-fix",
        angleId: "rank-id-fix",
        hypothesis: "currentRankId unset for parallel waves",
        focalTest: "npm run typecheck",
        regressionTests: "npm test",
        maxIterations: "5",
        baselineExitCode: "1",
        baselineSummary: "typecheck failed on resume assertion",
        findingPath: ".kitchen/probes/test/findings/rank-id-fix.md",
    };
    assertVarCoverage("buildForagerBurnerPrompt", foragerBurnerPrompt, burnerVars);
    const burnerPrompt = buildForagerBurnerPrompt({
        sandboxPath: burnerVars.sandboxPath,
        sandboxBranch: burnerVars.sandboxBranch,
        angleId: burnerVars.angleId,
        hypothesis: burnerVars.hypothesis,
        focalTest: burnerVars.focalTest,
        regressionTests: burnerVars.regressionTests,
        maxIterations: 5,
        baselineExitCode: 1,
        baselineSummary: burnerVars.baselineSummary,
        findingPath: burnerVars.findingPath,
    });
    assertNoUnresolvedPlaceholders(burnerPrompt, "buildForagerBurnerPrompt");
    const reviewVars = {
        angleId: "rank-id-fix",
        hypothesis: "currentRankId unset for parallel waves",
        findingPath: ".kitchen/probes/test/findings/rank-id-fix.md",
        patchPath: ".kitchen/probes/test/patches/rank-id-fix.diff",
        proposedVerdict: "CONFIRMED",
        iterations: "3",
        focalTest: "npm run typecheck",
        baselineExitCode: "1",
        experimentExitCode: "0",
        regressionSummary: "npm test=0",
    };
    assertVarCoverage("buildBurnerReviewPrompt", chefBurnerReviewPrompt, reviewVars);
    const reviewPrompt = buildBurnerReviewPrompt({
        angleId: reviewVars.angleId,
        hypothesis: reviewVars.hypothesis,
        findingPath: reviewVars.findingPath,
        patchPath: reviewVars.patchPath,
        proposedVerdict: reviewVars.proposedVerdict,
        iterations: 3,
        focalTest: reviewVars.focalTest,
        baselineExitCode: 1,
        experimentExitCode: 0,
        regressionSummary: reviewVars.regressionSummary,
    });
    assertNoUnresolvedPlaceholders(reviewPrompt, "buildBurnerReviewPrompt");
    assert(reviewPrompt.includes("Never paste code or diff content"), "burner review must forbid pasting code or diff content");
    const synthesizeVars = {
        findingsPath: ".kitchen/probes/test/FINDINGS.md",
        briefPath: ".kitchen/probes/test/BRIEF.md",
        anglesPath: ".kitchen/probes/test/ANGLES.md",
        findingsDir: ".kitchen/probes/test/findings",
        patchesDir: ".kitchen/probes/test/patches",
        burnerVerdicts: "rank-id-fix — CONFIRMED",
        blockedAngles: "(none)",
        probeId: "20260729T021500Z-a1b2",
    };
    assertVarCoverage("buildSynthesizePrompt", chefSynthesizePrompt, synthesizeVars);
    const synthesizePrompt = buildSynthesizePrompt({
        findingsPath: synthesizeVars.findingsPath,
        briefPath: synthesizeVars.briefPath,
        anglesPath: synthesizeVars.anglesPath,
        findingsDir: synthesizeVars.findingsDir,
        patchesDir: synthesizeVars.patchesDir,
        burnerVerdicts: synthesizeVars.burnerVerdicts,
        blockedAngles: synthesizeVars.blockedAngles,
        probeId: synthesizeVars.probeId,
    });
    assertNoUnresolvedPlaceholders(synthesizePrompt, "buildSynthesizePrompt");
}
runProbePromptsSelfcheck();
//# sourceMappingURL=probe-prompts.selfcheck.js.map