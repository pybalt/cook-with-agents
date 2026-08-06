import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertKitchenDirContained } from "../kitchen/state.js";
import type {
  AcceptKind,
  AcceptMergeScope,
  GrillCommand,
  GrillConfig,
  GrillRunOptions,
  ImmutableRunGates,
  ModelConfig,
  PlatingCourseSpec,
} from "../types/types.js";

function parseAllowDisplaySleepFromEnv(): boolean {
  const raw = process.env.COOK_ALLOW_DISPLAY_SLEEP;
  if (raw === undefined || raw === "") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function resolveAllowDisplaySleep(parsedFlag: boolean): boolean {
  return parsedFlag || parseAllowDisplaySleepFromEnv();
}

interface FileConfig {
  chef?: ModelConfig;
  cook?: ModelConfig;
  taster?: ModelConfig;
  forager?: ModelConfig;
  cwd?: string;
  kitchenDir?: string;
  testCommand?: string;
  testCommands?: string[];
  platingCourses?: unknown[];
  maxIterations?: number;
  maxFixAttemptsPerSlice?: number;
  maxParallelSteps?: number;
  maxParallelForagers?: number;
  maxBurners?: number;
  maxBurnerIterations?: number;
  maxTransportRetries?: number;
  maxSupervisorRestartsWithoutProgress?: number;
  maxSupervisorRestartsWithoutPlanProgress?: number;
  supervisorBackoffMaxMs?: number;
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

function parseMaxSupervisorRestartsWithoutProgress(value: unknown, source: string): number {
  if (value === undefined) return 5;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxSupervisorRestartsWithoutProgress must be an integer >= 0`);
  }
  if (value < 0) {
    throw new Error(`${source} maxSupervisorRestartsWithoutProgress must be an integer >= 0`);
  }
  return value;
}

function parseMaxSupervisorRestartsWithoutPlanProgress(value: unknown, source: string): number {
  if (value === undefined) return 10;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxSupervisorRestartsWithoutPlanProgress must be an integer >= 0`);
  }
  if (value < 0) {
    throw new Error(`${source} maxSupervisorRestartsWithoutPlanProgress must be an integer >= 0`);
  }
  return value;
}

function parseMaxParallelForagers(value: unknown, source: string): number {
  if (value === undefined) return 4;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxParallelForagers must be an integer >= 1`);
  }
  if (value < 1) {
    throw new Error(`${source} maxParallelForagers must be an integer >= 1`);
  }
  return value;
}

function parseMaxBurners(value: unknown, source: string): number {
  if (value === undefined) return 2;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxBurners must be an integer >= 0`);
  }
  if (value < 0) {
    throw new Error(`${source} maxBurners must be an integer >= 0`);
  }
  return value;
}

function parseSupervisorBackoffMaxMs(value: unknown, source: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} supervisorBackoffMaxMs must be an integer > 0`);
  }
  if (value <= 0) {
    throw new Error(`${source} supervisorBackoffMaxMs must be an integer > 0`);
  }
  return value;
}

function parseMaxBurnerIterations(value: unknown, source: string): number {
  if (value === undefined) return 5;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${source} maxBurnerIterations must be an integer >= 1`);
  }
  if (value < 1) {
    throw new Error(`${source} maxBurnerIterations must be an integer >= 1`);
  }
  return value;
}

function parseMaxIterations(value: unknown, source: string): number {
  if (value === undefined) return 30;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${source} maxIterations must be an integer >= 1`);
  }
  return value;
}

function parseMaxFixAttemptsPerSlice(value: unknown, source: string): number {
  if (value === undefined) return 5;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${source} maxFixAttemptsPerSlice must be an integer >= 1`);
  }
  return value;
}

