import { parseTestCommandArgv } from "../config/config.js";
import type { TestResult } from "../types/types.js";
import {
  type Course,
  type CourseContext,
  type CourseResult,
  testResultToCourseResult,
} from "./course.js";
import { COMMAND_TIMEOUT_MS, spawnCommandSync } from "./spawn-command.js";

export type CommandRunner = (command: string, ctx: CourseContext) => TestResult | Promise<TestResult>;

export function runArgvCommand(cwd: string, testCommand: string): TestResult {
  const argv = parseTestCommandArgv(testCommand);
  const [command, ...args] = argv;

  const result = spawnCommandSync(command!, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024,
  });

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") {
      const message = `command timed out after ${COMMAND_TIMEOUT_MS}ms: ${testCommand}`;
      return {
        exitCode: 124,
        stdout,
        stderr: stderr || message,
        combined: [stdout, stderr, message].filter(Boolean).join("\n"),
      };
    }
    const message = result.error.message;
    return {
      exitCode: 1,
      stdout,
      stderr: stderr || message,
      combined: [stdout, stderr, message].filter(Boolean).join("\n"),
    };
  }

  const exitCode = result.status ?? 1;
  if (exitCode === 0) {
    return { exitCode: 0, stdout, stderr: "", combined: stdout };
  }

  return {
    exitCode,
    stdout,
    stderr,
    combined: [stdout, stderr].filter(Boolean).join("\n"),
  };
}

export class CommandCourse implements Course {
  readonly kind = "command";
  readonly label: string;

  constructor(
    command: string,
    private readonly runCommand?: CommandRunner,
  ) {
    this.label = command;
    this.command = command;
  }

  private readonly command: string;

  async execute(ctx: CourseContext): Promise<CourseResult> {
    const result = this.runCommand
      ? await this.runCommand(this.command, ctx)
      : runArgvCommand(ctx.cwd, this.command);
    return testResultToCourseResult(result);
  }
}
