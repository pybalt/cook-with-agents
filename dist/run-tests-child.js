import { parseTestCommandArgv } from "./config.js";
import { spawnCommandSync } from "./spawn-command.js";
function runTestsOnce(payload) {
    const argv = parseTestCommandArgv(payload.testCommand);
    const [command, ...args] = argv;
    const result = spawnCommandSync(command, args, {
        cwd: payload.cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 10 * 1024 * 1024,
    });
    const stdout = result.stdout ?? "";
    const stderr = result.stderr ?? "";
    if (result.error) {
        const message = result.error.message;
        return {
            exitCode: 1,
            stdout,
            stderr: stderr || message,
            combined: [stdout, stderr, message].filter(Boolean).join("\n"),
        };
    }
    const exitCode = result.status ?? 1;
    if (exitCode === 0) {
        return { exitCode: 0, stdout, stderr: "", combined: stdout };
    }
    return {
        exitCode,
        stdout,
        stderr,
        combined: [stdout, stderr].filter(Boolean).join("\n"),
    };
}
const payload = JSON.parse(process.argv[2] ?? "{}");
process.stdout.write(JSON.stringify(runTestsOnce(payload)));
//# sourceMappingURL=run-tests-child.js.map