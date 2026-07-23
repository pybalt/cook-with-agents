import { parseTestCommandArgv } from "../config/config.js";
import { COMMAND_TIMEOUT_MS, spawnCommandSync } from "../plating/spawn-command.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`spawn-command selfcheck failed: ${message}`);
  }
}

function assertThrows(fn: () => void, label: string): void {
  try {
    fn();
    throw new Error(`spawn-command selfcheck failed: expected throw for ${label}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("spawn-command selfcheck failed:")) {
      throw err;
    }
  }
}

function runSpawnCommandSelfcheck(): void {
  assert(COMMAND_TIMEOUT_MS > 0, "COMMAND_TIMEOUT_MS must be positive");

  assert(
    JSON.stringify(parseTestCommandArgv("npm run typecheck")) ===
      JSON.stringify(["npm", "run", "typecheck"]),
    `parseTestCommandArgv: expected ["npm","run","typecheck"], got ${JSON.stringify(parseTestCommandArgv("npm run typecheck"))}`,
  );

  assertThrows(() => parseTestCommandArgv(""), "empty testCommand");
  assertThrows(() => parseTestCommandArgv("   "), "whitespace-only testCommand");
  assertThrows(() => parseTestCommandArgv("npm\0run"), "NUL in testCommand");

  if (process.platform === "win32") {
    const result = spawnCommandSync("npm", ["--version"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
    const code = result.error ? (result.error as NodeJS.ErrnoException).code : undefined;
    assert(
      code !== "ENOENT",
      `spawnCommandSync(npm, --version) should not ENOENT on Windows, got code=${code}`,
    );
    assert(
      result.status === 0 || !result.error,
      `spawnCommandSync(npm, --version) should succeed on Windows, status=${result.status} error=${result.error?.message ?? "none"}`,
    );
  }
}

runSpawnCommandSelfcheck();
