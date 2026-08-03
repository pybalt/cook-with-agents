import { Agent } from "@cursor/sdk";
import { log } from "../../kitchen/state.js";
import { RecoverableSessionError } from "../../agents/errors.js";
import { isRecoverableCursorError, toCookFatalError, toCookResumeFatalError, toRecoverableSessionError, } from "./cursor-errors.js";
import { agentLocalOptions, modelLabel, recordUsage } from "./cursor-shared.js";
async function clearActiveRuns(config, agentId) {
    const listOptions = agentLocalOptions(config);
    let runs;
    try {
        runs = await Agent.listRuns(agentId, listOptions);
    }
    catch (err) {
        log(config, null, `could not list cook runs: ${err instanceof Error ? err.message : String(err)}`);
        return;
    }
    for (const run of runs.items) {
        if (run.status !== "running")
            continue;
        log(config, null, `cancelling active cook run ${run.id}`);
        try {
            if (run.supports("cancel")) {
                await run.cancel();
            }
            else {
                await Agent.cancelRun(run.id, listOptions);
            }
            if (run.supports("wait")) {
                await run.wait();
            }
        }
        catch (err) {
            log(config, null, `cancel/wait for run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}
export class CursorCookSession {
    config;
    params;
    agent = null;
    existingSessionId;
    constructor(config, params) {
        this.config = config;
        this.params = params;
        this.existingSessionId = params.existingSessionId;
    }
    agentOptions() {
        return {
            apiKey: this.config.apiKey,
            model: this.config.cook,
            local: { cwd: this.config.cwd, settingSources: [] },
        };
    }
    notifySessionId(sessionId) {
        this.params.onSessionIdChange?.(sessionId);
    }
    async disposeAgent() {
        const agent = this.agent;
        if (!agent)
            return;
        this.agent = null;
        this.existingSessionId = undefined;
        try {
            await agent[Symbol.asyncDispose]();
        }
        catch {
        }
        this.notifySessionId(undefined);
    }
    async createFreshAgent(reason) {
        log(this.config, null, reason);
        await this.disposeAgent();
        this.existingSessionId = undefined;
        try {
            this.agent = await Agent.create(this.agentOptions());
        }
        catch (err) {
            throw toCookFatalError(err);
        }
        this.notifySessionId(this.agent.agentId);
    }
    async open() {
        if (this.agent)
            return;
        if (this.existingSessionId && this.config.persistExecutorSession) {
            log(this.config, null, `resuming cook (${modelLabel(this.config.cook)}) agent ${this.existingSessionId}`);
            try {
                this.agent = await Agent.resume(this.existingSessionId, this.agentOptions());
                await clearActiveRuns(this.config, this.agent.agentId);
                return;
            }
            catch (err) {
                if (!isRecoverableCursorError(err)) {
                    throw toCookResumeFatalError(err);
                }
                const recoverable = toRecoverableSessionError(err);
                await this.createFreshAgent(`cook resume failed (${recoverable.message}); creating new cook agent`);
                return;
            }
        }
        log(this.config, null, `starting cook (${modelLabel(this.config.cook)}) session`);
        try {
            this.agent = await Agent.create(this.agentOptions());
        }
        catch (err) {
            throw toCookFatalError(err);
        }
        this.notifySessionId(this.agent.agentId);
    }
    get sessionId() {
        return this.agent?.agentId;
    }
    async runPrompt(prompt) {
        if (!this.agent)
            throw new Error("cook not initialized");
        try {
            await clearActiveRuns(this.config, this.agent.agentId);
            log(this.config, null, `cook (${modelLabel(this.config.cook)}) running`);
            const run = await this.agent.send(prompt);
            for await (const _event of run.stream()) {
            }
            const result = await run.wait();
            if (result.status === "error") {
                throw new Error(`cook run failed: ${result.result ?? result.id}`);
            }
            recordUsage(this.config, "cook", result, this.params.hooks);
            return result.result ?? "";
        }
        catch (err) {
            if (isRecoverableCursorError(err)) {
                throw toRecoverableSessionError(err);
            }
            throw toCookFatalError(err);
        }
    }
    async send(prompt) {
        await this.open();
        if (!this.agent)
            throw new Error("cook not initialized");
        try {
            return await this.runPrompt(prompt);
        }
        catch (err) {
            if (!(err instanceof RecoverableSessionError))
                throw err;
            await this.createFreshAgent(`cook send failed (${err.message}); creating new cook agent`);
            return await this.runPrompt(prompt);
        }
    }
    async cancelActiveRun() {
        if (!this.agent)
            return;
        await clearActiveRuns(this.config, this.agent.agentId);
    }
    async close() {
        await this.disposeAgent();
    }
}
//# sourceMappingURL=cursor-cook-session.js.map