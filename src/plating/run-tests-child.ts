import { runArgvCommand } from "./command-course.js";
import type { TestResult } from "../types/types.js";

interface RunTestsPayload {
  cwd: string;
  testCommand: string;
}

function runTestsOnce(payload: RunTestsPayload): TestResult {
  return runArgvCommand(payload.cwd, payload.testCommand);
}

const payload = JSON.parse(process.argv[2] ?? "{}") as RunTestsPayload;
process.stdout.write(JSON.stringify(runTestsOnce(payload)));
