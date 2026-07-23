import type { TasterRunner } from "../agents/provider.js";
import { RecoverableSessionError } from "../agents/errors.js";
import { buildTasterCoursePrompt } from "../prompts/prompts.js";
import {
  type Course,
  type CourseContext,
  type CourseResult,
} from "./course.js";
import { parseTasteVerdict } from "./taster-verdict.js";

function defaultTasterLabel(brief: string): string {
  const trimmed = brief.trim();
  if (trimmed.length <= 48) {
    return `taster: ${trimmed}`;
  }
  return `taster: ${trimmed.slice(0, 45)}…`;
}

export class TasterCourse implements Course {
  readonly kind = "taster";
  readonly label: string;

  constructor(
    private readonly brief: string,
    label: string | undefined,
    private readonly runTaster: TasterRunner,
  ) {
    this.label = label?.trim() ? label.trim() : defaultTasterLabel(brief);
  }

  async execute(ctx: CourseContext): Promise<CourseResult> {
    const prompt = buildTasterCoursePrompt(this.brief, ctx.cwd);
    let output: string;
    try {
      output = await this.runTaster(prompt);
    } catch (err) {
      if (err instanceof RecoverableSessionError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        pass: false,
        exitCode: 1,
        evidence: message,
        stdout: "",
        stderr: message,
      };
    }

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
