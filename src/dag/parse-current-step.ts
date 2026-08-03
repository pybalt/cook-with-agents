import { createHash } from "node:crypto";
import { parsePlanDag } from "./parse-plan-dag.js";
import type { PlanStep } from "./types.js";

const CURRENT_STEP_HEADING = /^##\s+Current Step\s*$/im;
const NEXT_HEADING = /^##\s+/m;
const BLOCK_HEADING = /^Step\s+(\d+)\s*:/i;
const EXPLICIT_ID = /\s*\(id:\s*([^\s)]+)\)\s*$/i;
const FILES_LINE = /^Files:\s*.+/m;
const ACCEPTANCE_HEADING = /^Acceptance [Cc]riteria:\s*$/m;
const ACCEPTANCE_BULLET = /^\s*-\s+.+/m;

export interface CurrentStepBlock {
  stepId?: string;
  stepIndex?: number;
  heading: string;
  body: string;
}

export interface CurrentStepSection {
  present: boolean;
  raw: string;
  blocks: CurrentStepBlock[];
}

export type CurrentStepValidation =
  | { ok: true }
  | { ok: false; reason: string; missing: string[]; extra: string[] };

function sectionText(planMarkdown: string): { present: boolean; raw: string } {
  const headingMatch = planMarkdown.match(CURRENT_STEP_HEADING);
  if (!headingMatch || headingMatch.index === undefined) {
    return { present: false, raw: "" };
  }
  const afterHeading = planMarkdown.slice(headingMatch.index + headingMatch[0].length);
  const nextMatch = afterHeading.match(NEXT_HEADING);
  const raw = nextMatch?.index !== undefined ? afterHeading.slice(0, nextMatch.index) : afterHeading;
  return { present: true, raw: raw.trim() };
}

export function parseCurrentStepSection(planMarkdown: string): CurrentStepSection {
  const { present, raw } = sectionText(planMarkdown);
  if (!present || raw.length === 0) {
    return { present, raw, blocks: [] };
  }

  const blocks: CurrentStepBlock[] = [];
  let current: { heading: string; lines: string[] } | null = null;

  const flush = (): void => {
    if (!current) return;
    const indexMatch = current.heading.match(BLOCK_HEADING);
    const idMatch = current.heading.match(EXPLICIT_ID);
    blocks.push({
      stepId: idMatch?.[1]?.trim(),
      stepIndex: indexMatch ? Number(indexMatch[1]) : undefined,
      heading: current.heading,
      body: current.lines.join("\n").trim(),
    });
    current = null;
  };

  for (const line of raw.split(/\r?\n/)) {
    if (BLOCK_HEADING.test(line.trim())) {
      flush();
      current = { heading: line.trim(), lines: [] };
      continue;
    }
    current?.lines.push(line);
  }
  flush();

  return { present, raw, blocks };
}

function resolveBlockStepId(block: CurrentStepBlock, steps: readonly PlanStep[]): string | undefined {
  if (block.stepId) {
    return block.stepId;
  }
  if (block.stepIndex === undefined) {
    return undefined;
  }
  return steps.find((step) => step.index === block.stepIndex)?.id;
}

function validateBlockBody(body: string): string | null {
  if (!body.trim()) {
    return "block body is empty";
  }
  if (!FILES_LINE.test(body)) {
    return "missing Files: line";
  }
  const acceptanceMatch = body.match(ACCEPTANCE_HEADING);
  if (!acceptanceMatch || acceptanceMatch.index === undefined) {
    return "missing Acceptance criteria heading";
  }
  const afterAcceptance = body.slice(acceptanceMatch.index + acceptanceMatch[0].length);
  if (!ACCEPTANCE_BULLET.test(afterAcceptance)) {
    return "Acceptance criteria has no bullet items";
  }
  return null;
}

export function listCurrentStepIds(planMarkdown: string): string[] {
  const steps = parsePlanDag(planMarkdown);
  const resolved = parseCurrentStepSection(planMarkdown)
    .blocks.map((block) => resolveBlockStepId(block, steps))
    .filter((id): id is string => id !== undefined);
  return [...new Set(resolved)];
}

export function findCurrentStepScope(
  planMarkdown: string,
  stepId: string,
): string | undefined {
  const steps = parsePlanDag(planMarkdown);
  const section = parseCurrentStepSection(planMarkdown);
  const block = section.blocks.find((candidate) => resolveBlockStepId(candidate, steps) === stepId);
  if (!block) {
    return undefined;
  }
  return block.body ? `${block.heading}\n${block.body}` : block.heading;
}

export function computeCurrentStepScopeHash(
  planMarkdown: string,
  waveStepIds: readonly string[],
): string {
  const steps = parsePlanDag(planMarkdown);
  const section = parseCurrentStepSection(planMarkdown);
  const sortedIds = [...waveStepIds].sort();
  const parts: string[] = [];
  for (const id of sortedIds) {
    const block = section.blocks.find((candidate) => resolveBlockStepId(candidate, steps) === id);
    parts.push(id, block?.body ?? "");
  }
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

export function validateCurrentStepAgainstWave(
  planMarkdown: string,
  waveStepIds: readonly string[],
): CurrentStepValidation {
  if (waveStepIds.length === 0) {
    return { ok: true };
  }

  const section = parseCurrentStepSection(planMarkdown);
  if (!section.present || section.blocks.length === 0) {
    return {
      ok: false,
      reason: `"## Current Step" is missing or empty while the scheduler is cooking ${waveStepIds.join(", ")}`,
      missing: [...waveStepIds],
      extra: [],
    };
  }

  const declared = new Set(listCurrentStepIds(planMarkdown));
  const wave = new Set(waveStepIds);
  const missing = waveStepIds.filter((id) => !declared.has(id));
  const extra = [...declared].filter((id) => !wave.has(id));

  if (missing.length > 0 || extra.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) {
      parts.push(`no scope declared for ${missing.join(", ")}`);
    }
    if (extra.length > 0) {
      parts.push(`declares steps outside the wave: ${extra.join(", ")}`);
    }

    return {
      ok: false,
      reason: `"## Current Step" ${parts.join("; ")} (scheduler wave: ${waveStepIds.join(", ")})`,
      missing,
      extra,
    };
  }

  const steps = parsePlanDag(planMarkdown);
  const bodyIssues: string[] = [];
  for (const waveId of waveStepIds) {
    const block = section.blocks.find((candidate) => resolveBlockStepId(candidate, steps) === waveId);
    if (!block) {
      bodyIssues.push(`${waveId}: no matching block`);
      continue;
    }
    const issue = validateBlockBody(block.body);
    if (issue) {
      bodyIssues.push(`${waveId}: ${issue}`);
    }
  }

  if (bodyIssues.length > 0) {
    return {
      ok: false,
      reason: `"## Current Step" contract invalid: ${bodyIssues.join("; ")} (scheduler wave: ${waveStepIds.join(", ")})`,
      missing: [],
      extra: [],
    };
  }

  return { ok: true };
}
