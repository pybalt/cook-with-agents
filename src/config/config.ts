import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertKitchenDirContained } from "../kitchen/state.js";
import type { GrillCommand, GrillConfig, GrillRunOptions, ModelConfig } from "../types/types.js";

interface FileConfig {
  chef?: ModelConfig;
  cook?: ModelConfig;
  cwd?: string;
  kitchenDir?: string;
  testCommand?: string;
  testCommands?: string[];
  maxIterations?: number;
  maxFixAttemptsPerSlice?: number;
  maxParallelSteps?: number;
  maxTransportRetries?: number;
  persistExecutorSession?: boolean;
  sessionTtlDays?: number;
  maxSessions?: number;
  provider?: string;
}

function parseMaxParallelSteps(value: unknown, source: string): number {
  if (value === undefined) return 4;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxParallelSteps must be an integer >= 1`);
  }
  if (value < 1) {
    throw new Error(`${source} maxParallelSteps must be an integer >= 1`);
  }
  return value;
}

function parseMaxTransportRetries(value: unknown, source: string): number {
  if (value === undefined) return 3;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxTransportRetries must be an integer >= 0`);
  }
  if (value < 0) {
    throw new Error(`${source} maxTransportRetries must be an integer >= 0`);
  }
  return value;
}

function parseProviderId(value: unknown): GrillConfig["provider"] {
  if (value === undefined) return undefined;
  if (value === "cursor") return "cursor";
  if (typeof value === "string") {
    throw new Error(`Unknown agent provider "${value}"; only "cursor" is available`);
  }
  throw new Error('Invalid agent provider value; expected "cursor"');
}

function parseModelArg(value: string): ModelConfig {
  const [id, ...paramParts] = value.split(":");
  if (paramParts.length === 0) {
    return { id };
  }
  const params = paramParts.map((part) => {
    const eq = part.indexOf("=");
    if (eq === -1) {
      throw new Error(`Invalid model param "${part}". Use name=value`);
    }
    return { id: part.slice(0, eq), value: part.slice(eq + 1) };
  });
  return { id, params };
}

