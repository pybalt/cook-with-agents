import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createAgentProvider } from "../agents/create-agent-provider.js";
import type {
  AgentProvider,
  CookSessionPort,
  CreateCookSessionParams,
  ForagerRunParams,
  ProviderCapabilities,
} from "../agents/provider.js";
import type { AgentRunHooks } from "../agents/hooks.js";
import { adaptCookSessionPort } from "../loop/cook-port-adapter.js";
import type { GrillConfig } from "../types/types.js";
import { isNodeTransportFailure } from "../agents/is-node-transport-failure.js";
import { ProviderFatalError } from "../agents/errors.js";
import { classifyProviderError } from "../providers/cursor/cursor-errors.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`provider-contract selfcheck failed: ${message}`);
  }
}

function assertThrows(fn: () => unknown, messageIncludes: string[]): void {
  let thrown: unknown;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  if (!(thrown instanceof Error)) {
    throw new Error("provider-contract selfcheck failed: expected Error to be thrown");
  }
  for (const needle of messageIncludes) {
    assert(thrown.message.includes(needle), `error message must include ${JSON.stringify(needle)}`);
  }
}

const MOCK_SESSION_ID = "mock-session-42";
const MOCK_CHEF_OUTPUT = "mock-chef-output";

class MockCookSession implements CookSessionPort {
  readonly sessionId = MOCK_SESSION_ID;

  async send(prompt: string): Promise<string> {
    return `mock-send:${prompt}`;
  }

  async cancelActiveRun(): Promise<void> {
  }

  async close(): Promise<void> {
  }
}

class MockAgentProvider implements AgentProvider {
  async runChef(_prompt: string, _hooks?: AgentRunHooks): Promise<string> {
    return MOCK_CHEF_OUTPUT;
  }

  async runTaster(_prompt: string, _hooks?: AgentRunHooks): Promise<string> {
    return "TASTE: PASS";
  }

  async runForager(_params: ForagerRunParams): Promise<string> {
    return "FORAGE: done";
  }

  capabilities(): ProviderCapabilities {
    return { webSearch: true };
  }

  createCookSession(params: CreateCookSessionParams): CookSessionPort {
    const session = new MockCookSession();
    if (params.existingSessionId) {
      assert(
        params.existingSessionId === MOCK_SESSION_ID,
        "mock provider should receive existingSessionId when passed",
      );
    }
    params.onSessionIdChange?.(session.sessionId);
    return session;
  }
}

function defaultGrillConfig(): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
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

async function runProviderSmoke(): Promise<void> {
  const provider = new MockAgentProvider();
  const chefOutput = await provider.runChef("plan the dish");
  assert(chefOutput === MOCK_CHEF_OUTPUT, "runChef should return mock chef output");
  const tasterOutput = await provider.runTaster("verify brief");
  assert(tasterOutput === "TASTE: PASS", "runTaster should return mock taster output");

  const session = provider.createCookSession({
    existingSessionId: MOCK_SESSION_ID,
    onSessionIdChange: (id) => {
      assert(id === MOCK_SESSION_ID, "onSessionIdChange should receive mock session id");
    },
  });
  const cook = adaptCookSessionPort(session);
  assert(cook.agentId === MOCK_SESSION_ID, "CookPort agentId should mirror sessionId");
  const sendOutput = await cook.send("implement step");
  assert(sendOutput === "mock-send:implement step", "send should delegate to mock session");
  await cook.cancelActiveRun();
  await cook.close();
}

function runUnknownProviderFailFast(): void {
  assertThrows(
    () =>
      createAgentProvider({
        ...defaultGrillConfig(),
        provider: "nope" as "cursor",
      }),
    ['Unknown agent provider "nope"', 'only "cursor" is available'],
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

function runTransportClassification(): void {
  const transportErr = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  assert(isNodeTransportFailure(transportErr), "ECONNRESET should classify as transport failure");
  assert(
    classifyProviderError(transportErr) === "recoverable",
    "transport failure should classify as recoverable",
  );
  assert(
    classifyProviderError(new ProviderFatalError("invalid api key")) === "fatal",
    "ProviderFatalError should classify as fatal",
  );

  const classificationTable: Array<{ label: string; err: unknown; expected: "recoverable" | "fatal" }> = [
    { label: "model not found", err: new Error("model not found: no-such-model"), expected: "fatal" },
    { label: "bare 404", err: new Error("request failed with status 404"), expected: "fatal" },
    { label: "agent not found", err: new Error("agent abc123 not found"), expected: "recoverable" },
    { label: "not found without agent context", err: new Error("page not found"), expected: "fatal" },
    { label: "stale without agent context", err: new Error("stale configuration cache"), expected: "fatal" },
    { label: "429", err: new Error("request failed with status 429"), expected: "recoverable" },
    { label: "rate limit text", err: new Error("rate limit exceeded, slow down"), expected: "recoverable" },
    { label: "503", err: new Error("upstream returned 503"), expected: "recoverable" },
    { label: "500", err: new Error("internal error 500"), expected: "recoverable" },
    { label: "401", err: new Error("401 unauthorized"), expected: "fatal" },
    {
      label: "ProviderFatalError beats message matchers",
      err: new ProviderFatalError("429 rate limit"),
      expected: "fatal",
    },
  ];
  for (const { label, err, expected } of classificationTable) {
    assert(
      classifyProviderError(err) === expected,
      `${label} should classify as ${expected}`,
    );
  }
}

async function runProviderContractSelfcheck(): Promise<void> {
  await runProviderSmoke();
  runUnknownProviderFailFast();
  runCursorSdkImportBoundary();
  runTransportClassification();
}

await runProviderContractSelfcheck();
