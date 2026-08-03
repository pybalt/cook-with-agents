import { Agent, AgentBusyError, AgentNotFoundError, CursorAgentError, } from "@cursor/sdk";
import { log } from "./kitchen/state.js";
import { extractUsage, formatUsageLine, } from "./types/usage.js";
function recordUsage(config, role, result, hooks) {
    if (hooks?.logUsage === false)
        return;
    const usage = extractUsage(result);
    log(config, null, formatUsageLine(role, usage));
    hooks?.onUsage?.(role, usage);
}
function modelLabel(model) {
    const params = model.params?.map((p) => `${p.id}=${p.value}`).join(", ");
    return params ? `${model.id} (${params})` : model.id;
}
function agentLocalOptions(config) {
    return { runtime: "local", cwd: config.cwd };
}
function isAgentBusyError(err) {
    if (err instanceof AgentBusyError)
        return true;
    const message = err instanceof Error ? err.message : String(err);
    return /agent already has active run/i.test(message);
}
function isStaleAgentError(err) {
    if (err instanceof AgentNotFoundError)
        return true;
    const message = err instanceof Error ? err.message : String(err);
    return /agent not found|not found|stale/i.test(message);
}
function isRecoverableCookError(err) {
    return isAgentBusyError(err) || isStaleAgentError(err);
}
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
export async function runChef(config, prompt, hooks) {
    log(config, null, `chef (${modelLabel(config.chef)}) running`);
    try {
        const result = await Agent.prompt(prompt, {
            apiKey: config.apiKey,
            model: config.chef,
            local: { cwd: config.cwd, settingSources: [] },
        });
        if (result.status === "error") {
            throw new Error(`chef run failed: ${result.result ?? result.id}`);
        }
        recordUsage(config, "chef", result, hooks);
        return result.result ?? "";
    }
    catch (err) {
        if (err instanceof CursorAgentError) {
            throw new Error(`chef startup failed: ${err.message}`);
        }
        throw err;
    }
}
export class CookSession {
    config;
    existingAgentId;
    onAgentIdChange;
    hooks;
    agent = null;
    constructor(config, existingAgentId, onAgentIdChange, hooks) {
        this.config = config;
        this.existingAgentId = existingAgentId;
        this.onAgentIdChange = onAgentIdChange;
        this.hooks = hooks;
    }
    agentOptions() {
        return {
            apiKey: this.config.apiKey,
            model: this.config.cook,
            local: { cwd: this.config.cwd, settingSources: [] },
        };
    }
    notifyAgentId(agentId) {
        this.onAgentIdChange?.(agentId);
    }
    async disposeAgent() {
        const agent = this.agent;
        if (!agent)
            return;
        this.agent = null;
        try {
            await agent[Symbol.asyncDispose]();
        }
        catch {
        }
    }
    async createFreshAgent(reason) {
        log(this.config, null, reason);
        await this.disposeAgent();
        this.existingAgentId = undefined;
        this.agent = await Agent.create(this.agentOptions());
        this.notifyAgentId(this.agent.agentId);
    }
    async open() {
        if (this.agent)
            return;
        if (this.existingAgentId && this.config.persistExecutorSession) {
            log(this.config, null, `resuming cook (${modelLabel(this.config.cook)}) agent ${this.existingAgentId}`);
            try {
                this.agent = await Agent.resume(this.existingAgentId, this.agentOptions());
                await clearActiveRuns(this.config, this.agent.agentId);
                return;
            }
            catch (err) {
                if (!isRecoverableCookError(err)) {
                    if (err instanceof CursorAgentError) {
                        throw new Error(`cook resume failed: ${err.message}`);
                    }
                    throw err;
                }
                await this.createFreshAgent(`cook resume failed (${err instanceof Error ? err.message : String(err)}); creating new cook agent`);
                return;
            }
        }
        log(this.config, null, `starting cook (${modelLabel(this.config.cook)}) session`);
        this.agent = await Agent.create(this.agentOptions());
        this.notifyAgentId(this.agent.agentId);
    }
    get agentId() {
        return this.agent?.agentId;
    }
    async runPrompt(prompt) {
        if (!this.agent)
            throw new Error("cook not initialized");
        await clearActiveRuns(this.config, this.agent.agentId);
        log(this.config, null, `cook (${modelLabel(this.config.cook)}) running`);
        const run = await this.agent.send(prompt);
        for await (const _event of run.stream()) {
        }
        const result = await run.wait();
        if (result.status === "error") {
            throw new Error(`cook run failed: ${result.result ?? result.id}`);
        }
        recordUsage(this.config, "cook", result, this.hooks);
        return result.result ?? "";
    }
    async send(prompt) {
        await this.open();
        if (!this.agent)
            throw new Error("cook not initialized");
        try {
            return await this.runPrompt(prompt);
        }
        catch (err) {
            if (!isRecoverableCookError(err))
                throw err;
            await this.createFreshAgent(`cook send failed (${err instanceof Error ? err.message : String(err)}); creating new cook agent`);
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
//# sourceMappingURL=agents.js.map