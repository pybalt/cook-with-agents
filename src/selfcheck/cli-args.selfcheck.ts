import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig, parseArgs, resolveTestCommands } from "../config/config.js";
import { LockHeldError } from "../kitchen/lock.js";
import { formatLogLine } from "../kitchen/state.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`cli-args selfcheck failed: ${message}`);
  }
}

function assertRejects(fn: () => void, label: string): void {
  try {
    fn();
    throw new Error(`cli-args selfcheck failed: ${label} should throw`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("cli-args selfcheck failed:")) {
      throw err;
    }
    assert(
      err instanceof Error && err.message.includes("Unknown flag"),
      `${label}: expected Unknown flag error, got ${String(err)}`,
    );
  }
}

function runCliArgsSelfcheck(): void {
  const pkg = JSON.parse(
    readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
  ) as { name?: string; bin?: Record<string, string>; scripts?: Record<string, string> };
  assert(pkg.name === "cook-with-agents", `package name should be cook-with-agents`);
  assert(pkg.bin?.cook === "./dist/cli.js", `bin.cook should point at ./dist/cli.js`);
  assert(typeof pkg.scripts?.cook === "string", `scripts.cook should run the local CLI`);

  const lockPkg = JSON.parse(
    readFileSync(resolve(process.cwd(), "package-lock.json"), "utf8"),
  ) as { name?: string; packages?: { "": { name?: string; bin?: Record<string, string> } } };
  assert(lockPkg.name === "cook-with-agents", `package-lock name should be cook-with-agents`);
  assert(
    lockPkg.packages?.[""]?.bin?.cook === "dist/cli.js",
    `package-lock bin.cook should point at dist/cli.js`,
  );
  assert(!lockPkg.packages?.[""]?.bin?.grill, `package-lock should not define grill bin`);

  const chefCook = parseArgs([
    "spec",
    "--chef",
    "grok-4.5",
    "--cook",
    "composer-2.5:fast=false",
  ]);
  assert(chefCook.chef?.id === "grok-4.5", "--chef should set chef model");
  assert(chefCook.cook?.id === "composer-2.5", "--cook should set cook model");

  const shortFlags = parseArgs(["spec", "-H", "grok-4.5", "-c", "composer-2.5"]);
  assert(shortFlags.chef?.id === "grok-4.5", "-H should set chef model");
  assert(shortFlags.cook?.id === "composer-2.5", "-c should set cook model");

  assertRejects(
    () => parseArgs(["--orchestrator", "grok-4.5"]),
    "legacy --orchestrator",
  );
  assertRejects(() => parseArgs(["-o", "grok-4.5"]), "legacy -o");
  assertRejects(() => parseArgs(["--executor", "composer-2.5"]), "legacy --executor");
  assertRejects(() => parseArgs(["-e", "composer-2.5"]), "legacy -e");

  const configDir = mkdtempSync(join(tmpdir(), "cook-config-selfcheck-"));
  try {
    writeFileSync(
      join(configDir, "cook.config.json"),
      JSON.stringify({
        chef: { id: "file-chef" },
        cook: { id: "file-cook" },
        kitchenDir: ".my-kitchen",
      }),
    );
    writeFileSync(
      join(configDir, "grill.config.json"),
      JSON.stringify({
        chef: { id: "ignored-chef" },
        kitchenDir: ".grill",
      }),
    );

    const dishesCfg = loadConfig(["dishes", "--cwd", configDir]);
    assert(dishesCfg.kitchenDir === ".my-kitchen", "cook.config.json kitchenDir should load for dishes");

    const prevKey = process.env.CURSOR_API_KEY;
    process.env.CURSOR_API_KEY = "test-key";
    try {
      const runCfg = loadConfig(["spec text", "--cwd", configDir]);
      assert(runCfg.chef.id === "file-chef", "cook.config.json chef should load");
      assert(runCfg.cook.id === "file-cook", "cook.config.json cook should load");
      assert(runCfg.kitchenDir === ".my-kitchen", "cook.config.json kitchenDir should load for run");
    } finally {
      if (prevKey === undefined) {
        delete process.env.CURSOR_API_KEY;
      } else {
        process.env.CURSOR_API_KEY = prevKey;
      }
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }

  const defaultDir = mkdtempSync(join(tmpdir(), "cook-config-default-"));
  try {
    writeFileSync(
      join(defaultDir, "grill.config.json"),
      JSON.stringify({
        chef: { id: "ignored-chef" },
        kitchenDir: ".grill",
      }),
    );
    const defaultCfg = loadConfig(["dishes", "--cwd", defaultDir]);
    assert(
      defaultCfg.kitchenDir === ".kitchen",
      `default kitchenDir should be .kitchen, got ${JSON.stringify(defaultCfg.kitchenDir)}`,
    );
  } finally {
    rmSync(defaultDir, { recursive: true, force: true });
  }

  const uiConfigDir = mkdtempSync(join(tmpdir(), "cook-ui-selfcheck-"));
  try {
    const uiCfg = loadConfig(["ui", "--cwd", uiConfigDir]);
    assert(uiCfg.command === "ui", "loadConfig ui should resolve command");
    assert(uiCfg.apiKey === "", "ui should not require CURSOR_API_KEY");
    const uiPortCfg = loadConfig(["ui", "--port", "4500", "--cwd", uiConfigDir]);
    assert(uiPortCfg.uiPort === 4500, "loadConfig ui should resolve --port");
    assert(uiPortCfg.uiOpen !== false, "loadConfig ui should default uiOpen");
    const uiNoOpenCfg = loadConfig(["ui", "--no-open", "--cwd", uiConfigDir]);
    assert(uiNoOpenCfg.uiOpen === false, "loadConfig ui should resolve --no-open");
    const uiAllowCfg = loadConfig(["ui", "--allow-display-sleep", "--cwd", uiConfigDir]);
    assert(uiAllowCfg.allowDisplaySleep === true, "loadConfig ui should resolve --allow-display-sleep");
  } finally {
    rmSync(uiConfigDir, { recursive: true, force: true });
  }

  const multiToken = parseArgs([
    "spec",
    "--test",
    "npm",
    "run",
    "typecheck",
    "--cwd",
    ".",
  ]);
  assert(
    multiToken.testCommands[0] === "npm run typecheck",
    `multi-token --test: expected ["npm run typecheck"], got ${JSON.stringify(multiToken.testCommands)}`,
  );
  assert(
    multiToken.testCommands.length === 1,
    "single --test flag should yield one-element list",
  );
  assert(
    multiToken.cwd === resolve("."),
    `multi-token --cwd: expected ${JSON.stringify(resolve("."))}, got ${JSON.stringify(multiToken.cwd)}`,
  );

  const singleToken = parseArgs(["spec", "--test", "pytest"]);
  assert(
    singleToken.testCommands.length === 1 && singleToken.testCommands[0] === "pytest",
    `single-token --test: expected ["pytest"], got ${JSON.stringify(singleToken.testCommands)}`,
  );

  const quoted = parseArgs(["spec", "--test", "npm run typecheck"]);
  assert(
    quoted.testCommands[0] === "npm run typecheck",
    `quoted --test: expected "npm run typecheck", got ${JSON.stringify(quoted.testCommands)}`,
  );

  const multiTest = parseArgs([
    "spec",
    "--test",
    "npm",
    "run",
    "typecheck",
    "--test",
    "npm",
    "test",
  ]);
  assert(
    multiTest.testCommands.length === 2,
    `repeatable --test: expected 2 commands, got ${multiTest.testCommands.length}`,
  );
  assert(
    multiTest.testCommands[0] === "npm run typecheck" &&
      multiTest.testCommands[1] === "npm test",
    `repeatable --test order: got ${JSON.stringify(multiTest.testCommands)}`,
  );

  assert(
    resolveTestCommands({
      cliTestCommands: ["npm run typecheck", "npm test"],
      fileTestCommands: ["ignored"],
      fileTestCommand: "ignored",
    }).join("|") === "npm run typecheck|npm test",
    "CLI --test list should override file testCommands",
  );
  assert(
    resolveTestCommands({
      fileTestCommands: ["npm run lint", "npm test"],
      fileTestCommand: "npm run typecheck",
    }).join("|") === "npm run lint|npm test",
    "file testCommands should beat lone testCommand",
  );
  assert(
    resolveTestCommands({ fileTestCommand: "npm run typecheck" }).join("|") ===
      "npm run typecheck",
    "lone testCommand should become one-element list",
  );
  assert(
    resolveTestCommands({}).join("|") === "npm test",
    "default testCommands should be npm test",
  );

  const mergeDir = mkdtempSync(join(tmpdir(), "cook-test-merge-selfcheck-"));
  try {
    writeFileSync(
      join(mergeDir, "cook.config.json"),
      JSON.stringify({
        testCommand: "npm run typecheck",
        testCommands: ["npm run lint", "npm test"],
      }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    const fileArrayCfg = loadConfig(["spec", "--cwd", mergeDir]);
    assert(
      fileArrayCfg.testCommands.join("|") === "npm run lint|npm test",
      "file testCommands array should load when CLI has no --test",
    );
    assert(
      fileArrayCfg.testCommand === "npm run lint",
      "testCommand should be first resolved testCommands entry",
    );

    const cliOverrideCfg = loadConfig([
      "spec",
      "--cwd",
      mergeDir,
      "--test",
      "npm",
      "run",
      "typecheck",
      "--test",
      "npm",
      "test",
    ]);
    assert(
      cliOverrideCfg.testCommands.join("|") === "npm run typecheck|npm test",
      "CLI --test should override file testCommands",
    );
  } finally {
    rmSync(mergeDir, { recursive: true, force: true });
  }

  const loneFileDir = mkdtempSync(join(tmpdir(), "cook-test-lone-selfcheck-"));
  try {
    writeFileSync(
      join(loneFileDir, "cook.config.json"),
      JSON.stringify({ testCommand: "npm run typecheck" }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    const loneCfg = loadConfig(["spec", "--cwd", loneFileDir]);
    assert(
      loneCfg.testCommands.join("|") === "npm run typecheck",
      "lone file testCommand should resolve to one-element testCommands",
    );
  } finally {
    rmSync(loneFileDir, { recursive: true, force: true });
  }

  const tasterDir = mkdtempSync(join(tmpdir(), "cook-plating-taster-selfcheck-"));
  try {
    writeFileSync(
      join(tasterDir, "cook.config.json"),
      JSON.stringify({
        testCommands: ["npm run lint"],
        platingCourses: [
          { kind: "command", command: "npm run lint" },
          { kind: "taster", brief: "verify exports", label: "exports taster" },
        ],
      }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    const tasterCfg = loadConfig(["spec", "--cwd", tasterDir]);
    assert(
      tasterCfg.platingCourses.length === 2 && tasterCfg.platingCourses[1]?.kind === "taster",
      "file platingCourses should load taster entries",
    );

    const cliWithTasterCfg = loadConfig([
      "spec",
      "--cwd",
      tasterDir,
      "--test",
      "npm",
      "run",
      "typecheck",
    ]);
    assert(
      cliWithTasterCfg.platingCourses.length === 2 &&
        cliWithTasterCfg.platingCourses[0]?.kind === "command" &&
        cliWithTasterCfg.platingCourses[0].command === "npm run typecheck" &&
        cliWithTasterCfg.platingCourses[1]?.kind === "taster",
      "CLI --test should override command courses and preserve tasters",
    );
  } finally {
    rmSync(tasterDir, { recursive: true, force: true });
  }

  const unknownKindDir = mkdtempSync(join(tmpdir(), "cook-plating-unknown-kind-"));
  try {
    writeFileSync(
      join(unknownKindDir, "cook.config.json"),
      JSON.stringify({
        platingCourses: [{ kind: "browser", command: "playwright test" }],
      }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    let unknownKindThrew = false;
    try {
      loadConfig(["spec", "--cwd", unknownKindDir]);
    } catch (err) {
      unknownKindThrew = true;
      assert(
        err instanceof Error && err.message.includes('unknown kind "browser"'),
        "unknown platingCourses kind should throw",
      );
    }
    assert(unknownKindThrew, "unknown platingCourses kind should throw");
  } finally {
    rmSync(unknownKindDir, { recursive: true, force: true });
  }

  const emptyBriefDir = mkdtempSync(join(tmpdir(), "cook-plating-empty-brief-"));
  try {
    writeFileSync(
      join(emptyBriefDir, "cook.config.json"),
      JSON.stringify({
        platingCourses: [{ kind: "taster", brief: "   " }],
      }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    let emptyBriefThrew = false;
    try {
      loadConfig(["spec", "--cwd", emptyBriefDir]);
    } catch (err) {
      emptyBriefThrew = true;
      assert(
        err instanceof Error && err.message.includes("taster course requires non-empty brief"),
        "empty taster brief should throw",
      );
    }
    assert(emptyBriefThrew, "empty taster brief should throw");
  } finally {
    rmSync(emptyBriefDir, { recursive: true, force: true });
  }

  const dishesCmd = parseArgs(["dishes"]);
  assert(dishesCmd.command === "dishes", "dishes should be parsed as command");
  assert(dishesCmd.spec === "", "dishes command should not populate spec");

  const sessionsAlias = parseArgs(["sessions"]);
  assert(sessionsAlias.command === "dishes", "sessions should alias to dishes command");
  assert(sessionsAlias.spec === "", "sessions alias should not populate spec");

  const statusCmd = parseArgs(["--cwd", ".", "status"]);
  assert(statusCmd.command === "status", "status should be parsed as command");
  assert(statusCmd.cwd === resolve("."), "status command should honor --cwd");

  const uiCmd = parseArgs(["ui"]);
  assert(uiCmd.command === "ui", "ui should be parsed as command");
  assert(uiCmd.spec === "", "ui command should not populate spec");
  assert(uiCmd.uiPort === undefined, "ui without --port should leave uiPort unset");

  const uiPortCmd = parseArgs(["ui", "--port", "4321"]);
  assert(uiPortCmd.uiPort === 4321, "ui --port should parse value");
  assert(uiPortCmd.uiOpen, "ui --port should keep uiOpen default true");

  const uiNoOpenCmd = parseArgs(["ui", "--no-open"]);
  assert(uiNoOpenCmd.uiOpen === false, "ui --no-open should set uiOpen false");

  const uiAllowCmd = parseArgs(["ui", "--allow-display-sleep"]);
  assert(uiAllowCmd.allowDisplaySleep === true, "ui --allow-display-sleep should set flag");
  assert(parseArgs(["ui"]).allowDisplaySleep === false, "ui default allowDisplaySleep false");

  let invalidPortThrew = false;
  try {
    parseArgs(["ui", "--port", "0"]);
  } catch (err) {
    invalidPortThrew = true;
    assert(
      err instanceof Error && err.message.includes("--port must be an integer"),
      `invalid --port should throw, got ${String(err)}`,
    );
  }
  assert(invalidPortThrew, "invalid --port should throw");

  const resumeId = parseArgs(["--resume", "20260101T000000Z-aaaa"]);
  assert(resumeId.resume, "--resume should set resume flag");
  assert(
    resumeId.resumeSessionId === "20260101T000000Z-aaaa",
    "--resume should capture session id",
  );

  const specFileArg = parseArgs(["--spec-file", "my-spec.md"]);
  assert(
    specFileArg.specFile === "my-spec.md",
    `--spec-file should set specFile, got ${JSON.stringify(specFileArg.specFile)}`,
  );
  assert(specFileArg.spec === "", "--spec-file should not populate inline spec");

  const foragerShort = parseArgs(["-f", "composer-2.5"]);
  assert(
    foragerShort.forager?.id === "composer-2.5",
    `-f should set forager model, got ${JSON.stringify(foragerShort.forager)}`,
  );
  assert(
    foragerShort.specFile === undefined,
    "-f should not set specFile (reserved for forager)",
  );

  let specFileMissingPathThrew = false;
  try {
    parseArgs(["--spec-file"]);
  } catch (err) {
    specFileMissingPathThrew = true;
    assert(
      err instanceof Error && err.message.includes("--spec-file requires a path"),
      `missing --spec-file path should throw, got ${String(err)}`,
    );
  }
  assert(specFileMissingPathThrew, "missing --spec-file path should throw");

  const specFileLoadDir = mkdtempSync(join(tmpdir(), "cook-specfile-selfcheck-"));
  try {
    const specPath = join(specFileLoadDir, "test-spec.md");
    writeFileSync(specPath, "# My Spec\nDo something cool\n");
    process.env.CURSOR_API_KEY = "test-key";
    const specFileCfg = loadConfig(["--spec-file", "test-spec.md", "--cwd", specFileLoadDir]);
    assert(
      specFileCfg.spec === "# My Spec\nDo something cool\n",
      `--spec-file should read file content relative to --cwd, got ${JSON.stringify(specFileCfg.spec)}`,
    );
  } finally {
    rmSync(specFileLoadDir, { recursive: true, force: true });
  }

  const missingSpecFileDir = mkdtempSync(join(tmpdir(), "cook-specfile-missing-"));
  try {
    process.env.CURSOR_API_KEY = "test-key";
    let threw = false;
    try {
      loadConfig(["--spec-file", "nope.md", "--cwd", missingSpecFileDir]);
    } catch (err) {
      threw = true;
      assert(
        err instanceof Error && err.message.includes("--spec-file not found"),
        `missing spec file should throw 'not found', got ${String(err)}`,
      );
    }
    assert(threw, "missing spec file should throw");
  } finally {
    rmSync(missingSpecFileDir, { recursive: true, force: true });
  }

  const emptySpecFileDir = mkdtempSync(join(tmpdir(), "cook-specfile-empty-"));
  try {
    writeFileSync(join(emptySpecFileDir, "empty.md"), "   \n  \n  ");
    process.env.CURSOR_API_KEY = "test-key";
    let threw = false;
    try {
      loadConfig(["--spec-file", "empty.md", "--cwd", emptySpecFileDir]);
    } catch (err) {
      threw = true;
      assert(
        err instanceof Error && err.message.includes("--spec-file is empty"),
        `empty spec file should throw 'is empty', got ${String(err)}`,
      );
    }
    assert(threw, "empty spec file should throw");
  } finally {
    rmSync(emptySpecFileDir, { recursive: true, force: true });
  }

  const bothSpecSourcesDir = mkdtempSync(join(tmpdir(), "cook-specfile-both-"));
  try {
    writeFileSync(join(bothSpecSourcesDir, "spec.md"), "from file\n");
    process.env.CURSOR_API_KEY = "test-key";
    let bothThrew = false;
    try {
      loadConfig([
        "inline spec",
        "--spec-file",
        "spec.md",
        "--cwd",
        bothSpecSourcesDir,
      ]);
    } catch (err) {
      bothThrew = true;
      assert(
        err instanceof Error &&
          err.message.includes("cook accepts a positional spec or --spec-file, not both"),
        `inline spec plus --spec-file should throw, got ${String(err)}`,
      );
    }
    assert(bothThrew, "inline spec plus --spec-file should throw");
  } finally {
    rmSync(bothSpecSourcesDir, { recursive: true, force: true });
  }

  const dryRun = parseArgs(["--dry-run", "ignored spec"]);
  assert(dryRun.dryRun, "--dry-run should set dryRun flag");
  assert(dryRun.spec === "ignored spec", "--dry-run should not consume spec as flag");

  const takeoverStale = parseArgs(["--takeover-stale", "spec"]);
  assert(takeoverStale.takeoverStale, "--takeover-stale should set takeoverStale flag");
  assert(takeoverStale.spec === "spec", "--takeover-stale should not consume spec as flag");

  const iso = "2026-07-22T22:00:00.000Z";
  assert(
    formatLogLine("chef is writing the recipe", iso) ===
      "[cook 2026-07-22T22:00:00.000Z] chef is writing the recipe\n",
    "log lines should use [cook <iso>] prefix",
  );

  const lockErr = new LockHeldError(4242);
  assert(
    lockErr.message === "kitchen already has a service in progress (pid 4242)",
    "lock busy message should use kitchen voice",
  );

  const waitCmd = parseArgs(["wait", "20260101T000000Z-aaaa"]);
  assert(waitCmd.command === "wait", "wait should be parsed as command");
  assert(
    waitCmd.dishId === "20260101T000000Z-aaaa",
    "wait should capture optional dish id",
  );

  const integrateCmd = parseArgs(["integrate"]);
  assert(integrateCmd.command === "integrate", "integrate should be parsed as command");
  assert(integrateCmd.dishId === undefined, "integrate without id should leave dishId unset");

  const maxParallel = parseArgs(["spec", "--max-parallel-steps", "8"]);
  assert(maxParallel.maxParallelSteps === 8, "--max-parallel-steps should parse value");

  const maxParallelDefaultDir = mkdtempSync(join(tmpdir(), "cook-max-parallel-default-"));
  try {
    process.env.CURSOR_API_KEY = "test-key";
    const defaultParallel = loadConfig(["spec", "--cwd", maxParallelDefaultDir]);
    assert(
      defaultParallel.maxParallelSteps === 4,
      `default maxParallelSteps should be 4, got ${defaultParallel.maxParallelSteps}`,
    );
  } finally {
    rmSync(maxParallelDefaultDir, { recursive: true, force: true });
  }

  const maxParallelFileDir = mkdtempSync(join(tmpdir(), "cook-max-parallel-file-"));
  try {
    writeFileSync(
      join(maxParallelFileDir, "cook.config.json"),
      JSON.stringify({ maxParallelSteps: 6 }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    const fileParallel = loadConfig(["spec", "--cwd", maxParallelFileDir]);
    assert(
      fileParallel.maxParallelSteps === 6,
      "file maxParallelSteps should load from cook.config.json",
    );
  } finally {
    rmSync(maxParallelFileDir, { recursive: true, force: true });
  }

  const invalidParallelDir = mkdtempSync(join(tmpdir(), "cook-max-parallel-invalid-"));
  try {
    writeFileSync(
      join(invalidParallelDir, "cook.config.json"),
      JSON.stringify({ maxParallelSteps: 0 }),
    );
    process.env.CURSOR_API_KEY = "test-key";
    let threw = false;
    try {
      loadConfig(["spec", "--cwd", invalidParallelDir]);
    } catch (err) {
      threw = true;
      assert(
        err instanceof Error && err.message.includes("maxParallelSteps must be an integer >= 1"),
        "invalid file maxParallelSteps should throw before loop",
      );
    }
    assert(threw, "invalid file maxParallelSteps should throw");
  } finally {
    rmSync(invalidParallelDir, { recursive: true, force: true });
  }

  let cliInvalidThrew = false;
  try {
    process.env.CURSOR_API_KEY = "test-key";
    loadConfig(["spec", "--max-parallel-steps", "0"]);
  } catch (err) {
    cliInvalidThrew = true;
    assert(
      err instanceof Error && err.message.includes("--max-parallel-steps maxParallelSteps"),
      "invalid CLI maxParallelSteps should throw with flag source",
    );
  }
  assert(cliInvalidThrew, "invalid CLI maxParallelSteps should throw");

  const emptyCwd = mkdtempSync(join(tmpdir(), "cli-args-wait-integrate-"));
  try {
    for (const command of ["wait", "integrate"] as const) {
      const result = spawnSync(
        process.execPath,
        [resolve(process.cwd(), "dist/cli.js"), command, "--cwd", emptyCwd],
        { encoding: "utf8" },
      );
      assert(result.status === 1, `cook ${command} should exit 1 without CURRENT dish`);
      const output = `${result.stderr ?? ""}${result.stdout ?? ""}`;
      assert(
        !output.includes(`cook ${command} is not implemented yet`),
        `cook ${command} must not print not-implemented stub`,
      );
      assert(
        output.includes("No dish id") || output.includes("CURRENT"),
        `cook ${command} should report missing dish resolution`,
      );
    }
  } finally {
    rmSync(emptyCwd, { recursive: true, force: true });
  }

  const waitTakeover = parseArgs(["wait", "--takeover-stale", "20260101T000000Z-bbbb"]);
  assert(waitTakeover.command === "wait", "wait --takeover-stale should parse as wait command");
  assert(waitTakeover.takeoverStale, "wait --takeover-stale should set takeoverStale flag");
  assert(
    waitTakeover.dishId === "20260101T000000Z-bbbb",
    "wait --takeover-stale <id> should resolve dishId from the trailing positional",
  );

  const integrateForce = parseArgs(["integrate", "--force", "20260101T000000Z-cccc"]);
  assert(integrateForce.command === "integrate", "integrate --force should parse as integrate command");
  assert(integrateForce.force, "integrate --force should set force flag");
  assert(
    integrateForce.dishId === "20260101T000000Z-cccc",
    "integrate --force <id> should resolve dishId from the trailing positional",
  );

  for (const [command, argv] of [
    ["probes", ["probes", "extra"]],
    ["dishes", ["dishes", "extra"]],
    ["status", ["status", "extra"]],
    ["ui", ["ui", "extra"]],
  ] as const) {
    let unexpectedThrew = false;
    try {
      parseArgs([...argv]);
    } catch (err) {
      unexpectedThrew = true;
      assert(
        err instanceof Error &&
          err.message.includes(`cook ${command}: unexpected argument "extra"`),
        `cook ${command} extra positional should throw unexpected argument, got ${String(err)}`,
      );
    }
    assert(unexpectedThrew, `cook ${command} extra positional should throw`);
  }

  let emptyModelThrew = false;
  try {
    parseArgs(["spec", "--chef", ":fast=false"]);
  } catch (err) {
    emptyModelThrew = true;
    assert(
      err instanceof Error && err.message.includes("Model id must not be empty"),
      "empty --chef model id should throw, got " + String(err),
    );
  }
  assert(emptyModelThrew, "empty --chef model id should throw");

  let maxIterationsThrew = false;
  try {
    parseArgs(["spec", "--max-iterations", "0"]);
  } catch (err) {
    maxIterationsThrew = true;
    assert(
      err instanceof Error && err.message.includes("--max-iterations must be an integer >= 1"),
      "invalid --max-iterations should throw, got " + String(err),
    );
  }
  assert(maxIterationsThrew, "invalid --max-iterations should throw");

  const briefRaw = parseArgs(["investigate", "--brief-file", "notes/brief.md"]);
  assert(
    briefRaw.briefFile === "notes/brief.md",
    "parseArgs should keep --brief-file raw (resolved later against --cwd)",
  );

  const waitFileDir = mkdtempSync(join(tmpdir(), "cli-args-wait-file-"));
  try {
    writeFileSync(
      join(waitFileDir, "cook.config.json"),
      JSON.stringify({
        kitchenDir: ".wait-kitchen",
        testCommands: ["npm run lint"],
        maxParallelSteps: 7,
        sessionTtlDays: 3,
        maxTransportRetries: 9,
      }),
    );
    for (const command of ["wait", "integrate"] as const) {
      const cfg = loadConfig([command, "--cwd", waitFileDir]);
      assert(
        cfg.kitchenDir === ".wait-kitchen",
        `${command} should resolve kitchenDir from fileConfig`,
      );
      assert(
        cfg.testCommands.join("|") === "npm run lint",
        `${command} should resolve testCommands from fileConfig`,
      );
      assert(
        cfg.maxParallelSteps === 7,
        `${command} should resolve maxParallelSteps from fileConfig`,
      );
      assert(
        cfg.sessionTtlDays === 3,
        `${command} should resolve sessionTtlDays from fileConfig`,
      );
      assert(
        cfg.maxTransportRetries === 9,
        `${command} should resolve maxTransportRetries from fileConfig`,
      );
    }
  } finally {
    rmSync(waitFileDir, { recursive: true, force: true });
  }

  const emptyBriefDir2 = mkdtempSync(join(tmpdir(), "cli-args-brief-empty-"));
  try {
    writeFileSync(join(emptyBriefDir2, "brief.md"), "   \n");
    process.env.CURSOR_API_KEY = "test-key";
    let emptyBriefFileThrew = false;
    try {
      loadConfig(["investigate", "--brief-file", "brief.md", "--cwd", emptyBriefDir2]);
    } catch (err) {
      emptyBriefFileThrew = true;
      assert(
        err instanceof Error && err.message.includes("--brief-file is empty"),
        "empty --brief-file should throw, got " + String(err),
      );
    }
    assert(emptyBriefFileThrew, "empty --brief-file should throw");
  } finally {
    rmSync(emptyBriefDir2, { recursive: true, force: true });
  }

  const malformedDir = mkdtempSync(join(tmpdir(), "cli-args-malformed-help-"));
  try {
    writeFileSync(join(malformedDir, "cook.config.json"), "{ not json");
    const helpCfg = loadConfig(["--help", "--cwd", malformedDir]);
    assert(helpCfg.help, "--help should work even with a malformed config file");
  } finally {
    rmSync(malformedDir, { recursive: true, force: true });
  }

  const envAllowDir = mkdtempSync(join(tmpdir(), "cook-env-allow-display-sleep-"));
  try {
    const prevAllowEnv = process.env.COOK_ALLOW_DISPLAY_SLEEP;
    process.env.COOK_ALLOW_DISPLAY_SLEEP = "1";
    try {
      const envCfg = loadConfig(["ui", "--cwd", envAllowDir]);
      assert(envCfg.allowDisplaySleep === true, "COOK_ALLOW_DISPLAY_SLEEP=1 should set allowDisplaySleep");
    } finally {
      if (prevAllowEnv === undefined) {
        delete process.env.COOK_ALLOW_DISPLAY_SLEEP;
      } else {
        process.env.COOK_ALLOW_DISPLAY_SLEEP = prevAllowEnv;
      }
    }

    process.env.COOK_ALLOW_DISPLAY_SLEEP = "YES";
    try {
      const envYesCfg = loadConfig(["ui", "--cwd", envAllowDir]);
      assert(
        envYesCfg.allowDisplaySleep === true,
        "COOK_ALLOW_DISPLAY_SLEEP=yes (case-insensitive) should set allowDisplaySleep",
      );
    } finally {
      if (prevAllowEnv === undefined) {
        delete process.env.COOK_ALLOW_DISPLAY_SLEEP;
      } else {
        process.env.COOK_ALLOW_DISPLAY_SLEEP = prevAllowEnv;
      }
    }

    process.env.CURSOR_API_KEY = "test-key";
    process.env.COOK_ALLOW_DISPLAY_SLEEP = "true";
    try {
      const runEnvCfg = loadConfig(["spec", "--cwd", envAllowDir]);
      assert(
        runEnvCfg.allowDisplaySleep === true,
        "COOK_ALLOW_DISPLAY_SLEEP=true should forward allowDisplaySleep on run path",
      );
    } finally {
      if (prevAllowEnv === undefined) {
        delete process.env.COOK_ALLOW_DISPLAY_SLEEP;
      } else {
        process.env.COOK_ALLOW_DISPLAY_SLEEP = prevAllowEnv;
      }
    }
  } finally {
    rmSync(envAllowDir, { recursive: true, force: true });
  }
}

runCliArgsSelfcheck();
