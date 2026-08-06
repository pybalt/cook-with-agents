import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { MergeVerdict } from "../loop/merge-audit-stub.js";
import type { GrillConfig, Verdict } from "../types/types.js";
import { pathFor } from "./state.js";
import { writeFileAtomic } from "./service-summary.js";

const ACCEPT_FILE = "accept.json";

const cliEntryJs = fileURLToPath(new URL("../cli.js", import.meta.url));
const cliEntryTs = fileURLToPath(new URL("../cli.ts", import.meta.url));

export type MergeAcceptSignal = {
  kind: "merge";
  scope: "child" | "parent";
  stepId?: string;
  verdict: MergeVerdict;
  at: string;
};

export type ReviewAcceptSignal = {
  kind: "review";
  verdict: Verdict;
  at: string;
};

export type AcceptSignal = MergeAcceptSignal | ReviewAcceptSignal;

export function acceptSignalPath(config: GrillConfig, sessionId: string): string {
  return pathFor(config, sessionId, ACCEPT_FILE);
}

export function clearAcceptSignal(config: GrillConfig, sessionId: string): void {
  const path = acceptSignalPath(config, sessionId);
  if (!existsSync(path)) {
    return;
  }
  try {
    unlinkSync(path);
  } catch {
  }
}

export function writeAcceptSignal(
  config: GrillConfig,
  sessionId: string,
  signal: AcceptSignal,
): string {
  const path = acceptSignalPath(config, sessionId);
  writeFileAtomic(path, `${JSON.stringify(signal, null, 2)}\n`);
  return path;
}

export function readAcceptSignal(
  config: GrillConfig,
  sessionId: string,
): AcceptSignal | null {
  const path = acceptSignalPath(config, sessionId);
  if (!existsSync(path)) {
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parseAcceptSignal(raw);
  } catch {
    return null;
  }
}

export function consumeMergeAcceptSignal(
  config: GrillConfig,
  sessionId: string,
  scope: "child" | "parent",
  stepId?: string,
): MergeAcceptSignal | null {
  const signal = readAcceptSignal(config, sessionId);
  if (!signal || signal.kind !== "merge") {
    return null;
  }
  if (signal.scope !== scope) {
    return null;
  }
  if (scope === "child" && signal.stepId !== stepId) {
    return null;
  }
  clearAcceptSignal(config, sessionId);
  return signal;
}

export function consumeReviewAcceptSignal(
  config: GrillConfig,
  sessionId: string,
): ReviewAcceptSignal | null {
  const signal = readAcceptSignal(config, sessionId);
  if (!signal || signal.kind !== "review") {
    return null;
  }
  clearAcceptSignal(config, sessionId);
  return signal;
}

export function resolveCookCliEntry(): string {
  if (existsSync(cliEntryJs)) {
    return cliEntryJs;
  }
  if (existsSync(cliEntryTs)) {
    return cliEntryTs;
  }
  return process.argv[1] ?? cliEntryJs;
}

export function quoteShellArg(arg: string): string {
  if (process.platform === "win32") {
    if (!/[\s"&<>|^()]/.test(arg)) {
      return arg;
    }
    return `"${arg.replace(/"/g, '""')}"`;
  }
  if (/^[a-zA-Z0-9_./:=+-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function buildMergeAcceptCommand(options: {
  sourceCheckout: string;
  dishId: string;
  scope: "child" | "parent";
  stepId?: string;
  verdict?: MergeVerdict;
}): string {
  const args = [
    process.execPath,
    resolveCookCliEntry(),
    "accept",
    "--cwd",
    options.sourceCheckout,
    "--dish",
    options.dishId,
    "merge",
    "--scope",
    options.scope,
  ];
  if (options.scope === "child") {
    if (!options.stepId) {
      throw new Error("buildMergeAcceptCommand requires stepId for child scope");
    }
    args.push("--step", options.stepId);
  }
  if (options.verdict && options.verdict !== "PASS") {
    args.push("--verdict", options.verdict);
  }
  return args.map(quoteShellArg).join(" ");
}

export function buildReviewAcceptCommand(options: {
  sourceCheckout: string;
  dishId: string;
  verdict: Verdict;
}): string {
  const args = [
    process.execPath,
    resolveCookCliEntry(),
    "accept",
    "--cwd",
    options.sourceCheckout,
    "--dish",
    options.dishId,
    "review",
    "--verdict",
    options.verdict,
  ];
  return args.map(quoteShellArg).join(" ");
}

function parseAcceptSignal(raw: unknown): AcceptSignal | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const at = typeof record.at === "string" ? record.at : new Date().toISOString();
  if (record.kind === "merge") {
    const scope = record.scope;
    if (scope !== "child" && scope !== "parent") {
      return null;
    }
    const verdict = parseMergeVerdictToken(record.verdict);
    if (!verdict) {
      return null;
    }
    const stepId = typeof record.stepId === "string" ? record.stepId : undefined;
    if (scope === "child" && !stepId) {
      return null;
    }
    return { kind: "merge", scope, stepId, verdict, at };
  }
  if (record.kind === "review") {
    const verdict = parseReviewVerdictToken(record.verdict);
    if (!verdict) {
      return null;
    }
    return { kind: "review", verdict, at };
  }
  return null;
}

function parseMergeVerdictToken(value: unknown): MergeVerdict | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toUpperCase();
  if (normalized === "PASS" || normalized === "FIX" || normalized === "ROLLBACK_RANK") {
    return normalized;
  }
  return null;
}

function parseReviewVerdictToken(value: unknown): Verdict | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toUpperCase();
  if (normalized === "PASS" || normalized === "FAIL" || normalized === "DONE") {
    return normalized;
  }
  return null;
}
