import { existsSync } from "node:fs";
import type { ProviderCapabilities } from "../agents/provider.js";
import {
  formatDishesList,
  formatStatusSummary,
  printStatus as printDishStatus,
  toDishListRows,
} from "./sessions-cli.js";
import { loadSession } from "../kitchen/state.js";
import {
  listProbeSummaries,
  loadProbe,
  probeHarnessRelativePath,
  probePathFor,
  readCurrentProbeId,
} from "../probe/probe-state.js";
import type { ProbePhase, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, GrillRunOptions } from "../types/types.js";
import type { ProbeSummary } from "../probe/probe-state.js";

type StatusCliConfig = GrillConfig & Pick<GrillRunOptions, "statusKind">;

export interface ProbeListRow {
  id: string;
  mtimeMs: number;
  phase?: ProbePhase;
  brief?: string;
  isCurrent: boolean;
}

export interface ProbeStatusSummary {
  probeId: string;
  phase: ProbePhase;
  anglesPlanned: number;
  anglesCompleted: number;
  anglesBlocked: number;
  findingsPath?: string;
  briefPath: string;
  sessionPath: string;
}

export function investigateWebSearchError(
  providerId: string,
  capabilities: ProviderCapabilities,
): string | null {
  if (!capabilities.webSearch) {
    return `provider "${providerId}" has no web search; cook investigate requires it`;
  }
  return null;
}

export function toProbeListRows(summaries: ProbeSummary[]): ProbeListRow[] {
  return summaries.map((summary) => ({
    id: summary.id,
    mtimeMs: summary.mtimeMs,
    phase: summary.phase,
    brief: summary.brief,
    isCurrent: summary.isCurrent,
  }));
}

function formatBriefCell(brief: string | undefined): string {
  if (!brief) {
    return "-";
  }
  const firstLine = brief.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

export function formatProbesList(rows: ProbeListRow[]): string {
  if (rows.length === 0) {
    return "(no probes)";
  }

  return rows
    .map((row) => {
      const marker = row.isCurrent ? "* " : "  ";
      const phase = row.phase ?? "-";
      const brief = formatBriefCell(row.brief);
      const mtime = new Date(row.mtimeMs).toISOString();
      return [
        `${marker}${row.id}`,
        `mtime=${mtime}`,
        `phase=${phase}`,
        `brief=${brief}`,
      ].join("  ");
    })
    .join("\n");
}

function resolveFindingsPath(
  config: GrillConfig,
  probe: ProbeSessionState,
): string | undefined {
  if (probe.findingsPath) {
    return probe.findingsPath;
  }
  const relative = probeHarnessRelativePath(config, probe.probeId, "FINDINGS.md");
  if (probe.phase === "done" || probe.phase === "synthesize") {
    return relative;
  }
  return existsSync(probePathFor(config, probe.probeId, "FINDINGS.md"))
    ? relative
    : undefined;
}

export function buildProbeStatusSummary(
  config: GrillConfig,
  probe: ProbeSessionState,
): ProbeStatusSummary {
  const probeId = probe.probeId;
  return {
    probeId,
    phase: probe.phase,
    anglesPlanned: probe.angles?.length ?? 0,
    anglesCompleted: probe.completedAngleIds?.length ?? 0,
    anglesBlocked: probe.blockedAngleIds?.length ?? 0,
    findingsPath: resolveFindingsPath(config, probe),
    briefPath: probeHarnessRelativePath(config, probeId, "BRIEF.md"),
    sessionPath: probeHarnessRelativePath(config, probeId, "session.json"),
  };
}

export function formatProbeStatusSummary(summary: ProbeStatusSummary): string {
  const lines = [
    `probe=${summary.probeId}`,
    `phase=${summary.phase}`,
    `anglesPlanned=${summary.anglesPlanned}`,
    `anglesCompleted=${summary.anglesCompleted}`,
    `anglesBlocked=${summary.anglesBlocked}`,
  ];
  if (summary.findingsPath) {
    lines.push(`findings=${summary.findingsPath}`);
  }
  lines.push(
    `brief=${summary.briefPath}`,
    `sessionJson=${summary.sessionPath}`,
  );
  return lines.join("\n");
}

export function resolveStatusKind(config: StatusCliConfig): "dish" | "probe" {
  if (config.statusKind === "dish" || config.statusKind === "probe") {
    return config.statusKind;
  }

  const dish = loadSession(config);
  const probe = loadProbe(config);

  if (dish && probe) {
    return dish.updatedAt >= probe.updatedAt ? "dish" : "probe";
  }
  if (probe) {
    return "probe";
  }
  return "dish";
}

export function printProbes(config: GrillConfig): void {
  const rows = toProbeListRows(listProbeSummaries(config));
  console.log(formatProbesList(rows));
}

export function printProbeStatus(config: GrillConfig): number {
  const currentId = readCurrentProbeId(config);
  if (!currentId) {
    console.error(
      `No CURRENT_PROBE (${config.kitchenDir}/CURRENT_PROBE missing or empty)`,
    );
    return 1;
  }

  const probe = loadProbe(config);
  if (!probe) {
    console.error(`CURRENT_PROBE missing session.json: ${currentId}`);
    return 1;
  }

  console.log(formatProbeStatusSummary(buildProbeStatusSummary(config, probe)));
  return 0;
}

export function printResolvedStatus(config: StatusCliConfig): number {
  const kind = resolveStatusKind(config);
  if (kind === "probe") {
    return printProbeStatus(config);
  }
  return printDishStatus(config);
}

export {
  formatDishesList,
  formatStatusSummary,
  toDishListRows,
};
