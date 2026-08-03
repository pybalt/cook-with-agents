import { spawnSync, } from "node:child_process";
export const COMMAND_TIMEOUT_MS = 600_000;
export function spawnCommandSync(command, args, options) {
    const opts = {
        ...options,
        shell: false,
        timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
    };
    let result = spawnSync(command, args, opts);
    if (process.platform !== "win32" || !result.error) {
        return result;
    }
    const code = result.error.code;
    if (code === "ENOENT" || (code === "EINVAL" && /\.(cmd|bat)$/i.test(command))) {
        return spawnSync("cmd", ["/c", command, ...args], opts);
    }
    return result;
}
//# sourceMappingURL=spawn-command.js.map