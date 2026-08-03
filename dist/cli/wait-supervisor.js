import { classifyFailure } from "../agents/failure-taxonomy.js";
import { transportBackoffMs } from "../loop/transport-retry.js";
export function progressFingerprint(session) {
    return {
        phase: session.phase,
        sliceIndex: session.sliceIndex,
        iteration: session.iteration,
        updatedAt: session.updatedAt,
    };
}
export function fingerprintKey(fp) {
    return `${fp.phase}:${fp.sliceIndex}:${fp.iteration}`;
}
export function planProgressKey(fp) {
    return String(fp.sliceIndex);
}
export function createWaitSupervisorState() {
    return {
        restartsWithoutProgress: 0,
        restartsWithoutPlanProgress: 0,
        lastFingerprint: null,
        lastPlanKey: null,
        transportAttempt: 0,
    };
}
export function computeSupervisorBackoffMs(attempt, maxMs) {
    const base = transportBackoffMs(attempt);
    if (maxMs !== undefined && maxMs > 0) {
        return Math.min(base, maxMs);
    }
    return base;
}
export function classifyRunnerOutcome(outcome) {
    if (outcome.kind === "throw") {
        return classifyFailure(outcome.error);
    }
    if (outcome.exitCode !== 0) {
        return "operational";
    }
    return "ok";
}
export function classifyWaitOutcome(outcome, session) {
    const runnerClass = classifyRunnerOutcome(outcome);
    if (runnerClass !== "ok") {
        return runnerClass;
    }
    if (session.recovery?.cause === "transport") {
        return "transport";
    }
    return "ok";
}
export function maxRestartsWithoutProgress(config) {
    return config.maxSupervisorRestartsWithoutProgress ?? 5;
}
export function maxRestartsWithoutPlanProgress(config) {
    return config.maxSupervisorRestartsWithoutPlanProgress ?? 10;
}
export function recordSessionProgress(state, session) {
    const snapshot = progressFingerprint(session);
    const fp = fingerprintKey(snapshot);
    const planKey = planProgressKey(snapshot);
    if (state.lastFingerprint === null) {
        state.lastFingerprint = fp;
        state.lastPlanKey = planKey;
        return {
            progressed: false,
            restartsWithoutProgress: 0,
            planProgressed: false,
            restartsWithoutPlanProgress: 0,
        };
    }
    if (planKey !== state.lastPlanKey) {
        state.lastPlanKey = planKey;
        state.restartsWithoutPlanProgress = 0;
    }
    else {
        state.restartsWithoutPlanProgress += 1;
    }
    const planProgressed = state.restartsWithoutPlanProgress === 0;
    if (fp !== state.lastFingerprint) {
        state.lastFingerprint = fp;
        state.restartsWithoutProgress = 0;
        state.transportAttempt = 0;
        return {
            progressed: true,
            restartsWithoutProgress: 0,
            planProgressed,
            restartsWithoutPlanProgress: state.restartsWithoutPlanProgress,
        };
    }
    state.restartsWithoutProgress += 1;
    return {
        progressed: false,
        restartsWithoutProgress: state.restartsWithoutProgress,
        planProgressed,
        restartsWithoutPlanProgress: state.restartsWithoutPlanProgress,
    };
}
function circuitBreakMessage(config) {
    const max = maxRestartsWithoutProgress(config);
    return `cook wait: exceeded maxSupervisorRestartsWithoutProgress (${max}) without session progress`;
}
function planCircuitBreakMessage(config) {
    const max = maxRestartsWithoutPlanProgress(config);
    return `cook wait: exceeded maxSupervisorRestartsWithoutPlanProgress (${max}) — the dish kept iterating without completing a plan step`;
}
function fatalMessage(outcome, failureClass) {
    if (outcome.kind === "throw") {
        const detail = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
        return `cook wait: unrecoverable ${failureClass} error: ${detail}`;
    }
    return `cook wait: resume runner exited ${outcome.exitCode} (${failureClass})`;
}
export function decideAfterRunner(config, state, session, outcome) {
    const progress = recordSessionProgress(state, session);
    const max = maxRestartsWithoutProgress(config);
    const planMax = maxRestartsWithoutPlanProgress(config);
    const failureClass = classifyWaitOutcome(outcome, session);
    if (failureClass === "transport") {
        if (progress.restartsWithoutProgress >= max) {
            return { action: "circuit-break", message: circuitBreakMessage(config) };
        }
        if (progress.restartsWithoutPlanProgress >= planMax) {
            return { action: "circuit-break", message: planCircuitBreakMessage(config) };
        }
        state.transportAttempt += 1;
        return {
            action: "backoff",
            backoffMs: computeSupervisorBackoffMs(state.transportAttempt, config.supervisorBackoffMaxMs),
        };
    }
    if (failureClass !== "ok") {
        return { action: "fatal", message: fatalMessage(outcome, failureClass) };
    }
    if (progress.restartsWithoutProgress >= max) {
        return { action: "circuit-break", message: circuitBreakMessage(config) };
    }
    if (progress.restartsWithoutPlanProgress >= planMax) {
        return { action: "circuit-break", message: planCircuitBreakMessage(config) };
    }
    return { action: "continue" };
}
//# sourceMappingURL=wait-supervisor.js.map