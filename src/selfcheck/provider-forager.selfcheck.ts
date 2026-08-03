import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createAgentProvider } from "../agents/create-agent-provider.js";
import type {
  AgentProvider,
  CookSessionPort,
  CreateCookSessionParams,
  ForagerRunParams,
} from "../agents/provider.js";
import type { AgentRunHooks } from "../agents/hooks.js";
import { RecoverableSessionError } from "../agents/errors.js";
import { CursorAgentProvider } from "../providers/cursor/cursor-provider.js";
import { classifyProviderError } from "../providers/cursor/cursor-errors.js";
import { isNodeTransportFailure } from "../agents/is-node-transport-failure.js";
import type { GrillConfig } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`provider-forager selfcheck failed: ${message}`);
  }
}

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function assertContains(source: string, needle: string, label: string): void {
  assert(source.includes(needle), `${label}: on-disk file must include ${JSON.stringify(needle)}`);
}

function defaultGrillConfig(): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
    forager: { id: "mock-forager" },
    cwd: process.cwd(),
    kitchenDir: ".kitchen",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 20,
    apiKey: "mock-api-key",
  };
}

function runProviderContractAssertions(): void {
  const providerSource = readRepoFile("src/agents/provider.ts");
  assertContains(providerSource, "runForager(params: ForagerRunParams)", "provider.ts runForager");
  assertContains(providerSource, "capabilities(): ProviderCapabilities", "provider.ts capabilities");
  assertContains(providerSource, "source: ForagerSource", "provider.ts ForagerRunParams source");
  assertContains(providerSource, "prompt: string", "provider.ts ForagerRunParams prompt");
  assertContains(providerSource, "cwd: string", "provider.ts ForagerRunParams cwd");
  assertContains(providerSource, "hooks?: AgentRunHooks", "provider.ts ForagerRunParams hooks");
  assertContains(providerSource, "webSearch: boolean", "provider.ts ProviderCapabilities webSearch");

  const foragerSource = readRepoFile("src/providers/cursor/cursor-forager.ts");
  assertContains(foragerSource, "config.forager ?? config.cook", "cursor-forager model fallback");
  assertContains(
    foragerSource,
    "local: { cwd: params.cwd, settingSources: [] }",
    "cursor-forager local cwd",
  );
  assertContains(foragerSource, 'recordUsage(config, "forager"', "cursor-forager forager usage role");
  assertContains(foragerSource, "classifyProviderError", "cursor-forager classifyProviderError");
  assertContains(foragerSource, "formatAgentRunFailure", "cursor-forager preserves run failure detail");
  assertContains(foragerSource, "ProviderFatalError", "cursor-forager uses ProviderFatalError for run failures");
  assertContains(foragerSource, "withAgentDeadline", "cursor-forager must enforce agent deadline");
  const sharedSource = readRepoFile("src/providers/cursor/cursor-shared.ts");
  assertContains(sharedSource, "runPromise.catch(() => {})", "deadline race must absorb late run rejection");

  const cursorProviderSource = readRepoFile("src/providers/cursor/cursor-provider.ts");
  assertContains(cursorProviderSource, "webSearch: true", "cursor-provider capabilities webSearch");
}

function runCapabilitiesSmoke(): void {
  const provider = new CursorAgentProvider(defaultGrillConfig());
  const capabilities = provider.capabilities();
  assert(capabilities.webSearch === true, "Cursor capabilities should enable webSearch");
}

function runForagerFactorySmoke(): void {
  const provider = createAgentProvider(defaultGrillConfig());
  assert(
    provider.capabilities().webSearch === true,
    "createAgentProvider should expose webSearch capability",
  );
}

function runRecoverableErrorSurface(): void {
  const transportErr = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  assert(isNodeTransportFailure(transportErr), "transport failure should be recognized");
  assert(
    classifyProviderError(transportErr) === "recoverable",
    "forager path should classify transport failures as recoverable",
  );
  const recoverable = new RecoverableSessionError("stale session");
  assert(
    classifyProviderError(recoverable) === "recoverable",
    "RecoverableSessionError should stay recoverable through classifyProviderError",
  );
}

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
      continue;
    }
    if (entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function runCursorSdkImportBoundary(): void {
  const srcRoot = resolve(process.cwd(), "src");
  const sdkImportPattern = /from\s+["']@cursor\/sdk["']|import\s*\(\s*["']@cursor\/sdk["']\s*\)/;

  for (const filePath of collectTsFiles(srcRoot)) {
    const relPath = relative(srcRoot, filePath).split(sep).join("/");
    if (relPath.startsWith("providers/cursor/")) {
      continue;
    }
    const content = readFileSync(filePath, "utf8");
    assert(
      !sdkImportPattern.test(content),
      `@cursor/sdk import outside providers/cursor: ${relPath}`,
    );
  }
}

interface LegacyAgentProvider {
  runChef(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  createCookSession(params: CreateCookSessionParams): CookSessionPort;
}

const legacyOnlyProvider: LegacyAgentProvider = {
  async runChef() {
    return "";
  },
  async runTaster() {
    return "";
  },
  createCookSession() {
    return {
      async send() {
        return "";
      },
      async cancelActiveRun() {},
      async close() {},
    };
  },
};

// @ts-expect-error AgentProvider requires runForager and capabilities
const rejectLegacyProvider: AgentProvider = legacyOnlyProvider;
void rejectLegacyProvider;

function assertForagerRunParamsShape(): void {
  const params: ForagerRunParams = {
    source: "web",
    prompt: "search context",
    cwd: process.cwd(),
  };
  assert(params.source === "web", "ForagerRunParams should accept ForagerSource");
}

function runProviderForagerSelfcheck(): void {
  runProviderContractAssertions();
  runCapabilitiesSmoke();
  runForagerFactorySmoke();
  runRecoverableErrorSurface();
  runCursorSdkImportBoundary();
  assertForagerRunParamsShape();
}

runProviderForagerSelfcheck();
