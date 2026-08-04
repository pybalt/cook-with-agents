import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getHelpText,
  loadConfig,
  parseArgs,
  resolveInvestigateBrief,
} from "../config/config.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`probe-config selfcheck failed: ${message}`);
  }
}

function assertRejects(fn: () => void, label: string, includes?: string): void {
  try {
    fn();
    throw new Error(`probe-config selfcheck failed: ${label} should throw`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("probe-config selfcheck failed:")) {
      throw err;
    }
    if (includes) {
      assert(
        err instanceof Error && err.message.includes(includes),
        `${label}: expected message including ${JSON.stringify(includes)}, got ${String(err)}`,
      );
    }
  }
}

function runProbeConfigSelfcheck(): void {
  const investigateCmd = parseArgs(["investigate", "why", "does", "rank", "stall"]);
  assert(investigateCmd.command === "investigate", "investigate should be parsed as command");
  assert(
    investigateCmd.spec === "why does rank stall",
    "investigate should collect positional brief like run collects spec",
  );

  const probesCmd = parseArgs(["probes"]);
  assert(probesCmd.command === "probes", "probes should be parsed as command");
  assert(probesCmd.spec === "", "probes command should not populate spec");

  const briefFileFlag = parseArgs(["investigate", "--brief-file", "/tmp/brief.md"]);
  assert(briefFileFlag.briefFile !== undefined, "--brief-file should parse");
  assert(briefFileFlag.command === "investigate", "--brief-file should keep investigate command");

  const foragerFlag = parseArgs(["investigate", "brief", "-f", "grok-4.5"]);
  assert(foragerFlag.forager?.id === "grok-4.5", "-f should set forager model");

  const foragerLong = parseArgs(["investigate", "brief", "--forager", "composer-2.5:fast=true"]);
  assert(foragerLong.forager?.id === "composer-2.5", "--forager should set forager model");

  const maxForagers = parseArgs(["investigate", "brief", "--max-foragers", "6"]);
  assert(maxForagers.maxForagers === 6, "--max-foragers should parse value");

  const maxBurners = parseArgs(["investigate", "brief", "--max-burners", "0"]);
  assert(maxBurners.maxBurners === 0, "--max-burners 0 should be valid");

  const statusProbe = parseArgs(["status", "--probe"]);
  assert(statusProbe.command === "status", "status --probe should keep status command");
  assert(statusProbe.statusKind === "probe", "--probe should set statusKind probe");

  const statusDish = parseArgs(["status", "--dish"]);
  assert(statusDish.statusKind === "dish", "--dish should set statusKind dish");

  assertRejects(
    () => parseArgs(["status", "--dish", "--probe"]),
    "status with both --dish and --probe",
    "not both",
  );

  assertRejects(
    () => resolveInvestigateBrief({ positionalBrief: "brief", briefFile: "/tmp/brief.md" }),
    "both positional brief and --brief-file",
    "positional brief",
  );
  assertRejects(
    () => resolveInvestigateBrief({ positionalBrief: "brief", briefFile: "/tmp/brief.md" }),
    "both input paths named",
    "--brief-file",
  );

  assertRejects(
    () => resolveInvestigateBrief({}),
    "neither brief input",
    "positional brief",
  );
  assertRejects(
    () => resolveInvestigateBrief({}),
    "neither brief input names --brief-file",
    "--brief-file",
  );

  assertRejects(
    () => resolveInvestigateBrief({ briefFile: "/no/such/brief-file-probe-config.md" }),
    "missing brief file",
    "not found",
  );

  const configDir = mkdtempSync(join(tmpdir(), "cook-probe-config-selfcheck-"));
  try {
    writeFileSync(
      join(configDir, "cook.config.json"),
      JSON.stringify({
        maxParallelForagers: 3,
        maxBurners: 1,
        maxBurnerIterations: 7,
        forager: { id: "file-forager" },
      }),
    );

    const prevKey = process.env.CURSOR_API_KEY;
    delete process.env.CURSOR_API_KEY;

    const probesCfg = loadConfig(["probes", "--cwd", configDir]);
    assert(probesCfg.command === "probes", "probes loadConfig command");
    assert(probesCfg.apiKey === "", "probes should not require CURSOR_API_KEY");

    const statusProbeCfg = loadConfig(["status", "--probe", "--cwd", configDir]);
    assert(statusProbeCfg.command === "status", "status --probe loadConfig command");
    assert(statusProbeCfg.statusKind === "probe", "status --probe should set statusKind");
    assert(statusProbeCfg.apiKey === "", "status --probe should not require CURSOR_API_KEY");

    process.env.CURSOR_API_KEY = "test-key";

    const investigateCfg = loadConfig(["investigate", "probe brief", "--cwd", configDir]);
    assert(investigateCfg.command === "investigate", "investigate loadConfig command");
    assert(investigateCfg.spec === "probe brief", "investigate should resolve brief into spec");
    assert(investigateCfg.forager?.id === "file-forager", "file forager should load");
    assert(investigateCfg.maxParallelForagers === 3, "file maxParallelForagers should load");
    assert(investigateCfg.maxBurners === 1, "file maxBurners should load");
    assert(investigateCfg.maxBurnerIterations === 7, "file maxBurnerIterations should load");

    const cliOverrideCfg = loadConfig([
      "investigate",
      "probe brief",
      "--cwd",
      configDir,
      "--max-foragers",
      "5",
      "--max-burners",
      "0",
      "-f",
      "cli-forager",
    ]);
    assert(cliOverrideCfg.maxParallelForagers === 5, "CLI --max-foragers should override file");
    assert(cliOverrideCfg.maxBurners === 0, "CLI --max-burners 0 should override file");
    assert(cliOverrideCfg.forager?.id === "cli-forager", "CLI -f should override file forager");

    const defaultDir = mkdtempSync(join(tmpdir(), "cook-probe-config-defaults-"));
    try {
      const defaultCfg = loadConfig(["investigate", "brief", "--cwd", defaultDir]);
      assert(defaultCfg.maxParallelForagers === 4, "default maxParallelForagers should be 4");
      assert(defaultCfg.maxBurners === 2, "default maxBurners should be 2");
      assert(defaultCfg.maxBurnerIterations === 5, "default maxBurnerIterations should be 5");
      assert(
        defaultCfg.testCommands.length === 0,
        "investigate without --test or file tests must not fabricate npm test",
      );
      assert(
        defaultCfg.platingCourses.length === 0,
        "investigate without --test or file tests should have no plating courses",
      );
    } finally {
      rmSync(defaultDir, { recursive: true, force: true });
    }

    let invalidBurnersThrew = false;
    try {
      loadConfig(["investigate", "brief", "--max-burners", "-1"]);
    } catch (err) {
      invalidBurnersThrew = true;
      assert(
        err instanceof Error && err.message.includes("maxBurners must be an integer >= 0"),
        "invalid --max-burners -1 should throw",
      );
    }
    assert(invalidBurnersThrew, "invalid --max-burners -1 should throw");

    let invalidForagersThrew = false;
    try {
      loadConfig(["investigate", "brief", "--max-foragers", "0"]);
    } catch (err) {
      invalidForagersThrew = true;
      assert(
        err instanceof Error && err.message.includes("maxParallelForagers must be an integer >= 1"),
        "invalid --max-foragers 0 should throw",
      );
    }
    assert(invalidForagersThrew, "invalid --max-foragers 0 should throw");

    const invalidIterationsDir = mkdtempSync(join(tmpdir(), "cook-probe-config-invalid-iterations-"));
    try {
      writeFileSync(
        join(invalidIterationsDir, "cook.config.json"),
        JSON.stringify({ maxBurnerIterations: 0 }),
      );
      let invalidIterationsThrew = false;
      try {
        loadConfig(["investigate", "brief", "--cwd", invalidIterationsDir]);
      } catch (err) {
        invalidIterationsThrew = true;
        assert(
          err instanceof Error && err.message.includes("maxBurnerIterations must be an integer >= 1"),
          "invalid file maxBurnerIterations should throw",
        );
      }
      assert(invalidIterationsThrew, "invalid file maxBurnerIterations should throw");
    } finally {
      rmSync(invalidIterationsDir, { recursive: true, force: true });
    }

    writeFileSync(
      join(configDir, "cook.config.json"),
      JSON.stringify({
        maxParallelForagers: 3,
        maxBurners: 1,
        maxBurnerIterations: 7,
        forager: { id: "file-forager" },
      }),
    );

    const briefPath = join(configDir, "brief.md");
    writeFileSync(briefPath, "file brief contents");
    const fileBriefCfg = loadConfig([
      "investigate",
      "--brief-file",
      briefPath,
      "--cwd",
      configDir,
    ]);
    assert(fileBriefCfg.spec === "file brief contents", "--brief-file should load brief into spec");

    assertRejects(
      () => loadConfig(["investigate", "positional", "--brief-file", briefPath, "--cwd", configDir]),
      "investigate with both brief inputs via loadConfig",
      "not both",
    );

    assertRejects(
      () => loadConfig(["investigate", "--cwd", configDir]),
      "investigate with neither brief via loadConfig",
      "positional brief",
    );

    if (prevKey === undefined) {
      delete process.env.CURSOR_API_KEY;
    } else {
      process.env.CURSOR_API_KEY = prevKey;
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }

  const help = getHelpText();
  assert(help.includes("plan-angles"), "help should document probe flow plan-angles");
  assert(help.includes("forage"), "help should document probe flow forage");
  assert(help.includes("review-burners"), "help should document probe flow review-burners");
  assert(help.includes("synthesize"), "help should document probe flow synthesize");
  assert(help.includes("mandatory web angle"), "help should document mandatory web angle");
  assert(help.includes("Burner angles require a focal test"), "help should document burners need --test");
  assert(help.includes("cook probes"), "help should document cook probes");
  assert(help.includes("cook investigate"), "help should document cook investigate");
  assert(help.includes("--brief-file"), "help should document --brief-file");
  assert(help.includes("--max-foragers"), "help should document --max-foragers");
  assert(help.includes("--max-burners"), "help should document --max-burners");
  assert(help.includes("maxParallelForagers"), "help should document maxParallelForagers config key");
  assert(help.includes("maxBurners"), "help should document maxBurners config key");
  assert(help.includes("maxBurnerIterations"), "help should document maxBurnerIterations config key");
}

runProbeConfigSelfcheck();
