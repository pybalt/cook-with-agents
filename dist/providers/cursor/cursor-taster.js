import { Agent } from "@cursor/sdk";
import { log } from "../../kitchen/state.js";
import { modelLabel, recordUsage } from "./cursor-shared.js";
import { classifyProviderError, toProviderStartupFatalError, toRecoverableSessionError, } from "./cursor-errors.js";
export async function runCursorTaster(config, prompt, hooks) {
    const model = config.taster ?? config.cook;
    log(config, null, `taster (${modelLabel(model)}) running`);
    try {
        const result = await Agent.prompt(prompt, {
            apiKey: config.apiKey,
            model,
            local: { cwd: config.cwd, settingSources: [] },
        });
        if (result.status === "error") {
            throw new Error(`taster run failed: ${result.result ?? result.id}`);
        }
        recordUsage(config, "taster", result, hooks);
        return result.result ?? "";
    }
    catch (err) {
        if (classifyProviderError(err) === "recoverable") {
            throw toRecoverableSessionError(err);
        }
        throw toProviderStartupFatalError(err, "taster");
    }
}
//# sourceMappingURL=cursor-taster.js.map