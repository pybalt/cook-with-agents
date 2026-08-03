export function courseResultFailed(result) {
    return !result.pass || result.exitCode !== 0;
}
export function effectiveCourseExitCode(result) {
    if (courseResultFailed(result)) {
        return result.exitCode !== 0 ? result.exitCode : 1;
    }
    return result.exitCode;
}
export function courseResultToTestResult(result) {
    return {
        exitCode: effectiveCourseExitCode(result),
        stdout: result.stdout,
        stderr: result.stderr,
        combined: result.evidence,
    };
}
export function testResultToCourseResult(result) {
    return {
        pass: result.exitCode === 0,
        exitCode: result.exitCode,
        evidence: result.combined,
        stdout: result.stdout,
        stderr: result.stderr,
    };
}
//# sourceMappingURL=course.js.map