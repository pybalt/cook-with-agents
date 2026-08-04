import type { ForagerSource, ForagerSpec } from "../types/probe.js";

const KNOWN_SOURCES = new Set<ForagerSource>(["codebase", "web", "burner"]);
const DEFAULT_BURNER_ITERATIONS = 5;
const WEB_BRIEF_CHAR_LIMIT = 200;
const INJECTED_WEB_ANGLE_ID = "web-context";

const KEY_VALUE_LINE = /^([a-z][a-z0-9-]*):\s*(.*)$/;
const SAFE_ANGLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const SHELL_WRAPPER_PATTERN =
  /\b(?:cmd(?:\.exe)?\s+\/c|sh\s+-c|bash\s+-c|powershell(?:\.exe)?\s+(?:-|\/)(?:c|Command)|pwsh\s+(?:-|\/)(?:c|Command))\b/i;

export function normalizeCommandWhitespace(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

export type AngleAdjustmentKind =
  | "injected-web"
  | "dropped-burner"
  | "clamped-iterations"
  | "truncated-foragers";

export interface AngleAdjustment {
  kind: AngleAdjustmentKind;
  angleId?: string;
  detail: string;
}

export interface AngleLimits {
  maxForagers: number;
  maxBurners: number;
  maxBurnerIterations: number;
}

export interface ValidateAnglesResult {
  specs: ForagerSpec[];
  adjustments: AngleAdjustment[];
}

export interface EnsureWebAngleResult {
  specs: ForagerSpec[];
  adjustments: AngleAdjustment[];
}

export class AnglesValidationError extends Error {
  readonly angleId: string;

  constructor(angleId: string, reason: string) {
    super(`angle ${angleId}: ${reason}`);
    this.name = "AnglesValidationError";
    this.angleId = angleId;
  }
}

function splitCommaList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parsePositiveInteger(raw: string, field: string, angleId: string): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new AnglesValidationError(angleId, `${field} must be a positive integer`);
  }
  return parsed;
}

function parseAngleSection(id: string, rawSource: string, body: string): ForagerSpec {
  const fields = new Map<string, string>();
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const match = trimmed.match(KEY_VALUE_LINE);
    if (!match) {
      continue;
    }
    fields.set(match[1]!, match[2]!.trim());
  }

  const brief = fields.get("brief") ?? "";
  const source = rawSource.trim() as ForagerSource;

  if (source === "codebase") {
    const refsRaw = fields.get("refs");
    const spec: ForagerSpec = {
      id,
      source: "codebase",
      brief,
    };
    if (refsRaw !== undefined) {
      return { ...spec, refs: splitCommaList(refsRaw) };
    }
    return spec;
  }

  if (source === "web") {
    const queriesRaw = fields.get("queries");
    const spec: ForagerSpec = {
      id,
      source: "web",
      brief,
    };
    if (queriesRaw !== undefined) {
      return { ...spec, queries: splitCommaList(queriesRaw) };
    }
    return spec;
  }

  if (source === "burner") {
    const maxIterationsRaw = fields.get("max-iterations");
    const maxIterations =
      maxIterationsRaw === undefined
        ? DEFAULT_BURNER_ITERATIONS
        : parsePositiveInteger(maxIterationsRaw, "max-iterations", id);
    return {
      id,
      source: "burner",
      brief,
      hypothesis: fields.get("hypothesis") ?? "",
      test: fields.get("test") ?? "",
      maxIterations,
    };
  }

  return {
    id,
    source,
    brief,
  } as ForagerSpec;
}

export function parseAngles(markdown: string): ForagerSpec[] {
  const specs: ForagerSpec[] = [];
  const sections = markdown.split(/^##\s+/m).slice(1);

  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const headingLine = lines[0]?.trim() ?? "";
    const headingMatch = headingLine.match(/^(\S+)\s+\[([^\]]+)\]\s*$/);
    if (!headingMatch) {
      continue;
    }
    const id = headingMatch[1]!;
    const source = headingMatch[2]!;
    const body = lines.slice(1).join("\n");
    specs.push(parseAngleSection(id, source, body));
  }

  return specs;
}

function assertKnownSource(spec: ForagerSpec): void {
  if (!KNOWN_SOURCES.has(spec.source)) {
    throw new AnglesValidationError(spec.id, `unknown source ${JSON.stringify(spec.source)}`);
  }
}

function assertNonEmptyBrief(spec: ForagerSpec): void {
  if (spec.brief.trim().length === 0) {
    throw new AnglesValidationError(spec.id, "brief must not be empty");
  }
}

function assertBurnerFields(spec: ForagerSpec, focalTest?: string | null): void {
  if (spec.source !== "burner") {
    return;
  }
  if (spec.hypothesis.trim().length === 0) {
    throw new AnglesValidationError(spec.id, "burner angle requires hypothesis");
  }
  if (spec.test.trim().length === 0) {
    throw new AnglesValidationError(spec.id, "burner angle requires test");
  }
  if (SHELL_WRAPPER_PATTERN.test(spec.test)) {
    throw new AnglesValidationError(spec.id, "burner test must not use shell wrapper injection");
  }
  if (focalTest && focalTest.trim().length > 0) {
    const normalizedTest = normalizeCommandWhitespace(spec.test);
    const normalizedFocal = normalizeCommandWhitespace(focalTest);
    if (normalizedTest !== normalizedFocal) {
      throw new AnglesValidationError(
        spec.id,
        `burner test must match configured focal test ${JSON.stringify(focalTest)}`,
      );
    }
  }
}

