import type { TestResult } from "../types/types.js";

const OUTPUT_TRUNCATE = 2000;

function truncate(text: string): string {
  if (text.length <= OUTPUT_TRUNCATE) return text;
  return `${text.slice(0, OUTPUT_TRUNCATE)}… (truncated, ${text.length} chars total)`;
}

function isTestResult(value: unknown): value is TestResult {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.exitCode === "number" &&
    typeof candidate.stdout === "string" &&
    typeof candidate.stderr === "string" &&
    typeof candidate.combined === "string"
  );
}

export function parseRunTestsChildOutput(stdout: string, stderr: string): TestResult {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {
      exitCode: 1,
      stdout: "",
      stderr,
      combined: [stderr, "run-tests-child produced no output"].filter(Boolean).join("\n"),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const parts = [
      `run-tests-child returned invalid JSON: ${message}`,
      stdout ? `stdout: ${truncate(stdout)}` : "",
      stderr ? `stderr: ${truncate(stderr)}` : "",
    ].filter(Boolean);
    return {
      exitCode: 1,
      stdout,
      stderr,
      combined: parts.join("\n"),
    };
  }

  if (!isTestResult(parsed)) {
    const parts = [
      "run-tests-child returned JSON that is not a TestResult",
      stdout ? `stdout: ${truncate(stdout)}` : "",
      stderr ? `stderr: ${truncate(stderr)}` : "",
    ].filter(Boolean);
    return {
      exitCode: 1,
      stdout,
      stderr,
      combined: parts.join("\n"),
    };
  }

  return parsed;
}
