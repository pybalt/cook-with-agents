import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import {
  AnglesValidationError,
  ensureWebAngle,
  parseAngles,
  truncateBriefForWeb,
  validateAngles,
} from "../probe/angles-parse.js";
import type { ForagerSpec } from "../types/probe.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`angles-parse selfcheck failed: ${message}`);
  }
}

function assertThrows(
  fn: () => unknown,
  angleId: string,
  messageIncludes: string[],
): void {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert(thrown instanceof AnglesValidationError, "expected AnglesValidationError");
  assert(
    (thrown as AnglesValidationError).angleId === angleId,
    `expected angle id ${angleId}, got ${(thrown as AnglesValidationError).angleId}`,
  );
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

function assertNoLoopImports(): void {
  const probeRoot = resolve(process.cwd(), "src/probe");
  const loopImport = /\bfrom\s+["']([^"']*\/loop\/[^"']+)["']/g;
  const allowedLoopImport = "../loop/signal-shutdown.js";
  for (const filePath of collectTsFiles(probeRoot)) {
    const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
    const content = readFileSync(filePath, "utf8");
    for (const match of content.matchAll(loopImport)) {
      assert(
        match[1] === allowedLoopImport,
        `${relPath} must not import from src/loop/ (except ${allowedLoopImport}), found ${match[1]}`,
      );
    }
  }
}

const sampleMarkdown = `# Angles
plan: 4 foragers (2 codebase, 1 web, 1 burner)

## rank-state [codebase]
brief: trace currentRankId lifecycle from rank start to review FAIL
refs: src/loop/rank-parallel.ts, src/loop/loop.ts
ignored-key: should be ignored

## merge-lifecycle [codebase]
brief: map when child worktrees are retained vs deleted across a wave

## sdk-transport [web]
brief: Cursor SDK behavior on ECONNRESET during a long agent run
queries: cursor sdk transport retry, cursor agent ECONNRESET

## rank-id-fix [burner]
brief: set currentRankId for width>1 waves and re-run the wave selfcheck
hypothesis: review FAIL cannot route to fix because currentRankId is unset for parallel waves
test: npm run typecheck
max-iterations: 9
`;

function runParseSelfcheck(): void {
  const specs = parseAngles(sampleMarkdown);
  assert(specs.length === 4, "sample markdown should parse four angles");

  const rankState = specs[0]!;
  assert(rankState.id === "rank-state", "first angle id");
  assert(rankState.source === "codebase", "first angle source");
  assert(rankState.brief.includes("currentRankId"), "first angle brief");
  assert(
    rankState.source === "codebase" && rankState.refs?.length === 2,
    "codebase refs parsed as comma list",
  );

  const sdkTransport = specs[2]!;
  assert(sdkTransport.source === "web", "web angle source");
  assert(
    sdkTransport.source === "web" && (sdkTransport.queries?.length ?? 0) === 2,
    "web queries parsed",
  );

  const burner = specs[3]!;
  assert(burner.source === "burner", "burner angle source");
  assert(
    burner.source === "burner" && burner.maxIterations === 9,
    "burner max-iterations parsed",
  );
}

function runValidateSelfcheck(): void {
  const limits = { maxForagers: 3, maxBurners: 1, maxBurnerIterations: 5 };
  const specs = parseAngles(sampleMarkdown);
  const result = validateAngles(specs, limits);

  assert(result.specs.length === 3, "forager ceiling keeps first three angles");
  assert(
    result.specs.every((spec) => spec.id !== "rank-id-fix"),
    "truncated angle should be the last declared angle",
  );
  assert(
    result.adjustments.some(
      (adjustment) =>
        adjustment.kind === "truncated-foragers" && adjustment.angleId === "rank-id-fix",
    ),
    "truncated forager should be reported",
  );
  assert(
    result.adjustments.some(
      (adjustment) =>
        adjustment.kind === "clamped-iterations" && adjustment.angleId === "rank-id-fix",
    ),
    "clamped iterations should be reported before truncation removes the angle",
  );

  const burnerOnly: ForagerSpec[] = [
    {
      id: "burner-a",
      source: "burner",
      brief: "first burner",
      hypothesis: "one",
      test: "npm test",
      maxIterations: 3,
    },
    {
      id: "burner-b",
      source: "burner",
      brief: "second burner",
      hypothesis: "two",
      test: "npm test",
      maxIterations: 3,
    },
  ];
  const burnerResult = validateAngles(burnerOnly, {
    maxForagers: 10,
    maxBurners: 1,
    maxBurnerIterations: 5,
  });
  assert(burnerResult.specs.length === 1, "burner ceiling keeps first burner");
  assert(burnerResult.specs[0]!.id === "burner-a", "first declared burner kept");
  assert(
    burnerResult.adjustments.some(
      (adjustment) =>
        adjustment.kind === "dropped-burner" && adjustment.angleId === "burner-b",
    ),
    "dropped burner should be reported",
  );

  const highIterations: ForagerSpec[] = [
    {
      id: "burner-high",
      source: "burner",
      brief: "clamp me",
      hypothesis: "clamp",
      test: "npm test",
      maxIterations: 12,
    },
  ];
  const clamped = validateAngles(highIterations, {
    maxForagers: 4,
    maxBurners: 2,
    maxBurnerIterations: 5,
  });
  assert(
    clamped.specs[0]!.source === "burner" && clamped.specs[0]!.maxIterations === 5,
    "max-iterations above ceiling is clamped",
  );
  assert(
    clamped.adjustments.some((adjustment) => adjustment.kind === "clamped-iterations"),
    "clamp adjustment reported",
  );

  const duplicateSpecs = parseAngles(`## one [codebase]
brief: first

## one [web]
brief: second
`);
  assertThrows(() => validateAngles(duplicateSpecs, limits), "one", ["duplicate angle id"]);

  const unknownSource = parseAngles(`## mystery [rss]
brief: what is this
`);
  assertThrows(
    () => validateAngles(unknownSource, limits),
    "mystery",
    ["unknown source"],
  );

  const emptyBrief = parseAngles(`## empty [codebase]
brief:
`);
  assertThrows(() => validateAngles(emptyBrief, limits), "empty", ["brief must not be empty"]);

  const missingHypothesis = parseAngles(`## bad-burner [burner]
brief: needs hypothesis
test: npm test
`);
  assertThrows(
    () => validateAngles(missingHypothesis, limits),
    "bad-burner",
    ["requires hypothesis"],
  );

  const missingTest = parseAngles(`## bad-burner [burner]
brief: needs test
hypothesis: maybe true
`);
  assertThrows(() => validateAngles(missingTest, limits), "bad-burner", ["requires test"]);

  const focalTest = "npm run typecheck";
  const mismatchedBurner: ForagerSpec[] = [
    {
      id: "bad-test",
      source: "burner",
      brief: "wrong test",
      hypothesis: "h",
      test: "cmd /c npm run typecheck",
      maxIterations: 3,
    },
  ];
  assertThrows(
    () => validateAngles(mismatchedBurner, limits, focalTest),
    "bad-test",
    ["shell wrapper injection"],
  );

  const wrongFocal: ForagerSpec[] = [
    {
      id: "wrong-focal",
      source: "burner",
      brief: "wrong focal",
      hypothesis: "h",
      test: "npm test",
      maxIterations: 3,
    },
  ];
  assertThrows(
    () => validateAngles(wrongFocal, limits, focalTest),
    "wrong-focal",
    ["must match configured focal test"],
  );

  const dottedId = parseAngles(`## api.v2 [codebase]
brief: dotted id
`);
  assertThrows(() => validateAngles(dottedId, limits), "api.v2", ["invalid angle id"]);

  const traversalId = parseAngles(`## ../x [codebase]
brief: traversal id
`);
  assertThrows(() => validateAngles(traversalId, limits), "../x", ["invalid angle id"]);
}

function runEnsureWebSelfcheck(): void {
  const specs = parseAngles(`## rank-state [codebase]
brief: inspect rank state
`);
  const withWeb = ensureWebAngle(specs, "why does rank fail after review");
  assert(withWeb.specs.length === 2, "web angle injected when missing");
  const injected = withWeb.specs[1]!;
  assert(injected.id === "web-context", "injected angle id");
  assert(injected.source === "web", "injected angle source");
  assert(injected.brief === "why does rank fail after review", "injected brief from probe brief");
  assert(withWeb.adjustments.length === 1, "injected-web adjustment recorded");
  assert(withWeb.adjustments[0]!.kind === "injected-web", "adjustment kind");

  const existingWeb = parseAngles(`## sdk [web]
brief: already here
`);
  const noop = ensureWebAngle(existingWeb, "ignored");
  assert(noop.specs.length === 1, "existing web angle is a no-op");
  assert(noop.adjustments.length === 0, "no adjustment when web angle exists");

  const takenWebContext = parseAngles(`## web-context [codebase]
brief: id already taken
`);
  const secondInjection = ensureWebAngle(takenWebContext, "needs web angle");
  assert(secondInjection.specs.length === 2, "web angle injected when web-context id taken");
  assert(
    secondInjection.specs[1]!.id === "web-context-2",
    "injected angle id should be web-context-2 when web-context is taken",
  );

  const longBrief = "line one\nline two ".repeat(30);
  const truncated = truncateBriefForWeb(longBrief);
  assert(!truncated.includes("\n"), "web brief is single-line");
  assert(truncated.length === 200, "web brief truncated to 200 chars");
}

function runAnglesParseSelfcheck(): void {
  assertNoLoopImports();
  runParseSelfcheck();
  runValidateSelfcheck();
  runEnsureWebSelfcheck();
}

runAnglesParseSelfcheck();