function assertUniqueIds(specs: ForagerSpec[]): void {
  const seen = new Set<string>();
  for (const spec of specs) {
    if (seen.has(spec.id)) {
      throw new AnglesValidationError(spec.id, "duplicate angle id");
    }
    seen.add(spec.id);
  }
}

function assertValidId(spec: ForagerSpec): void {
  if (!SAFE_ANGLE_ID_PATTERN.test(spec.id)) {
    throw new AnglesValidationError(
      spec.id,
      `invalid angle id ${JSON.stringify(spec.id)} — use letters, digits, and dashes, starting with a letter or digit`,
    );
  }
}

function clampBurnerIterations(
  specs: ForagerSpec[],
  limits: AngleLimits,
): { specs: ForagerSpec[]; adjustments: AngleAdjustment[] } {
  const adjustments: AngleAdjustment[] = [];
  const normalized = specs.map((spec) => {
    if (spec.source !== "burner" || spec.maxIterations <= limits.maxBurnerIterations) {
      return spec;
    }
    adjustments.push({
      kind: "clamped-iterations",
      angleId: spec.id,
      detail: `max-iterations ${spec.maxIterations} clamped to ${limits.maxBurnerIterations}`,
    });
    return { ...spec, maxIterations: limits.maxBurnerIterations };
  });
  return { specs: normalized, adjustments };
}

function truncateForagers(
  specs: ForagerSpec[],
  limits: AngleLimits,
): { specs: ForagerSpec[]; adjustments: AngleAdjustment[] } {
  if (specs.length <= limits.maxForagers) {
    return { specs, adjustments: [] };
  }
  const kept = specs.slice(0, limits.maxForagers);
  const dropped = specs.slice(limits.maxForagers);
  const adjustments = dropped.map((spec) => ({
    kind: "truncated-foragers" as const,
    angleId: spec.id,
    detail: `dropped ${spec.id} — forager ceiling ${limits.maxForagers}`,
  }));
  return { specs: kept, adjustments };
}

function dropExcessBurners(
  specs: ForagerSpec[],
  limits: AngleLimits,
): { specs: ForagerSpec[]; adjustments: AngleAdjustment[] } {
  const adjustments: AngleAdjustment[] = [];
  let burnerCount = 0;
  const kept: ForagerSpec[] = [];

  for (const spec of specs) {
    if (spec.source !== "burner") {
      kept.push(spec);
      continue;
    }
    burnerCount += 1;
    if (burnerCount > limits.maxBurners) {
      adjustments.push({
        kind: "dropped-burner",
        angleId: spec.id,
        detail: `dropped ${spec.id} — burner ceiling ${limits.maxBurners}`,
      });
      continue;
    }
    kept.push(spec);
  }

  return { specs: kept, adjustments };
}

export function validateAngles(
  specs: ForagerSpec[],
  limits: AngleLimits,
  focalTest?: string | null,
): ValidateAnglesResult {
  assertUniqueIds(specs);
  for (const spec of specs) {
    assertValidId(spec);
    assertKnownSource(spec);
    assertNonEmptyBrief(spec);
    assertBurnerFields(spec, focalTest);
  }

  const clamped = clampBurnerIterations(specs, limits);
  const truncated = truncateForagers(clamped.specs, limits);
  const burned = dropExcessBurners(truncated.specs, limits);

  return {
    specs: burned.specs,
    adjustments: [...clamped.adjustments, ...truncated.adjustments, ...burned.adjustments],
  };
}

export function truncateBriefForWeb(brief: string): string {
  const singleLine = brief.replace(/\s+/g, " ").trim();
  return singleLine.slice(0, WEB_BRIEF_CHAR_LIMIT);
}

function uniqueInjectedWebAngleId(specs: readonly ForagerSpec[]): string {
  const taken = new Set(specs.map((spec) => spec.id));
  if (!taken.has(INJECTED_WEB_ANGLE_ID)) {
    return INJECTED_WEB_ANGLE_ID;
  }
  let suffix = 2;
  while (taken.has(`${INJECTED_WEB_ANGLE_ID}-${suffix}`)) {
    suffix += 1;
  }
  return `${INJECTED_WEB_ANGLE_ID}-${suffix}`;
}

export function ensureWebAngle(specs: ForagerSpec[], brief: string): EnsureWebAngleResult {
  if (specs.some((spec) => spec.source === "web")) {
    return { specs, adjustments: [] };
  }

  const injectedId = uniqueInjectedWebAngleId(specs);
  const injected: ForagerSpec = {
    id: injectedId,
    source: "web",
    brief: truncateBriefForWeb(brief),
  };

  return {
    specs: [...specs, injected],
    adjustments: [
      {
        kind: "injected-web",
        angleId: injectedId,
        detail: "injected mandatory web angle — chef omitted one",
      },
    ],
  };
}
