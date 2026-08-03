import { runArgvCommand } from "./command-course.js";
function runTestsOnce(payload) {
    return runArgvCommand(payload.cwd, payload.testCommand);
}
const payload = JSON.parse(process.argv[2] ?? "{}");
process.stdout.write(JSON.stringify(runTestsOnce(payload)));
//# sourceMappingURL=run-tests-child.js.map