function parseSessionTtlDays(value: unknown, source: string): number {
  if (value === undefined) return 15;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${source} sessionTtlDays must be an integer >= 1`);
  }
  return value;
}

function parseMaxSessions(value: unknown, source: string): number {
  if (value === undefined) return 20;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${source} maxSessions must be an integer >= 1`);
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
  if (!id || !id.trim()) {
    throw new Error("Model id must not be empty (check --chef/--cook/--forager values)");
  }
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
  specFile?: string;
  cwd: string;
  chef?: ModelConfig;
  cook?: ModelConfig;
  forager?: ModelConfig;
  testCommands: string[];
  maxIterations?: number;
  maxParallelSteps?: number;
  maxForagers?: number;
  maxBurners?: number;
  briefFile?: string;
  resume: boolean;
  resumeSessionId?: string;
  dishId?: string;
  takeoverStale: boolean;
  statusKind?: "dish" | "probe";
  force: boolean;
  dryRun: boolean;
  uiPort?: number;
  uiOpen: boolean;
  allowDisplaySleep: boolean;
  acceptKind?: AcceptKind;
  acceptScope?: AcceptMergeScope;
  acceptStepId?: string;
  acceptVerdict?: string;
  help: boolean;
} {
  let command: GrillCommand = "run";
  let spec = "";
  let specFile: string | undefined;
  let cwd = process.cwd();
  let chef: ModelConfig | undefined;
  let cook: ModelConfig | undefined;
  let forager: ModelConfig | undefined;
  let testCommands: string[] = [];
  let maxIterations: number | undefined;
  let maxParallelSteps: number | undefined;
  let maxForagers: number | undefined;
  let maxBurners: number | undefined;
  let briefFile: string | undefined;
  let resume = false;
  let resumeSessionId: string | undefined;
  let dishId: string | undefined;
  let takeoverStale = false;
  let statusKind: "dish" | "probe" | undefined;
  let force = false;
  let dryRun = false;
  let uiPort: number | undefined;
  let uiOpen = true;
  let allowDisplaySleep = false;
  let acceptKind: AcceptKind | undefined;
  let acceptScope: AcceptMergeScope | undefined;
  let acceptStepId: string | undefined;
  let acceptVerdict: string | undefined;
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
      case "--forager":
      case "-f":
        forager = parseModelArg(argv[++i] ?? "");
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
      case "--max-iterations": {
        const value = Number(argv[++i]);
        if (!Number.isInteger(value) || value < 1) {
          throw new Error("--max-iterations must be an integer >= 1");
        }
        maxIterations = value;
        break;
      }
      case "--max-parallel-steps":
        maxParallelSteps = Number(argv[++i]);
        break;
      case "--max-foragers":
        maxForagers = Number(argv[++i]);
        break;
      case "--max-burners":
        maxBurners = Number(argv[++i]);
        break;
      case "--brief-file": {
        const value = argv[++i];
        if (!value) {
          throw new Error("--brief-file requires a path");
        }
        briefFile = value;
        break;
      }
      case "--dish":
        if (statusKind === "probe") {
          throw new Error("status accepts --dish or --probe, not both");
        }
        if (i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) {
          dishId = argv[++i];
        }
        statusKind = "dish";
        break;
      case "--probe":
        if (statusKind === "dish") {
          throw new Error("status accepts --dish or --probe, not both");
        }
        statusKind = "probe";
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
      case "--spec-file": {
        const value = argv[++i];
        if (!value || value.startsWith("-")) {
          throw new Error("--spec-file requires a path");
        }
        specFile = value;
        break;
      }
      case "--dry-run":
        dryRun = true;
        break;
      case "--port": {
        const value = Number(argv[++i]);
        if (!Number.isInteger(value) || value < 1 || value > 65535) {
          throw new Error("--port must be an integer between 1 and 65535");
        }
        uiPort = value;
        break;
      }
      case "--no-open":
        uiOpen = false;
        break;
      case "--allow-display-sleep":
        allowDisplaySleep = true;
        break;
      case "--takeover-stale":
        takeoverStale = true;
        break;
      case "--scope":
      case "--step":
      case "--verdict": {
        if (command !== "accept") {
          throw new Error(`Unknown flag: ${arg}`);
        }
        const value = argv[++i];
        if (arg === "--scope") {
          if (value !== "child" && value !== "parent") {
            throw new Error("--scope must be child or parent");
          }
          acceptScope = value;
        } else if (arg === "--step") {
          if (!value || value.startsWith("-")) {
            throw new Error("--step requires a step id");
          }
          acceptStepId = value;
        } else {
          if (!value || value.startsWith("-")) {
            throw new Error("--verdict requires a value");
          }
          acceptVerdict = value;
        }
        break;
      }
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
            arg === "integrate" ||
            arg === "investigate" ||
            arg === "probes" ||
            arg === "ui" ||
            arg === "accept")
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
        if (
          (command === "wait" || command === "integrate") &&
          dishId === undefined
        ) {
          dishId = arg;
          break;
        }
        if (command === "accept") {
          if (arg === "merge" || arg === "review") {
            if (acceptKind !== undefined) {
              throw new Error(`cook accept: unexpected argument "${arg}"`);
            }
            acceptKind = arg;
            break;
          }
          if (dishId === undefined) {
            dishId = arg;
            break;
          }
          throw new Error(`cook accept: unexpected argument "${arg}"`);
        }
        if (
          command === "dishes" ||
          command === "probes" ||
          command === "status" ||
          command === "ui"
        ) {
          throw new Error(`cook ${command}: unexpected argument "${arg}"`);
        }
        spec = spec ? `${spec} ${arg}` : arg;
    }
  }

  return {
    command,
    spec,
    specFile,
    cwd,
    chef,
    cook,
    forager,
    testCommands,
    maxIterations,
    maxParallelSteps,
    maxForagers,
    maxBurners,
    briefFile,
    resume,
    resumeSessionId,
    dishId,
    takeoverStale,
    statusKind,
    force,
    dryRun,
    uiPort,
    uiOpen,
    allowDisplaySleep,
    acceptKind,
    acceptScope,
    acceptStepId,
    acceptVerdict,
    help,
  };
}

