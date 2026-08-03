const OUTPUT_TRUNCATE = 2000;
function truncate(text) {
    if (text.length <= OUTPUT_TRUNCATE)
        return text;
    return `${text.slice(0, OUTPUT_TRUNCATE)}… (truncated, ${text.length} chars total)`;
}
function isTestResult(value) {
    if (!value || typeof value !== "object")
        return false;
    const candidate = value;
    return (typeof candidate.exitCode === "number" &&
        typeof candidate.stdout === "string" &&
        typeof candidate.stderr === "string" &&
        typeof candidate.combined === "string");
}
export function parseRunTestsChildOutput(stdout, stderr) {
    const trimmed = stdout.trim();
    if (!trimmed) {
        return {
            exitCode: 1,
            stdout: "",
            stderr,
            combined: [stderr, "run-tests-child produced no output"].filter(Boolean).join("\n"),
        };
    }
    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const parts = [
            `run-tests-child returned invalid JSON: ${message}`,
            stdout ? `stdout: ${truncate(stdout)}` : "",
            stderr ? `stderr: ${truncate(stderr)}` : "",
        ].filter(Boolean);
        return {
            exitCode: 1,
            stdout,
            stderr,
            combined: parts.join("\n"),
        };
    }
    if (!isTestResult(parsed)) {
        const parts = [
            "run-tests-child returned JSON that is not a TestResult",
            stdout ? `stdout: ${truncate(stdout)}` : "",
            stderr ? `stderr: ${truncate(stderr)}` : "",
        ].filter(Boolean);
        return {
            exitCode: 1,
            stdout,
            stderr,
            combined: parts.join("\n"),
        };
    }
    return parsed;
}
//# sourceMappingURL=run-tests-parse.js.map