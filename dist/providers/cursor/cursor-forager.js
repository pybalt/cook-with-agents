import { Agent } from "@cursor/sdk";
import { log } from "../../kitchen/state.js";
import { modelLabel, recordUsage } from "./cursor-shared.js";
import { classifyProviderError, toProviderStartupFatalError, toRecoverableSessionError, } from "./cursor-errors.js";
export async function runCursorForager(config, params) {
    const model = config.forager ?? config.cook;
    log(config, null, `forager (${modelLabel(model)}, ${params.source}) running`);
    try {
        const result = await Agent.prompt(params.prompt, {
            apiKey: config.apiKey,
            model,
            local: { cwd: params.cwd, settingSources: [] },
        });
        if (result.status === "error") {
            throw new Error(`forager run failed: ${result.result ?? result.id}`);
        }
        recordUsage(config, "forager", result, params.hooks);
        return result.result ?? "";
    }
    catch (err) {
        if (classifyProviderError(err) === "recoverable") {
            throw toRecoverableSessionError(err);
        }
        throw toProviderStartupFatalError(err, "forager");
    }
}
//# sourceMappingURL=cursor-forager.js.map