export function resolveCookSpec(input: {
  positionalSpec?: string;
  specFile?: string;
}): string {
  const positional = input.positionalSpec?.trim() ?? "";
  const specFile = input.specFile?.trim() ?? "";
  if (positional && specFile) {
    throw new Error("cook accepts a positional spec or --spec-file, not both");
  }
  if (!positional && !specFile) {
    return "";
  }
  if (specFile) {
    if (!existsSync(specFile)) {
      throw new Error(`--spec-file not found: ${specFile}`);
    }
    const contents = readFileSync(specFile, "utf8");
    if (!contents.trim()) {
      throw new Error(`--spec-file is empty: ${specFile}`);
    }
    return contents;
  }
  return positional;
}

export function resolveInvestigateBrief(input: {
  positionalBrief?: string;
  briefFile?: string;
}): string {
  const positional = input.positionalBrief?.trim() ?? "";
  const briefFile = input.briefFile?.trim() ?? "";
  if (positional && briefFile) {
    throw new Error("investigate accepts a positional brief or --brief-file, not both");
  }
  if (!positional && !briefFile) {
    throw new Error("investigate requires a positional brief or --brief-file");
  }
  if (briefFile) {
    if (!existsSync(briefFile)) {
      throw new Error(`--brief-file not found: ${briefFile}`);
    }
    const contents = readFileSync(briefFile, "utf8");
    if (!contents.trim()) {
      throw new Error(`--brief-file is empty: ${briefFile}`);
    }
    return contents;
  }
  return positional;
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

    if (ch === "'") {
      i++;
      while (i < command.length && command[i] !== "'") {
        token += command[i]!;
        i++;
      }
      if (i >= command.length) {
        throw new Error("Unclosed quote in testCommand");
      }
      i++;
    } else if (ch === '"') {
      i++;
      while (i < command.length && command[i] !== '"') {
        if (
          command[i] === "\\" &&
          i + 1 < command.length &&
          (command[i + 1] === '"' || command[i + 1] === "\\")
        ) {
          token += command[i + 1]!;
          i += 2;
          continue;
        }
        token += command[i]!;
        i++;
      }
      if (i >= command.length) {
        throw new Error("Unclosed quote in testCommand");
      }
      i++;
    } else {
      while (i < command.length && !/\s/.test(command[i]!)) {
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

function resolveInvestigateTestCommands(input: {
  cliTestCommands: string[];
  fileTestCommand?: string;
  fileTestCommands?: string[];
  filePlatingCourses?: PlatingCourseSpec[];
}): string[] {
  if (input.cliTestCommands.length > 0) {
    return input.cliTestCommands;
  }
  if (input.fileTestCommands && input.fileTestCommands.length > 0) {
    return input.fileTestCommands;
  }
  if (input.fileTestCommand) {
    return [input.fileTestCommand];
  }
  if (input.filePlatingCourses) {
    return input.filePlatingCourses
      .filter(
        (course): course is Extract<PlatingCourseSpec, { kind: "command" }> =>
          course.kind === "command",
      )
      .map((course) => course.command);
  }
  return [];
}

function mapTestCommandsToPlatingCourses(testCommands: string[]): PlatingCourseSpec[] {
  return testCommands.map((command) => ({ kind: "command", command }));
}

function parsePlatingCourseSpec(raw: unknown, index: number): PlatingCourseSpec {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`platingCourses[${index}] must be an object`);
  }
  const entry = raw as Record<string, unknown>;
  const kind = entry.kind;
  if (kind === "command") {
    if (typeof entry.command !== "string" || !entry.command.trim()) {
      throw new Error(`platingCourses[${index}] command course requires non-empty command`);
    }
    parseTestCommandArgv(entry.command);
    return { kind: "command", command: entry.command };
  }
  if (kind === "taster") {
    if (typeof entry.brief !== "string" || !entry.brief.trim()) {
      throw new Error(`platingCourses[${index}] taster course requires non-empty brief`);
    }
    const label =
      typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
    return { kind: "taster", brief: entry.brief.trim(), label };
  }
  throw new Error(
    `platingCourses[${index}] unknown kind ${JSON.stringify(kind)}; expected "command" or "taster"`,
  );
}

function parseFilePlatingCourses(value: unknown): PlatingCourseSpec[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("platingCourses must be a non-empty array when present");
  }
  return value.map((entry, index) => parsePlatingCourseSpec(entry, index));
}

export function applyCliTestCommandsToPlatingCourses(
  platingCourses: PlatingCourseSpec[],
  cliTestCommands: string[],
): PlatingCourseSpec[] {
  const cliCommands = cliTestCommands.map((command) => ({ kind: "command" as const, command }));
  const result: PlatingCourseSpec[] = [];
  let cliIndex = 0;

  for (const course of platingCourses) {
    if (course.kind === "taster") {
      result.push(course);
      continue;
    }
    if (cliIndex < cliCommands.length) {
      result.push(cliCommands[cliIndex]!);
      cliIndex += 1;
    }
  }

  while (cliIndex < cliCommands.length) {
    result.push(cliCommands[cliIndex]!);
    cliIndex += 1;
  }

  return result;
}

