import { harnessRelativePath, listSessionSummaries, loadSession, readCurrentSessionId, } from "./kitchen/state.js";
export function toDishListRows(summaries) {
    return summaries.map((summary) => ({
        id: summary.id,
        mtimeMs: summary.mtimeMs,
        phase: summary.phase,
        lastVerdict: summary.lastVerdict,
        isCurrent: summary.isCurrent,
    }));
}
export function formatDishesList(rows) {
    if (rows.length === 0) {
        return "(no dishes)";
    }
    return rows
        .map((row) => {
        const marker = row.isCurrent ? "* " : "  ";
        const phase = row.phase ?? "-";
        const verdict = row.lastVerdict ?? "-";
        const mtime = new Date(row.mtimeMs).toISOString();
        return `${marker}${row.id}  mtime=${mtime}  phase=${phase}  lastVerdict=${verdict}`;
    })
        .join("\n");
}
export function formatStatusSummary(summary) {
    const verdict = summary.lastVerdict ?? "-";
    return [
        `dish=${summary.dishId}`,
        `phase=${summary.phase}`,
        `sliceIndex=${summary.sliceIndex}`,
        `lastVerdict=${verdict}`,
        `iteration=${summary.iteration}`,
        `spec=${summary.specPath}`,
        `plan=${summary.planPath}`,
        `review=${summary.reviewPath}`,
        `sessionJson=${summary.sessionPath}`,
    ].join("\n");
}
export function buildStatusSummary(config, session) {
    const dishId = session.sessionId;
    return {
        dishId,
        phase: session.phase,
        sliceIndex: session.sliceIndex,
        lastVerdict: session.lastVerdict,
        iteration: session.iteration,
        specPath: harnessRelativePath(config, dishId, "SPEC.md"),
        planPath: harnessRelativePath(config, dishId, "PLAN.md"),
        reviewPath: harnessRelativePath(config, dishId, "REVIEW.md"),
        sessionPath: harnessRelativePath(config, dishId, "session.json"),
    };
}
export function printDishes(config) {
    const rows = toDishListRows(listSessionSummaries(config));
    console.log(formatDishesList(rows));
}
export function printStatus(config) {
    const currentId = readCurrentSessionId(config);
    if (!currentId) {
        console.error(`No CURRENT dish (${config.kitchenDir}/CURRENT missing or empty)`);
        return 1;
    }
    const session = loadSession(config);
    if (!session) {
        console.error(`CURRENT dish missing session.json: ${currentId}`);
        return 1;
    }
    console.log(formatStatusSummary(buildStatusSummary(config, session)));
    return 0;
}
//# sourceMappingURL=sessions-cli.js.map