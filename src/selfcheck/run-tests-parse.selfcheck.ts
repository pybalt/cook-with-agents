import { parseTestCommandArgv } from "../config/config.js";
import { parseRunTestsChildOutput } from "../plating/run-tests-parse.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`run-tests-parse selfcheck failed: ${message}`);
  }
}

function runRunTestsParseSelfcheck(): void {
  const valid = parseRunTestsChildOutput(
    JSON.stringify({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      combined: "ok",
    }),
    "",
  );
  assert(valid.exitCode === 0, "valid JSON should parse to TestResult");
  assert(valid.combined === "ok", "valid JSON should preserve combined");

  const malformed = parseRunTestsChildOutput("{not-json", "child stderr line");
  assert(malformed.exitCode === 1, "malformed JSON should return exitCode 1");
  assert(!malformed.combined.includes("SyntaxError"), "combined should use our message, not throw");
  assert(
    malformed.combined.includes("invalid JSON"),
    "combined should mention invalid JSON",
  );
  assert(
    malformed.combined.includes("stdout:") && malformed.combined.includes("{not-json"),
    "combined should include truncated stdout",
  );
  assert(
    malformed.combined.includes("stderr:") && malformed.combined.includes("child stderr line"),
    "combined should include stderr",
  );

  const wrongShape = parseRunTestsChildOutput('{"exitCode":0}', "");
  assert(wrongShape.exitCode === 1, "wrong shape should return exitCode 1");
  assert(
    wrongShape.combined.includes("not a TestResult"),
    "combined should mention invalid shape",
  );

  const empty = parseRunTestsChildOutput("   \n  ", "only stderr");
  assert(empty.exitCode === 1, "empty stdout should return exitCode 1");
  assert(empty.stdout === "", "empty stdout should clear stdout field");
  assert(empty.stderr === "only stderr", "empty stdout should preserve stderr");
  assert(
    empty.combined.includes("no output"),
    "empty stdout combined should mention no output",
  );
  assert(
    empty.combined.includes("only stderr"),
    "empty stdout combined should include stderr",
  );

  assert(
    JSON.stringify(parseTestCommandArgv(String.raw`C:\scripts\run.cmd`)) ===
      JSON.stringify([String.raw`C:\scripts\run.cmd`]),
    "unquoted Windows path backslashes should tokenize verbatim",
  );
  assert(
    JSON.stringify(parseTestCommandArgv(String.raw`"C:\my dir\run.cmd" /fast`)) ===
      JSON.stringify([String.raw`C:\my dir\run.cmd`, "/fast"]),
    "quoted Windows path should keep spaces in one token",
  );
}

runRunTestsParseSelfcheck();