export function deriveTestCommandsFromPlatingCourses(
  platingCourses: readonly PlatingCourseSpec[],
): string[] {
  const commands = platingCourses
    .filter((course): course is Extract<PlatingCourseSpec, { kind: "command" }> => course.kind === "command")
    .map((course) => course.command);
  return commands.length > 0 ? commands : ["npm test"];
}

export function resolvePlatingCourses(input: {
  cliTestCommands?: string[];
  filePlatingCourses?: PlatingCourseSpec[];
  fileTestCommand?: string;
  fileTestCommands?: string[];
}): PlatingCourseSpec[] {
  const base =
    input.filePlatingCourses ??
    mapTestCommandsToPlatingCourses(
      resolveTestCommands({
        fileTestCommand: input.fileTestCommand,
        fileTestCommands: input.fileTestCommands,
      }),
    );

  if (input.cliTestCommands && input.cliTestCommands.length > 0) {
    return applyCliTestCommandsToPlatingCourses(base, input.cliTestCommands);
  }

  return base;
}

export function validatePlatingCourses(platingCourses: PlatingCourseSpec[]): void {
  for (const course of platingCourses) {
    if (course.kind === "command") {
      parseTestCommandArgv(course.command);
      continue;
    }
    if (!course.brief.trim()) {
      throw new Error("taster course brief must not be empty");
    }
  }
}

export function validateTestCommands(testCommands: string[]): void {
  for (const command of testCommands) {
    parseTestCommandArgv(command);
  }
}

