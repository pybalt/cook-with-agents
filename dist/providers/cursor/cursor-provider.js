import { runCursorChef } from "./cursor-chef.js";
import { runCursorForager } from "./cursor-forager.js";
import { runCursorTaster } from "./cursor-taster.js";
import { CursorCookSession } from "./cursor-cook-session.js";
export class CursorAgentProvider {
    config;
    constructor(config) {
        this.config = config;
    }
    runChef(prompt, hooks) {
        return runCursorChef(this.config, prompt, hooks);
    }
    runTaster(prompt, hooks) {
        return runCursorTaster(this.config, prompt, hooks);
    }
    runForager(params) {
        return runCursorForager(this.config, params);
    }
    capabilities() {
        return { webSearch: true };
    }
    createCookSession(params) {
        return new CursorCookSession(this.config, params);
    }
}
//# sourceMappingURL=cursor-provider.js.map