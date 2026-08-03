import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import {
  DagCycleError,
  DagDuplicateStepIdError,
  DagInvalidPlanError,
  DagUnknownDependencyError,
  computeCurrentStepScopeHash,
  findCurrentStepScope,
  listCurrentStepIds,
  parseCurrentStepSection,
  parsePlanDag,
  validateCurrentStepAgainstWave,
} from "../dag/index.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`dag-parse selfcheck failed: ${message}`);
  }
}

function assertThrows<T extends Error>(
  fn: () => unknown,
  ErrorType: new (...args: never[]) => T,
  messageIncludes: string[],
): void {
  let thrown: unknown;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  assert(thrown instanceof ErrorType, `expected ${ErrorType.name}`);
  for (const needle of messageIncludes) {
    assert(
      (thrown as Error).message.includes(needle),
      `error message must include ${JSON.stringify(needle)}`,
    );
  }
}

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
      continue;
    }
    if (entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function runForbiddenImportBoundary(): void {
  const dagRoot = resolve(process.cwd(), "src/dag");
  const forbiddenPatterns = [
    /\bfrom\s+["'][^"']*\/loop\//,
    /\bfrom\s+["'][^"']*\/providers\//,
    /\bfrom\s+["']@cursor\/sdk["']/,
    /\bfrom\s+["']node:fs["']/,
    /\bfrom\s+["']node:child_process["']/,
    /\bfrom\s+["']node:net["']/,
    /\bfrom\s+["']node:http["']/,
    /\bfrom\s+["']node:https["']/,
  ];

  for (const filePath of collectTsFiles(dagRoot)) {
    const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
    const content = readFileSync(filePath, "utf8");
    for (const pattern of forbiddenPatterns) {
      assert(!pattern.test(content), `${relPath} must not match forbidden import ${pattern}`);
    }
  }
}

function runParseSelfcheck(): void {
  const diamondPlan = [
    "# Plan",
    "- [x] Step 0: root (id: root)",
    "- [ ] Step 1: left (id: left) depends_on: [root]",
    "- [ ] Step 2: right (id: right) depends_on: [root]",
    "- [ ] Step 3: join (id: join) depends_on: [left, right]",
    "",
    "## Current Step",
    "Step 1: left",
    "",
  ].join("\n");

  const steps = parsePlanDag(diamondPlan);
  assert(steps.length === 4, "diamond plan should parse four steps");
  assert(steps[0]!.id === "root" && steps[0]!.done, "root should be done");
  assert(
    steps[3]!.dependsOn.join(",") === "left,right",
    "join step should depend on left and right",
  );

  const legacyPlan = [
    "# Plan",
    "- [x] Step 0: mise en place",
    "- [ ] Step 1: implement slice",
    "- [ ] Step 2: plate",
    "",
    "## Current Step",
    "Step 1: implement slice",
    "",
  ].join("\n");

  const legacy = parsePlanDag(legacyPlan);
  assert(legacy[0]!.id === "step-0", "legacy step 0 should use synthetic id");
  assert(legacy[1]!.dependsOn[0] === "step-0", "legacy step 1 should depend on step-0");
  assert(legacy[2]!.dependsOn[0] === "step-1", "legacy step 2 should depend on step-1");

  assertThrows(
    () =>
      parsePlanDag(
        [
          "- [ ] Step 1: a (id: dup)",
          "- [ ] Step 2: b (id: dup)",
        ].join("\n"),
      ),
    DagDuplicateStepIdError,
    ["dup"],
  );

  assertThrows(
    () =>
      parsePlanDag(
        [
          "- [ ] Step 1: first (id: alpha)",
          "- [ ] Step 1: second (id: beta)",
        ].join("\n"),
      ),
    DagInvalidPlanError,
    ["Duplicate plan step index", "1"],
  );

  assertThrows(
    () =>
      parsePlanDag(
        "- [ ] Step 1: lonely (id: solo) depends_on: [ghost]",
      ),
    DagUnknownDependencyError,
    ["solo", "ghost"],
  );

  assertThrows(
    () =>
      parsePlanDag(
        [
          "- [ ] Step 1: one (id: x) depends_on: [y]",
          "- [ ] Step 2: two (id: y) depends_on: [x]",
        ].join("\n"),
      ),
    DagCycleError,
    ["x", "y"],
  );

  const explicitDagPlan = [
    "# Plan",
    "- [x] Step 1: types (id: types)",
    "- [ ] Step 2: dag (id: dag) depends_on: [types]",
    "",
    "## Current Step",
    "Step 2: dag",
    "",
  ].join("\n");

  const explicitSteps = parsePlanDag(explicitDagPlan);
  assert(explicitSteps.some((step) => step.id === "dag"), "explicit DAG plan should include dag step id");
  assert(
    explicitSteps.find((step) => step.id === "dag")?.dependsOn[0] === "types",
    "dag step should depend on types",
  );

  runCurrentStepSelfcheck();
  runForbiddenImportBoundary();
}

const WAVE_PLAN_HEADER = [
  "# Plan",
  "- [x] Step 0: hub (id: hub)",
  "- [ ] Step 1: dental (id: dental) depends_on: [hub]",
  "- [ ] Step 2: maternidad (id: maternidad) depends_on: [hub]",
  "",
  "## Current Step",
];

function alignedWavePlan(): string {
  return [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Files: src/dental.ts",
    "Acceptance criteria:",
    "- dental query returns rows",
    "",
    "Step 2: maternidad — discovery (id: maternidad)",
    "Files: src/maternidad.ts",
    "Acceptance criteria:",
    "- maternidad query returns rows",
    "",
  ].join("\n");
}

function bundledWavePlan(): string {
  return [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Files: src/dental.ts, src/maternidad.ts, src/optica.ts",
    "Acceptance criteria:",
    "- cover dental, maternidad and optica in one pass",
    "",
  ].join("\n");
}

function runCurrentStepSelfcheck(): void {
  const aligned = alignedWavePlan();
  const section = parseCurrentStepSection(aligned);
  assert(section.present, "aligned plan should expose a Current Step section");
  assert(section.blocks.length === 2, "aligned plan should split into one block per ready step");
  assert(
    listCurrentStepIds(aligned).join(",") === "dental,maternidad",
    "aligned plan should declare both wave step ids",
  );

  const dentalScope = findCurrentStepScope(aligned, "dental");
  assert(!!dentalScope, "dental should resolve to its own Current Step block");
  assert(
    dentalScope!.includes("src/dental.ts") && !dentalScope!.includes("src/maternidad.ts"),
    "step scope must not leak a sibling step's files",
  );

  assert(
    validateCurrentStepAgainstWave(aligned, ["dental", "maternidad"]).ok,
    "aligned Current Step should validate against its wave",
  );

  const bundled = bundledWavePlan();
  const bundledResult = validateCurrentStepAgainstWave(bundled, ["dental", "maternidad"]);
  assert(!bundledResult.ok, "bundled Current Step must be reported as drift");
  assert(
    !bundledResult.ok && bundledResult.missing.includes("maternidad"),
    "bundled Current Step should report the undeclared wave step",
  );
  assert(
    findCurrentStepScope(bundled, "maternidad") === undefined,
    "a step with no Current Step block should have no scope",
  );

  const outOfWave = [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Files: src/dental.ts",
    "",
    "Step 2: maternidad — discovery (id: maternidad)",
    "Files: src/maternidad.ts",
    "",
  ].join("\n");
  const extraResult = validateCurrentStepAgainstWave(outOfWave, ["dental"]);
  assert(!extraResult.ok, "declaring a step outside the wave must be reported");
  assert(
    !extraResult.ok && extraResult.extra.includes("maternidad"),
    "out-of-wave step should be listed as extra",
  );

  const missingSection = [
    "# Plan",
    "- [x] Step 0: hub (id: hub)",
    "- [ ] Step 1: dental (id: dental) depends_on: [hub]",
    "",
  ].join("\n");
  assert(
    !validateCurrentStepAgainstWave(missingSection, ["dental"]).ok,
    "missing Current Step section must be reported as drift",
  );
  assert(
    validateCurrentStepAgainstWave(missingSection, []).ok,
    "an empty wave must never report drift",
  );

  const indexOnly = [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery",
    "Files: src/dental.ts",
    "Acceptance criteria:",
    "- dental query returns rows",
    "",
  ].join("\n");
  assert(
    listCurrentStepIds(indexOnly).join(",") === "dental",
    "a block without an explicit id should resolve through its step index",
  );

  const missingFiles = [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Acceptance criteria:",
    "- dental query returns rows",
    "",
  ].join("\n");
  assert(
    !validateCurrentStepAgainstWave(missingFiles, ["dental"]).ok,
    "missing Files: line must be reported as drift",
  );

  const missingAcceptance = [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Files: src/dental.ts",
    "",
  ].join("\n");
  assert(
    !validateCurrentStepAgainstWave(missingAcceptance, ["dental"]).ok,
    "missing Acceptance criteria must be reported as drift",
  );

  const emptyAcceptance = [
    ...WAVE_PLAN_HEADER,
    "Step 1: dental — discovery (id: dental)",
    "Files: src/dental.ts",
    "Acceptance criteria:",
    "",
  ].join("\n");
  assert(
    !validateCurrentStepAgainstWave(emptyAcceptance, ["dental"]).ok,
    "empty Acceptance criteria bullets must be reported as drift",
  );

  const hashA = computeCurrentStepScopeHash(aligned, ["dental", "maternidad"]);
  const hashB = computeCurrentStepScopeHash(aligned, ["dental", "maternidad"]);
  assert(hashA === hashB, "scope hash must be deterministic");
  const altered = aligned.replace("src/dental.ts", "src/dental-v2.ts");
  const hashAltered = computeCurrentStepScopeHash(altered, ["dental", "maternidad"]);
  assert(hashA !== hashAltered, "scope hash must change when block bodies change");
}

runParseSelfcheck();