export function loadConfig(argv: string[]): GrillRunOptions & { help: boolean } {
  const parsed = parseArgs(argv);

  if (parsed.help) {
    return {
      ...defaultConfig(process.cwd()),
      command: "run",
      resume: true,
      force: false,
      dryRun: false,
      allowDisplaySleep: false,
      help: true,
      spec: "",
    };
  }

  const fileConfig = loadFileConfig(parsed.cwd);
  const kitchenDir = fileConfig.kitchenDir ?? ".kitchen";
  assertKitchenDirContained(parsed.cwd, kitchenDir);

  if (
    parsed.command === "dishes" ||
    parsed.command === "status" ||
    parsed.command === "probes" ||
    parsed.command === "ui"
  ) {
    return {
      ...defaultConfig(parsed.cwd),
      command: parsed.command,
      cwd: parsed.cwd,
      kitchenDir,
      statusKind: parsed.statusKind,
      resume: false,
      force: false,
      dryRun: false,
      help: false,
      spec: "",
      apiKey: "",
      uiPort: parsed.uiPort,
      uiOpen: parsed.uiOpen,
      allowDisplaySleep: resolveAllowDisplaySleep(parsed.allowDisplaySleep),
    };
  }

  if (parsed.command === "accept") {
    if (!parsed.acceptKind) {
      throw new Error("cook accept: expected `merge` or `review`");
    }
    return {
      ...defaultConfig(parsed.cwd),
      command: "accept",
      cwd: parsed.cwd,
      kitchenDir,
      dishId: parsed.dishId,
      acceptKind: parsed.acceptKind,
      acceptScope: parsed.acceptScope,
      acceptStepId: parsed.acceptStepId,
      acceptVerdict: parsed.acceptVerdict,
      resume: false,
      force: false,
      dryRun: false,
      help: false,
      spec: "",
      apiKey: "",
    };
  }

  if (parsed.command === "wait" || parsed.command === "integrate") {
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

    const taster = fileConfig.taster;
    const filePlatingCourses = parseFilePlatingCourses(fileConfig.platingCourses);
    const platingCourses = resolvePlatingCourses({
      cliTestCommands: parsed.testCommands.length > 0 ? parsed.testCommands : undefined,
      filePlatingCourses,
      fileTestCommand: fileConfig.testCommand,
      fileTestCommands: fileConfig.testCommands,
    });
    validatePlatingCourses(platingCourses);
    const testCommands = deriveTestCommandsFromPlatingCourses(platingCourses);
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
    const resolvedMaxSupervisorRestartsWithoutProgress = parseMaxSupervisorRestartsWithoutProgress(
      fileConfig.maxSupervisorRestartsWithoutProgress,
      "config",
    );
    const resolvedMaxSupervisorRestartsWithoutPlanProgress =
      parseMaxSupervisorRestartsWithoutPlanProgress(
        fileConfig.maxSupervisorRestartsWithoutPlanProgress,
        "config",
      );
    const resolvedSupervisorBackoffMaxMs = parseSupervisorBackoffMaxMs(
      fileConfig.supervisorBackoffMaxMs,
      "config",
    );
    return {
      command: parsed.command,
      chef,
      cook,
      taster,
      cwd: parsed.cwd,
      kitchenDir,
      testCommand,
      testCommands,
      platingCourses,
      maxIterations: parsed.maxIterations ?? parseMaxIterations(fileConfig.maxIterations, "config"),
      maxFixAttemptsPerSlice: parseMaxFixAttemptsPerSlice(
        fileConfig.maxFixAttemptsPerSlice,
        "config",
      ),
      maxParallelSteps: resolvedMaxParallelSteps,
      maxTransportRetries: resolvedMaxTransportRetries,
      maxSupervisorRestartsWithoutProgress: resolvedMaxSupervisorRestartsWithoutProgress,
      maxSupervisorRestartsWithoutPlanProgress: resolvedMaxSupervisorRestartsWithoutPlanProgress,
      supervisorBackoffMaxMs: resolvedSupervisorBackoffMaxMs,
      persistExecutorSession: fileConfig.persistExecutorSession ?? true,
      sessionTtlDays: parseSessionTtlDays(fileConfig.sessionTtlDays, "config"),
      maxSessions: parseMaxSessions(fileConfig.maxSessions, "config"),
      apiKey: process.env.CURSOR_API_KEY ?? "",
      provider,
      dishId: parsed.dishId,
      takeoverStale: parsed.takeoverStale,
      resume: false,
      force: false,
      dryRun: false,
      help: false,
      spec: "",
      allowDisplaySleep: resolveAllowDisplaySleep(parsed.allowDisplaySleep),
    };
  }

  if (parsed.command === "investigate") {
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

    const forager = parsed.forager ?? fileConfig.forager ?? cook;
    const resolvedMaxParallelForagers = parseMaxParallelForagers(
      parsed.maxForagers ?? fileConfig.maxParallelForagers,
      parsed.maxForagers !== undefined ? "--max-foragers" : "config",
    );
    const resolvedMaxBurners = parseMaxBurners(
      parsed.maxBurners ?? fileConfig.maxBurners,
      parsed.maxBurners !== undefined ? "--max-burners" : "config",
    );
    const resolvedMaxBurnerIterations = parseMaxBurnerIterations(
      fileConfig.maxBurnerIterations,
      "config",
    );
    const provider = parseProviderId(fileConfig.provider);
    const briefFile =
      parsed.briefFile !== undefined ? resolve(parsed.cwd, parsed.briefFile) : undefined;
    const brief =
      parsed.resume && !parsed.spec.trim() && !briefFile
        ? ""
        : resolveInvestigateBrief({
            positionalBrief: parsed.spec,
            briefFile,
          });

    const filePlatingCourses = parseFilePlatingCourses(fileConfig.platingCourses);
    const testCommands = resolveInvestigateTestCommands({
      cliTestCommands: parsed.testCommands,
      fileTestCommand: fileConfig.testCommand,
      fileTestCommands: fileConfig.testCommands,
      filePlatingCourses,
    });

    return {
      command: "investigate",
      chef,
      cook,
      forager,
      cwd: parsed.cwd,
      kitchenDir,
      testCommand: testCommands[0] ?? "",
      testCommands,
      platingCourses: filePlatingCourses ?? [],
      maxIterations: parsed.maxIterations ?? parseMaxIterations(fileConfig.maxIterations, "config"),
      maxFixAttemptsPerSlice: parseMaxFixAttemptsPerSlice(
        fileConfig.maxFixAttemptsPerSlice,
        "config",
      ),
      maxParallelSteps: parseMaxParallelSteps(
        parsed.maxParallelSteps ?? fileConfig.maxParallelSteps,
        parsed.maxParallelSteps !== undefined ? "--max-parallel-steps" : "config",
      ),
      maxParallelForagers: resolvedMaxParallelForagers,
      maxBurners: resolvedMaxBurners,
      maxBurnerIterations: resolvedMaxBurnerIterations,
      maxTransportRetries: parseMaxTransportRetries(fileConfig.maxTransportRetries, "config"),
      persistExecutorSession: fileConfig.persistExecutorSession ?? true,
      sessionTtlDays: parseSessionTtlDays(fileConfig.sessionTtlDays, "config"),
      maxSessions: parseMaxSessions(fileConfig.maxSessions, "config"),
      apiKey,
      provider,
      resume: parsed.resume,
      probeId: parsed.resumeSessionId,
      briefFile,
      takeoverStale: parsed.takeoverStale,
      force: parsed.force,
      dryRun: parsed.dryRun,
      help: false,
      spec: brief,
      allowDisplaySleep: resolveAllowDisplaySleep(parsed.allowDisplaySleep),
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

  const taster = fileConfig.taster;
  const filePlatingCourses = parseFilePlatingCourses(fileConfig.platingCourses);
  const platingCourses = resolvePlatingCourses({
    cliTestCommands: parsed.testCommands.length > 0 ? parsed.testCommands : undefined,
    filePlatingCourses,
    fileTestCommand: fileConfig.testCommand,
    fileTestCommands: fileConfig.testCommands,
  });
  validatePlatingCourses(platingCourses);
  const testCommands = deriveTestCommandsFromPlatingCourses(platingCourses);
  validateTestCommands(testCommands);
  const testCommand = testCommands[0]!;
  const provider = parseProviderId(fileConfig.provider);
  const specFile =
    parsed.specFile !== undefined ? resolve(parsed.cwd, parsed.specFile) : undefined;
  const spec =
    parsed.resume && !parsed.spec.trim() && !specFile
      ? ""
      : resolveCookSpec({
          positionalSpec: parsed.spec,
          specFile,
        });
  const resolvedMaxParallelSteps = parseMaxParallelSteps(
    parsed.maxParallelSteps ?? fileConfig.maxParallelSteps,
    parsed.maxParallelSteps !== undefined ? "--max-parallel-steps" : "config",
  );
  const resolvedMaxTransportRetries = parseMaxTransportRetries(
    fileConfig.maxTransportRetries,
    "config",
  );
  const resolvedMaxSupervisorRestartsWithoutProgress = parseMaxSupervisorRestartsWithoutProgress(
    fileConfig.maxSupervisorRestartsWithoutProgress,
    "config",
  );
  const resolvedMaxSupervisorRestartsWithoutPlanProgress =
    parseMaxSupervisorRestartsWithoutPlanProgress(
      fileConfig.maxSupervisorRestartsWithoutPlanProgress,
      "config",
    );
  const resolvedSupervisorBackoffMaxMs = parseSupervisorBackoffMaxMs(
    fileConfig.supervisorBackoffMaxMs,
    "config",
  );

  return {
    command: "run",
    chef,
    cook,
    taster,
    cwd: parsed.cwd,
    kitchenDir,
    testCommand,
    testCommands,
    platingCourses,
    maxIterations: parsed.maxIterations ?? parseMaxIterations(fileConfig.maxIterations, "config"),
    maxFixAttemptsPerSlice: parseMaxFixAttemptsPerSlice(
      fileConfig.maxFixAttemptsPerSlice,
      "config",
    ),
    maxParallelSteps: resolvedMaxParallelSteps,
    maxTransportRetries: resolvedMaxTransportRetries,
    maxSupervisorRestartsWithoutProgress: resolvedMaxSupervisorRestartsWithoutProgress,
    maxSupervisorRestartsWithoutPlanProgress: resolvedMaxSupervisorRestartsWithoutPlanProgress,
    supervisorBackoffMaxMs: resolvedSupervisorBackoffMaxMs,
    persistExecutorSession: fileConfig.persistExecutorSession ?? true,
    sessionTtlDays: parseSessionTtlDays(fileConfig.sessionTtlDays, "config"),
    maxSessions: parseMaxSessions(fileConfig.maxSessions, "config"),
    apiKey,
    provider,
    resume: parsed.resume,
    resumeSessionId: parsed.resumeSessionId,
    takeoverStale: parsed.takeoverStale,
    force: parsed.force,
    dryRun: parsed.dryRun,
    help: false,
    spec,
    allowDisplaySleep: resolveAllowDisplaySleep(parsed.allowDisplaySleep),
  };
}

export function captureImmutableRunGates(config: GrillConfig): ImmutableRunGates {
  return {
    chef: config.chef,
    cook: config.cook,
    taster: config.taster,
    testCommand: config.testCommand,
    testCommands: [...config.testCommands],
    platingCourses: config.platingCourses.map((course) =>
      course.kind === "command"
        ? { kind: "command", command: course.command }
        : { kind: "taster", brief: course.brief, label: course.label },
    ),
    maxParallelSteps: config.maxParallelSteps,
    maxFixAttemptsPerSlice: config.maxFixAttemptsPerSlice,
  };
}

export function applyImmutableRunGates(config: GrillConfig, gates: ImmutableRunGates): GrillConfig {
  return {
    ...config,
    chef: gates.chef,
    cook: gates.cook,
    taster: gates.taster,
    testCommand: gates.testCommand,
    testCommands: [...gates.testCommands],
    platingCourses: gates.platingCourses.map((course) =>
      course.kind === "command"
        ? { kind: "command", command: course.command }
        : { kind: "taster", brief: course.brief, label: course.label },
    ),
    maxParallelSteps: gates.maxParallelSteps,
    maxFixAttemptsPerSlice: gates.maxFixAttemptsPerSlice,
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
    platingCourses: [{ kind: "command", command: "npm test" }],
    maxIterations: 30,
    maxFixAttemptsPerSlice: 5,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    maxSupervisorRestartsWithoutProgress: 5,
    maxSupervisorRestartsWithoutPlanProgress: 10,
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
  cook --spec-file <path> [options]
  cook --resume [dishId] [options]
  cook dishes [options]
  cook status [options]
  cook wait [dishId] [options]
  cook integrate [dishId] [options]
  cook accept merge --scope child|parent [--step <id>] [--dish <id>] [--verdict PASS|FIX|ROLLBACK_RANK]
  cook accept review --verdict PASS|FAIL|DONE [--dish <id>]
  cook investigate "<brief>" [options]
  cook investigate --brief-file <path> [options]
  cook investigate --resume [probeId] [options]
  cook probes [options]
  cook ui [options]

Options:
      --spec-file <path>                 Read the spec from a file (.md or plain text)
                                         instead of passing it inline. Pass a positional
                                         spec or --spec-file, not both.
  -H, --chef <id[:param=value]>          Planner/reviewer model (default: grok-4.5)
  -c, --cook <id[:param=value]>         Implementer/fixer model (default: composer-2.5:fast=false)
  -f, --forager <id[:param=value]>      Forager model for investigate (default: cook model)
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
      --max-foragers <n>                 Max concurrent forager angles (default: 4)
      --max-burners <n>                  Max burner angles per probe (default: 2)
      --brief-file <path>                Read investigate brief from disk (cmd-friendly)
  -r, --resume [dishId]                  Resume .kitchen/CURRENT, or set CURRENT to
                                         dishId then resume (id must be safe and exist)
      --force                            With --resume on a failed dish, restart the
                                         failed step (plan + implement). Without --force,
                                         failed dishes exit non-zero with the last REVIEW /
                                         BLOCKED / max-fix reason.
      --dry-run                          Chef plans only (writes PLAN), prints PLAN path,
                                         exits 0 — no cook, plating, or review/fix loop
      --takeover-stale                   When kitchen.lock v2 shows a live holder PID with a
                                         stale heartbeat, request cooperative shutdown and
                                         reclaim the lock after grace if still hung. Without
                                         this flag, a second cook exits without stealing a live
                                         lock (default: false).
      --dish                           status: show the CURRENT dish summary
      --probe                          status: show the CURRENT_PROBE summary
      --port <n>                       ui: dashboard port (default: 4200)
      --no-open                        ui: do not open the browser automatically
      --allow-display-sleep            allow display sleep; still block system sleep/hibernate
  -h, --help

Plating commands (--test / config testCommand / testCommands):
  Commands are argv token lists, not shell scripts. cook spawns them with shell: false.
  Do not use shell syntax: &&, |, >, <, redirects, or env-var prefixes.
  Backslashes are literal in unquoted tokens (Windows paths pass through as-is, e.g.
  --test C:\\scripts\\run.cmd). Quote paths containing spaces. Inside double quotes,
  \" and \\ are escapes; single quotes are fully literal.
  Repeat --test to run multiple plating courses in order (stop on first failure).
  CLI --test flags override config command courses when any --test is passed and preserve
  config taster courses; otherwise config platingCourses, testCommands (or lone testCommand)
  applies; default is npm test.
  Multi-word commands need no shell quotes when passed through npm run cook --, e.g.
  npm run cook -- "spec" --test npm run typecheck --test npm test

Windows:
  npm and .cmd shims may fail direct spawn; cook retries via cmd.exe /d /s /c with a
  fully quoted command line. That recovery path is still not a full shell language —
  same argv rules apply (backslashes literal unquoted; quote paths with spaces).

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
  cook wait [dishId] Block until a dish settles, resuming non-terminal dishes with
                     transport backoff and a progress circuit breaker, then print its
                     Service summary
  cook integrate [dishId]
                     Merge a finished dish parent worktree into the original checkout
  cook accept merge --scope child --step <id> [--dish <id>] [--verdict PASS|FIX|ROLLBACK_RANK]
                     Chef (or human) records an explicit merge-audit accept signal so the
                     harness can advance even if the agent reply is truncated. Default
                     verdict is PASS. Writes .kitchen/dishes/<id>/accept.json.
  cook accept merge --scope parent [--dish <id>] [--verdict PASS|FIX|ROLLBACK_RANK]
                     Same for the parent wave merge audit.
  cook accept review --verdict PASS|FAIL|DONE [--dish <id>]
                     Explicit post-plating review verdict signal for the harness.

Probes:
  cook investigate "<brief>"
                     Open a read-only probe: chef plans angles, foragers investigate,
                     burners experiment in sandboxes, chef synthesizes FINDINGS.md.
                     Phases: plan-angles → forage → review-burners → synthesize → done.
                     Every probe includes a mandatory web angle; if the chef omits one,
                     the harness injects web-context from the brief.
                     Burner angles require a focal test: pass --test with the command
                     to run (first --test is focal; additional --test values are
                     regression tests). Without --test, burners are not planned.
  cook investigate --brief-file <path>
                     Same as positional brief; use on Windows cmd where $(cat ...) fails.
                     Pass a positional brief or --brief-file, not both.
  cook investigate --resume [probeId] [--force]
                     Resume .kitchen/CURRENT_PROBE, or set CURRENT_PROBE to probeId
                     then resume (id must be safe and exist). Resumes from the saved
                     phase; a done probe prints its findings path and exits 0. A failed
                     probe exits non-zero unless --force is passed. --force on any
                     non-done probe tears down burner sandboxes and replans angles.
  cook probes        List probes under .kitchen/probes/ (id, mtime, phase); marks
                     CURRENT_PROBE
  cook status --probe
                     Summary of the CURRENT probe (phase, paths); exits non-zero if
                     no CURRENT_PROBE. Use --dish to force the dish summary instead.
                     With no flag, status picks the most recently updated of CURRENT
                     and CURRENT_PROBE.

UI:
  cook ui            Serve a local web dashboard (default http://127.0.0.1:4200) that
                     watches the kitchen under --cwd: live agent thoughts and tool
                     calls per chef/cook/taster/forager, the step each cook is on,
                     commits made by every agent, and a kitchen activity feed.
                     Read-only — it never touches dishes, probes, or worktrees.
                     Updates stream over SSE; CURSOR_API_KEY is not required.
                     Long-lived commands (run, investigate, wait, ui) inhibit OS
                     sleep/hibernate and display blanking while the process lives.
      --port <n>     Port for the dashboard server (default: 4200)
      --no-open      Do not open the dashboard in a browser automatically
      --allow-display-sleep
                     Keep system awake but allow the display to blank
                     (also COOK_ALLOW_DISPLAY_SLEEP=1)

Process lock:
  Only one cook process may write kitchen state. An exclusive lock on
  .kitchen/kitchen.lock (under --cwd) is held for the run as kitchen.lock v2 JSON
  (ownerToken, pid, dishId?, cwd, startedAt, heartbeatAt). The holder refreshes
  heartbeat while running and releases on exit. Another live cook exits non-zero
  (message includes holder pid). Dead-PID locks are reclaimed on the next acquire;
  legacy plain-PID files are migrated to v2. A live holder is never stolen solely
  because heartbeat is stale — without --takeover-stale the challenger requests
  cooperative shutdown, waits a short grace, then exits without becoming owner.
  Use --takeover-stale to become owner after cooperative shutdown clears a stale
  hung holder (holder PID exited after grace). A live holder PID after grace is
  never stolen, even with --takeover-stale.
  On Windows a stale-lock takeover force-terminates the holder process (no
  cooperative signal); on POSIX the holder receives SIGTERM with a grace wait.

Environment:
  CURSOR_API_KEY                         Required for cook runs and investigate (not
                                         dishes, probes, or status). Also required for
                                         cook wait when resuming a non-terminal dish.
                                         Set in the environment; never commit this value.
  COOK_ALLOW_DISPLAY_SLEEP               When 1/true/yes, same as --allow-display-sleep.

Agent providers:
  Agent backends are pluggable via optional config key provider (default: cursor).
  Only "cursor" is available today. No extra API keys are required beyond CURSOR_API_KEY.

Dishes live under .kitchen/dishes/<id>/ (SPEC.md, PLAN.md, REVIEW.md, session.json,
run.log). On each run, prune deletes dishes older than sessionTtlDays (default 15) and
then oldest dishes beyond maxSessions (default 20). The active/resumed dish is never
pruned.

Config file (optional): cook.config.json or .cook.config.json in --cwd
  Keys: chef, cook, taster (optional taster model; defaults to cook), forager (defaults to
  cook), provider (default cursor), kitchenDir (default .kitchen), testCommand, testCommands,
  platingCourses, maxIterations, maxFixAttemptsPerSlice, maxParallelSteps (default 4),
  maxParallelForagers (default 4), maxBurners (default 2), maxBurnerIterations (default 5),
  maxTransportRetries (default 3), maxSupervisorRestartsWithoutProgress (default 5;
  0 = never restart — the first non-settled exit stops the wait),
  maxSupervisorRestartsWithoutPlanProgress (default 10; stops a dish that keeps
  iterating without completing a plan step), supervisorBackoffMaxMs (optional cap on
  wait transport backoff), persistExecutorSession, sessionTtlDays, maxSessions
  platingCourses: ordered list of plating courses. Each entry is either
    { "kind": "command", "command": "<argv string>" } or
    { "kind": "taster", "brief": "<verify-only brief>", "label": "<optional log label>" }.
  When platingCourses is absent, testCommand / testCommands map to command courses.
  CLI --test overrides command entries only and keeps config taster entries.
  Non-idempotent external commands need their own idempotency — a crash between command
  effect and checkpoint write cannot be exactly-once.
  testCommand / testCommands use the same argv tokenization and shell: false spawn rules
  as --test. Do not store API keys in config files; use CURSOR_API_KEY instead.

Examples:
  cook "Add JWT auth middleware" -H grok-4.5 -c composer-2.5:fast=false
  cook --spec-file my-spec.md --cwd ./my-app --test npm run typecheck
  cook --spec-file features/auth.md -H grok-4.5
  cook "Scope the next step" --dry-run
  cook --resume
  cook --resume 20260101T000000Z-aaaa
  cook dishes
  cook status
  cook probes
  cook investigate "Why does rank scheduling stall?"
  cook wait
  cook integrate
  cook "Finish checkout flow" --resume --cwd ./my-app
  cook "spec" --test npm run typecheck --test npm test
`;
}

export function printHelp(): void {
  console.log(getHelpText());
}
