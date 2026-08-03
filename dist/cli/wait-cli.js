import { loadSessionById, resolveDishId, } from "../kitchen/state.js";
import { ensureServiceSummaryForTerminalDish } from "../kitchen/service-summary.js";
import { createWaitSupervisorState, decideAfterRunner, recordSessionProgress, } from "./wait-supervisor.js";
const TERMINAL_PHASES = new Set(["done", "failed"]);
function sleep(ms) {
    return new Promise((resolveSleep) => {
        setTimeout(resolveSleep, ms);
    });
}
function isTerminalPhase(phase) {
    return TERMINAL_PHASES.has(phase);
}
function printTerminalSummary(config, session) {
    const summary = ensureServiceSummaryForTerminalDish(config, session);
    if (summary) {
        process.stdout.write(summary.endsWith("\n") ? summary : `${summary}\n`);
    }
    else {
        console.error(`Service summary missing for settled dish ${session.sessionId}`);
        return 1;
    }
    return session.phase === "done" ? 0 : 1;
}
export async function runWaitCommand(config, resumeDish) {
    const dishId = resolveDishId(config, config.dishId);
    if (!dishId) {
        console.error(`No dish id (provide dishId or set ${config.kitchenDir}/CURRENT)`);
        return 1;
    }
    let session = loadSessionById(config, dishId);
    if (!session) {
        console.error(`Dish not found or missing session.json: ${dishId}`);
        return 1;
    }
    if (isTerminalPhase(session.phase)) {
        return printTerminalSummary(config, session);
    }
    if (!config.apiKey) {
        console.error("CURSOR_API_KEY is required to resume a non-terminal dish");
        return 1;
    }
    if (!resumeDish) {
        console.error("cook wait: resume runner not configured");
        return 1;
    }
    const supervisorState = createWaitSupervisorState();
    recordSessionProgress(supervisorState, session);
    const resumeOptions = {
        ...config,
        command: "run",
        resume: true,
        resumeSessionId: dishId,
        dishId,
        takeoverStale: config.takeoverStale ?? false,
    };
    while (!isTerminalPhase(session.phase)) {
        let outcome;
        try {
            const exitCode = await resumeDish(resumeOptions);
            outcome = { kind: "return", exitCode };
        }
        catch (error) {
            outcome = { kind: "throw", error };
        }
        const refreshed = loadSessionById(config, dishId);
        if (!refreshed) {
            console.error(`Dish session disappeared while waiting: ${dishId}`);
            return 1;
        }
        session = refreshed;
        if (isTerminalPhase(session.phase)) {
            return printTerminalSummary(config, session);
        }
        const decision = decideAfterRunner(config, supervisorState, session, outcome);
        if (decision.action === "fatal") {
            console.error(decision.message);
            return 1;
        }
        if (decision.action === "circuit-break") {
            console.error(decision.message);
            return 1;
        }
        if (decision.action === "backoff") {
            await sleep(decision.backoffMs);
        }
    }
    return printTerminalSummary(config, session);
}
//# sourceMappingURL=wait-cli.js.map