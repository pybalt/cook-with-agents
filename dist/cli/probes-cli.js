import { formatDishesList, formatStatusSummary, printStatus as printDishStatus, toDishListRows, } from "./sessions-cli.js";
import { loadSession } from "../kitchen/state.js";
import { listProbeSummaries, loadProbe, probeHarnessRelativePath, readCurrentProbeId, } from "../probe/probe-state.js";
export function investigateWebSearchError(providerId, capabilities) {
    if (!capabilities.webSearch) {
        return `provider "${providerId}" has no web search; cook investigate requires it`;
    }
    return null;
}
export function toProbeListRows(summaries) {
    return summaries.map((summary) => ({
        id: summary.id,
        mtimeMs: summary.mtimeMs,
        phase: summary.phase,
        brief: summary.brief,
        isCurrent: summary.isCurrent,
    }));
}
export function formatProbesList(rows) {
    if (rows.length === 0) {
        return "(no probes)";
    }
    return rows
        .map((row) => {
        const marker = row.isCurrent ? "* " : "  ";
        const phase = row.phase ?? "-";
        const brief = row.brief ?? "-";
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
export function buildProbeStatusSummary(config, probe) {
    const probeId = probe.probeId;
    return {
        probeId,
        phase: probe.phase,
        anglesPlanned: probe.angles?.length ?? 0,
        anglesCompleted: probe.completedAngleIds?.length ?? 0,
        anglesBlocked: probe.blockedAngleIds?.length ?? 0,
        findingsPath: probe.findingsPath ?? probeHarnessRelativePath(config, probeId, "FINDINGS.md"),
        briefPath: probeHarnessRelativePath(config, probeId, "BRIEF.md"),
        sessionPath: probeHarnessRelativePath(config, probeId, "session.json"),
    };
}
export function formatProbeStatusSummary(summary) {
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
    lines.push(`brief=${summary.briefPath}`, `sessionJson=${summary.sessionPath}`);
    return lines.join("\n");
}
export function resolveStatusKind(config) {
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
export function printProbes(config) {
    const rows = toProbeListRows(listProbeSummaries(config));
    console.log(formatProbesList(rows));
}
export function printProbeStatus(config) {
    const currentId = readCurrentProbeId(config);
    if (!currentId) {
        console.error(`No CURRENT_PROBE (${config.kitchenDir}/CURRENT_PROBE missing or empty)`);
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
export function printResolvedStatus(config) {
    const kind = resolveStatusKind(config);
    if (kind === "probe") {
        return printProbeStatus(config);
    }
    return printDishStatus(config);
}
export { formatDishesList, formatStatusSummary, toDishListRows, };
//# sourceMappingURL=probes-cli.js.map