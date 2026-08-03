import { Agent } from "@cursor/sdk";
import { log } from "../../kitchen/state.js";
import { modelLabel, recordUsage } from "./cursor-shared.js";
import { classifyProviderError, toChefStartupFatalError, toRecoverableSessionError, } from "./cursor-errors.js";
export async function runCursorChef(config, prompt, hooks) {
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
        if (classifyProviderError(err) === "recoverable") {
            throw toRecoverableSessionError(err);
        }
        throw toChefStartupFatalError(err);
    }
}
//# sourceMappingURL=cursor-chef.js.map