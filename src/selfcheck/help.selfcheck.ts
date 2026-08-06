import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getHelpText } from "../config/config.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`help selfcheck failed: ${message}`);
  }
}

function assertContains(text: string, needle: string, label: string): void {
  assert(text.includes(needle), `${label}: help text must include ${JSON.stringify(needle)}`);
}

function assertNotContains(text: string, needle: string, label: string): void {
  assert(!text.includes(needle), `${label}: text must not include ${JSON.stringify(needle)}`);
}

function runHelpSelfcheck(): void {
  const help = getHelpText();
  const gitignore = readFileSync(resolve(process.cwd(), ".gitignore"), "utf8");

  assertContains(help, "cook-with-agents", "product name");
  assertContains(help, "shipped provider: cursor", "shipped provider callout");
  assertContains(help, 'cook "<spec>"', "usage spec");
  assertContains(help, "cook --resume [dishId]", "usage resume");
  assertContains(help, "cook dishes", "usage dishes");
  assertContains(help, "cook status", "usage status");
  assertContains(help, "cook wait [dishId]", "usage wait");
  assertContains(help, "cook integrate [dishId]", "usage integrate");
  assertContains(help, "cook accept merge", "usage accept merge");
  assertContains(help, "cook accept review", "usage accept review");
  assertContains(help, "accept.json", "accept signal file");
  assertContains(help, "--max-parallel-steps", "max parallel steps flag");
  assertNotContains(help, "cook sessions", "help must not list cook sessions as primary");
  assertContains(help, "--spec-file", "spec-file flag");
  assertNotContains(help, "-f, --spec-file", "spec-file must not reuse -f short flag");
  assertContains(help, "cook --spec-file", "spec-file usage example");
  assertContains(help, "--dry-run", "dry-run flag");
  assertContains(help, "--dish", "status dish flag");
  assertContains(help, "--probe", "status probe flag");
  assertContains(help, "0 = never restart", "supervisor zero restarts note");
  assertContains(help, "cook ui", "usage ui");
  assertContains(help, "--port", "ui port flag");
  assertContains(help, "default: 4200", "ui port default");
  assertContains(help, "--no-open", "ui no-open flag");
  assertContains(help, "--allow-display-sleep", "allow display sleep flag");
  assertContains(help, "COOK_ALLOW_DISPLAY_SLEEP", "allow display sleep env");
  assertContains(help, "Long-lived commands", "keep-awake long-lived note");

  const integrateIndex = help.indexOf("cook integrate [dishId]\n");
  const integrateSection = integrateIndex >= 0 ? help.slice(integrateIndex) : help;
  assertNotContains(integrateSection, "not yet implemented", "integrate must not claim unimplemented");

  assertContains(help, "shell: false", "shell false");
  assertContains(help, "&&", "forbid shell &&");
  assertContains(help, "pipes", "forbid pipes");
  assertContains(help, "redirects", "forbid redirects");
  assertContains(help, "env prefixes", "forbid env prefixes");
  assertContains(help, "Repeat --test", "repeatable --test");
  assertContains(help, "preserve", "cli --test preserve tasters");
  assertContains(help, "config taster courses", "cli --test preserve tasters detail");
  assertContains(help, "platingCourses", "platingCourses config key");
  assertContains(help, '"kind": "taster"', "taster course schema");
  assertContains(help, '"brief": "<verify-only brief>"', "taster brief schema");
  assertContains(help, "keeps config taster entries", "cli --test keeps tasters");
  assertContains(help, "testCommands", "config testCommands");
  assertContains(help, "npm run typecheck", "example npm run typecheck");
  assertContains(help, "--test npm test", "multi-test example");

  assertContains(help, "cmd.exe /d /s /c", "windows cmd recovery");
  assertContains(help, ".cmd", "windows cmd shim");
  assertContains(help, "Backslashes are literal in unquoted tokens", "windows literal backslash note");
  assertContains(help, "force-terminates the holder process", "win32 stale-lock force-terminate note");

  assertContains(help, "--force", "force flag");
  assertContains(help, "done", "resume done");
  assertContains(help, "failed", "resume failed");

  assertContains(help, "kitchen.lock", "kitchen lock path");
  assertContains(help, ".kitchen/kitchen.lock", "kitchen lock under cwd");
  assertNotContains(help, "grill.lock", "legacy grill lock path");
  assertContains(help, "holder pid", "holder pid");

  assertContains(help, "--resume [dishId]", "resume dish id");
  assertContains(help, ".kitchen/CURRENT", "kitchen CURRENT pointer");
  assertContains(help, ".kitchen/dishes", "kitchen dishes layout");
  assertNotContains(help, ".grill/", "help must not reference .grill paths");

  assertContains(help, "--chef", "chef model flag");
  assertContains(help, "--cook", "cook model flag");
  assertContains(help, "-H, --chef", "chef short flag");
  assertContains(help, "-c, --cook", "cook short flag");

  assertContains(help, "cook.config.json", "cook config filename");
  assertContains(help, ".cook.config.json", "dot cook config filename");
  assertContains(help, "kitchenDir (default .kitchen)", "kitchenDir default");
  assertNotContains(help, "grill.config.json", "legacy grill config filename");
  assertNotContains(help, "orchestrator", "legacy orchestrator key");
  assertNotContains(help, "harnessDir", "legacy harnessDir key");

  assertContains(help, "sessionTtlDays", "prune ttl key");
  assertContains(help, "maxSessions", "max sessions key");
  assertContains(help, "CURSOR_API_KEY", "api key env");
  assertContains(help, "provider", "provider config key");
  assertContains(help, "Only \"cursor\" is available today", "provider availability");

  assertContains(gitignore, ".kitchen/", "gitignore kitchen dir");
  assertContains(gitignore, "cook.config.json", "gitignore cook config");
  assertContains(gitignore, ".env", "gitignore env file");

  const exampleConfig = readFileSync(
    resolve(process.cwd(), "cook.config.example.json"),
    "utf8",
  );
  assertContains(exampleConfig, '"chef"', "example config chef key");
  assertContains(exampleConfig, '"cook"', "example config cook key");
  assertContains(exampleConfig, '"provider"', "example config provider key");
  assertContains(exampleConfig, '"kitchenDir": ".kitchen"', "example config kitchenDir default");
  assertContains(exampleConfig, "default .kitchen", "example config kitchenDir documented");
  assertNotContains(exampleConfig, '"orchestrator"', "example config legacy orchestrator key");
  assertNotContains(exampleConfig, '"executor"', "example config legacy executor key");
  assertNotContains(exampleConfig, '"harnessDir"', "example config legacy harnessDir key");
  assertContains(exampleConfig, '"testCommands"', "example config testCommands key");
  assertContains(exampleConfig, '"maxParallelSteps"', "example config maxParallelSteps key");
  assertContains(exampleConfig, "shell: false", "example config shell false");
  assertContains(exampleConfig, "tokenized without a shell", "example config tokenization");
  assertContains(exampleConfig, "&&", "example config forbid &&");
  assertContains(help, "maxSupervisorRestartsWithoutProgress", "supervisor restarts key");
  assertContains(help, "supervisorBackoffMaxMs", "supervisor backoff key");
  const waitSectionEnd = help.indexOf("cook integrate");
  const waitSection = waitSectionEnd >= 0 ? help.slice(help.indexOf("cook wait"), waitSectionEnd) : help;
  assert(
    !waitSection.includes("not yet implemented"),
    "wait help must not claim unimplemented",
  );
  assertContains(help, "transport backoff", "wait transport backoff");
  assertContains(help, "progress circuit breaker", "wait circuit breaker");
  assertContains(help, "non-terminal dish", "wait api key note");
  assertContains(help, "checkpoint write", "plating checkpoint idempotency");
  assertContains(help, "idempotency", "plating idempotency");
  assertContains(exampleConfig, '"maxSupervisorRestartsWithoutProgress"', "example config supervisor restarts key");
  assertContains(exampleConfig, '"supervisorBackoffMaxMs"', "example config supervisor backoff key");
}

runHelpSelfcheck();