function loadFileConfig(cwd: string): FileConfig {
  const candidates = [
    resolve(cwd, "cook.config.json"),
    resolve(cwd, ".cook.config.json"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    return JSON.parse(readFileSync(path, "utf8")) as FileConfig;
  }
  return {};
}

export function parseArgs(argv: string[]): {
  command: GrillCommand;
  spec: string;
  cwd: string;
  chef?: ModelConfig;
  cook?: ModelConfig;
  testCommands: string[];
  maxIterations?: number;
  maxParallelSteps?: number;
  resume: boolean;
  resumeSessionId?: string;
  dishId?: string;
  force: boolean;
  dryRun: boolean;
  help: boolean;
} {
  let command: GrillCommand = "run";
  let spec = "";
  let cwd = process.cwd();
  let chef: ModelConfig | undefined;
  let cook: ModelConfig | undefined;
  let testCommands: string[] = [];
  let maxIterations: number | undefined;
  let maxParallelSteps: number | undefined;
  let resume = false;
  let resumeSessionId: string | undefined;
  let dishId: string | undefined;
  let force = false;
  let dryRun = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--help":
      case "-h":
        help = true;
        break;
      case "--chef":
      case "-H":
        chef = parseModelArg(argv[++i] ?? "");
        break;
      case "--cook":
      case "-c":
        cook = parseModelArg(argv[++i] ?? "");
        break;
      case "--cwd":
        cwd = resolve(argv[++i] ?? cwd);
        break;
      case "--test":
      case "-t": {
        const parts: string[] = [];
        while (i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) {
          parts.push(argv[++i]!);
        }
        if (parts.length === 0) {
          throw new Error("--test requires a command");
        }
        testCommands.push(parts.join(" "));
        break;
      }
      case "--max-iterations":
        maxIterations = Number(argv[++i]);
        break;
      case "--max-parallel-steps":
        maxParallelSteps = Number(argv[++i]);
        break;
      case "--resume":
      case "-r":
        resume = true;
        if (i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) {
          resumeSessionId = argv[++i];
        }
        break;
      case "--force":
        force = true;
        break;
      case "--dry-run":
        dryRun = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown flag: ${arg}`);
        }
        if (
          command === "run" &&
          (arg === "dishes" ||
            arg === "sessions" ||
            arg === "status" ||
            arg === "wait" ||
            arg === "integrate")
        ) {
          command = arg === "sessions" ? "dishes" : arg;
          if (
            (arg === "wait" || arg === "integrate") &&
            i + 1 < argv.length &&
            !argv[i + 1]!.startsWith("-")
          ) {
            dishId = argv[++i];
          }
          break;
        }
        spec = spec ? `${spec} ${arg}` : arg;
    }
  }

  return {
    command,
    spec,
    cwd,
    chef,
    cook,
    testCommands,
    maxIterations,
    maxParallelSteps,
    resume,
    resumeSessionId,
    dishId,
    force,
    dryRun,
    help,
  };
}

export function parseTestCommandArgv(command: string): string[] {
  if (command.includes("\0")) {
    throw new Error("testCommand must not contain a NUL byte");
  }

  const trimmed = command.trim();
  if (!trimmed) {
    throw new Error("testCommand must not be empty");
  }

  const argv: string[] = [];
  let i = 0;

  while (i < command.length) {
    while (i < command.length && /\s/.test(command[i]!)) i++;
    if (i >= command.length) break;

    let token = "";
    const ch = command[i]!;

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < command.length && command[i] !== quote) {
        token += command[i]!;
        i++;
      }
      if (i >= command.length) {
        throw new Error("Unclosed quote in testCommand");
      }
      i++;
    } else {
      while (i < command.length && !/\s/.test(command[i]!)) {
        if (command[i] === "\\" && i + 1 < command.length) {
          i++;
        }
        token += command[i]!;
        i++;
      }
    }

    if (token.length > 0) {
      argv.push(token);
    }
  }

  if (argv.length === 0) {
    throw new Error("testCommand must include at least one argument");
  }

  return argv;
}

export function resolveTestCommands(input: {
  cliTestCommands?: string[];
  fileTestCommand?: string;
  fileTestCommands?: string[];
}): string[] {
  if (input.cliTestCommands && input.cliTestCommands.length > 0) {
    return input.cliTestCommands;
  }
  if (input.fileTestCommands && input.fileTestCommands.length > 0) {
    return input.fileTestCommands;
  }
  return [input.fileTestCommand ?? "npm test"];
}

export function validateTestCommands(testCommands: string[]): void {
  for (const command of testCommands) {
    parseTestCommandArgv(command);
  }
}

export function loadConfig(argv: string[]): GrillRunOptions & { help: boolean } {
  const parsed = parseArgs(argv);
  const fileConfig = loadFileConfig(parsed.cwd);
  const kitchenDir = fileConfig.kitchenDir ?? ".kitchen";
  assertKitchenDirContained(parsed.cwd, kitchenDir);

  if (parsed.help) {
    return {
      ...defaultConfig(process.cwd()),
      command: "run",
      resume: true,
      force: false,
      dryRun: false,
      help: true,
      spec: "",
    };
  }

  if (parsed.command === "dishes" || parsed.command === "status") {
    return {
      ...defaultConfig(parsed.cwd),
      command: parsed.command,
      cwd: parsed.cwd,
      kitchenDir,
      resume: false,
      force: false,
      dryRun: false,
      help: false,
      spec: "",
      apiKey: "",
    };
  }

  if (parsed.command === "wait" || parsed.command === "integrate") {
    return {
      ...defaultConfig(parsed.cwd),
      command: parsed.command,
      cwd: parsed.cwd,
      kitchenDir,
      dishId: parsed.dishId,
      resume: false,
      force: false,
      dryRun: false,
      help: false,
      spec: "",
      apiKey: "",
    };
  }

  const apiKey = process.env.CURSOR_API_KEY;
  if (!apiKey) {
    throw new Error("CURSOR_API_KEY is required");
  }

  const chef =
    parsed.chef ??
    fileConfig.chef ??
    { id: "grok-4.5" };

  const cook =
    parsed.cook ??
    fileConfig.cook ??
    {
      id: "composer-2.5",
      params: [{ id: "fast", value: "false" }],
    };

  const testCommands = resolveTestCommands({
    cliTestCommands: parsed.testCommands.length > 0 ? parsed.testCommands : undefined,
    fileTestCommand: fileConfig.testCommand,
    fileTestCommands: fileConfig.testCommands,
  });
  validateTestCommands(testCommands);
  const testCommand = testCommands[0]!;
  const provider = parseProviderId(fileConfig.provider);
  const resolvedMaxParallelSteps = parseMaxParallelSteps(
    parsed.maxParallelSteps ?? fileConfig.maxParallelSteps,
    parsed.maxParallelSteps !== undefined ? "--max-parallel-steps" : "config",
  );
  const resolvedMaxTransportRetries = parseMaxTransportRetries(
    fileConfig.maxTransportRetries,
    "config",
  );

  return {
    command: "run",
    chef,
    cook,
    cwd: parsed.cwd,
    kitchenDir,
    testCommand,
    testCommands,
    maxIterations: parsed.maxIterations ?? fileConfig.maxIterations ?? 30,
    maxFixAttemptsPerSlice:
      fileConfig.maxFixAttemptsPerSlice ?? 5,
    maxParallelSteps: resolvedMaxParallelSteps,
    maxTransportRetries: resolvedMaxTransportRetries,
    persistExecutorSession: fileConfig.persistExecutorSession ?? true,
    sessionTtlDays: fileConfig.sessionTtlDays ?? 15,
    maxSessions: fileConfig.maxSessions ?? 20,
    apiKey,
    provider,
    resume: parsed.resume,
    resumeSessionId: parsed.resumeSessionId,
    force: parsed.force,
    dryRun: parsed.dryRun,
    help: false,
    spec: parsed.spec,
  };
}

function defaultConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "grok-4.5" },
    cook: {
      id: "composer-2.5",
      params: [{ id: "fast", value: "false" }],
    },
    cwd,
    kitchenDir: ".kitchen",
    testCommand: "npm test",
    testCommands: ["npm test"],
    maxIterations: 30,
    maxFixAttemptsPerSlice: 5,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 20,
    apiKey: "",
  };
}

export function getHelpText(): string {
  return `cook-with-agents — pluggable chef/cook agent loop (shipped provider: cursor)

Usage:
  cook "<spec>" [options]
  cook --resume [dishId] [options]
  cook dishes [options]
  cook status [options]
  cook wait [dishId] [options]
  cook integrate [dishId] [options]

Options:
  -H, --chef <id[:param=value]>          Planner/reviewer model (default: grok-4.5)
  -c, --cook <id[:param=value]>         Implementer/fixer model (default: composer-2.5:fast=false)
  -t, --test <command...>                Plating command (repeatable; order preserved).
                                         Each --test collects argv tokens until the next
                                         flag. Tokenized without a shell, spawned with
                                         shell: false. Not a full shell — no &&, pipes,
                                         redirects, or env prefixes (e.g. FOO=bar cmd).
                                         Examples: --test npm run typecheck
                                         --test npm run typecheck --test npm test
      --cwd <path>                       Target repo root (default: cwd)
      --max-iterations <n>               Loop cap (default: 30)
      --max-parallel-steps <n>           Max Steps per rank (default: 4)
  -r, --resume [dishId]                  Resume .kitchen/CURRENT, or set CURRENT to
                                         dishId then resume (id must be safe and exist)
      --force                            With --resume on a failed dish, restart the
                                         failed step (plan + implement). Without --force,
                                         failed dishes exit non-zero with the last REVIEW /
                                         BLOCKED / max-fix reason.
      --dry-run                          Chef plans only (writes PLAN), prints PLAN path,
                                         exits 0 — no cook, plating, or review/fix loop
  -h, --help

Plating commands (--test / config testCommand / testCommands):
  Commands are argv token lists, not shell scripts. cook spawns them with shell: false.
  Do not use shell syntax: &&, |, >, <, redirects, or env-var prefixes.
  Repeat --test to run multiple plating courses in order (stop on first failure).
  CLI --test flags override config testCommands when any --test is passed; otherwise
  config testCommands (or lone testCommand) applies; default is npm test.
  Multi-word commands need no shell quotes when passed through npm run cook --, e.g.
  npm run cook -- "spec" --test npm run typecheck --test npm test

Windows:
  npm and .cmd shims may fail direct spawn; cook retries via cmd /c <command> <args...>.
  That recovery path is still not a full shell language — same argv rules apply.

Resume:
  --resume continues from the saved phase in session.json when safe:
    plan / implement  → plan then implement for the current step
    test / review / fix → continue the plating/review/fix loop without re-implementing
    done              → print that the dish is complete and exit 0 (no agents)
    failed            → print why and exit non-zero unless --force is passed

Dishes:
  cook dishes        List dishes on the rail under .kitchen/dishes/ (id, mtime, phase,
                     lastVerdict); marks CURRENT
  cook status        Summary of the CURRENT dish (phase, sliceIndex, paths); exits
                     non-zero if no CURRENT dish
  cook wait [dishId] Block until a dish settles, then print its Service summary
                     (not yet implemented)
  cook integrate [dishId]
                     Merge a finished dish parent worktree into the original checkout
                     (not yet implemented)

Process lock:
  Only one cook process may write kitchen state. An exclusive lock on
  .kitchen/kitchen.lock (under --cwd) is held for the run; another live cook exits
  non-zero (message includes holder pid). Stale locks from dead PIDs are reclaimed
  on the next run.

Environment:
  CURSOR_API_KEY                         Required for cook runs (not dishes/status).
                                         Set in the environment; never commit this value.

Agent providers:
  Agent backends are pluggable via optional config key provider (default: cursor).
  Only "cursor" is available today. No extra API keys are required beyond CURSOR_API_KEY.

Dishes live under .kitchen/dishes/<id>/ (SPEC.md, PLAN.md, REVIEW.md, session.json,
run.log). On each run, prune deletes dishes older than sessionTtlDays (default 15) and
then oldest dishes beyond maxSessions (default 20). The active/resumed dish is never
pruned.

Config file (optional): cook.config.json or .cook.config.json in --cwd
  Keys: chef, cook, provider (default cursor), kitchenDir (default .kitchen), testCommand,
  testCommands, maxIterations, maxFixAttemptsPerSlice, maxParallelSteps (default 4),
  persistExecutorSession, sessionTtlDays, maxSessions
  testCommand / testCommands use the same argv tokenization and shell: false spawn rules
  as --test. Do not store API keys in config files; use CURSOR_API_KEY instead.

Examples:
  cook "Add JWT auth middleware" -H grok-4.5 -c composer-2.5:fast=false
  cook "Scope the next step" --dry-run
  cook --resume
  cook --resume 20260101T000000Z-aaaa
  cook dishes
  cook status
  cook wait
  cook integrate
  cook "Finish checkout flow" --resume --cwd ./my-app
  cook "spec" --test npm run typecheck --test npm test
`;
}

export function printHelp(): void {
  console.log(getHelpText());
}
