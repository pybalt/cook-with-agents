import type { TasterRunner } from "../agents/provider.js";
import { buildTasterCoursePrompt } from "../prompts/prompts.js";
import {
  type Course,
  type CourseContext,
  type CourseResult,
} from "./course.js";
import { formatTasterLabel } from "./plating-labels.js";
import { parseTasteVerdict } from "./taster-verdict.js";

export class TasterCourse implements Course {
  readonly kind = "taster";
  readonly label: string;

  constructor(
    private readonly brief: string,
    label: string | undefined,
    private readonly runTaster: TasterRunner,
  ) {
    this.label = label?.trim() ? label.trim() : formatTasterLabel(brief);
  }

  async execute(ctx: CourseContext): Promise<CourseResult> {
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

    const stderr =
      verdict === "FAIL"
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
