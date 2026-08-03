import { buildTasterCoursePrompt } from "../prompts/prompts.js";
import { formatTasterLabel } from "./plating-labels.js";
import { parseTasteVerdict } from "./taster-verdict.js";
export class TasterCourse {
    brief;
    runTaster;
    kind = "taster";
    label;
    constructor(brief, label, runTaster) {
        this.brief = brief;
        this.runTaster = runTaster;
        this.label = label?.trim() ? label.trim() : formatTasterLabel(brief);
    }
    async execute(ctx) {
        const prompt = buildTasterCoursePrompt(this.brief, ctx.cwd);
        const output = await this.runTaster(prompt);
        const verdict = parseTasteVerdict(output);
        if (verdict === "PASS") {
            return {
                pass: true,
                exitCode: 0,
                evidence: output,
                stdout: output,
                stderr: "",
            };
        }
        const stderr = verdict === "FAIL"
            ? output
            : "taster response missing required last line TASTE: PASS or TASTE: FAIL";
        return {
            pass: false,
            exitCode: 1,
            evidence: output,
            stdout: "",
            stderr,
        };
    }
}
//# sourceMappingURL=taster-course.js.map