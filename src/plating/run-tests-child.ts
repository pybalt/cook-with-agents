import { parseTestCommandArgv } from "../config/config.js";
import { spawnCommandSync } from "./spawn-command.js";
import type { TestResult } from "../types/types.js";

interface RunTestsPayload {
  cwd: string;
  testCommand: string;
}

function runTestsOnce(payload: RunTestsPayload): TestResult {
  const argv = parseTestCommandArgv(payload.testCommand);
  const [command, ...args] = argv;

  const result = spawnCommandSync(command!, args, {
    cwd: payload.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024,
  });

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";

  if (result.error) {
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

const payload = JSON.parse(process.argv[2] ?? "{}") as RunTestsPayload;
process.stdout.write(JSON.stringify(runTestsOnce(payload)));
