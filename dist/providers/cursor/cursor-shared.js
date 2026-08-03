import { log } from "../../kitchen/state.js";
import { extractUsage, formatUsageLine, } from "../../types/usage.js";
export function recordUsage(config, role, result, hooks) {
    if (hooks?.logUsage === false)
        return;
    const usage = extractUsage(result);
    log(config, null, formatUsageLine(role, usage));
    hooks?.onUsage?.(role, usage);
}
export function modelLabel(model) {
    const params = model.params?.map((p) => `${p.id}=${p.value}`).join(", ");
    return params ? `${model.id} (${params})` : model.id;
}
export function agentLocalOptions(config) {
    return { runtime: "local", cwd: config.cwd };
}
//# sourceMappingURL=cursor-shared.js.map