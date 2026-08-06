import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecoverableSessionError, ProviderFatalError } from "../agents/errors.js";
import { classifyFailure } from "../agents/failure-taxonomy.js";
import { initSession, loadSession } from "../kitchen/state.js";
import {
  escalateTransportExhaustion,
  runWithTransportRetry,
  transportBackoffBaseMs,
  TRANSPORT_BACKOFF_CAP_MS,
} from "../loop/transport-retry.js";
import type { GrillConfig } from "../types/types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`transport-loop selfcheck failed: ${message}`);
  }
}

function baseConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
    cwd,
    kitchenDir: ".kitchen-transport-loop",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 1,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 7,
    maxSessions: 10,
    apiKey: "",
  };
}

async function runTransportRetrySelfcheck(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "cook-transport-loop-"));
  try {
    const config = baseConfig(cwd);
    const session = initSession(config, "transport retry spec");

    assert(transportBackoffBaseMs(1) === 1000, "first backoff base should be 1000ms");
    assert(transportBackoffBaseMs(3) === 4000, "third backoff base should be 4000ms");
    assert(transportBackoffBaseMs(10) === TRANSPORT_BACKOFF_CAP_MS, "backoff should cap at 60s");
    assert(transportBackoffBaseMs(7) === TRANSPORT_BACKOFF_CAP_MS, "attempt 7+ should hit 60s cap");

    let failCalls = 0;
    const exhausted = await runWithTransportRetry(config, session, "mock phase", async () => {
      failCalls += 1;
      throw new RecoverableSessionError(`transport fail ${failCalls}`);
    });
    assert(exhausted.status === "exhausted", "should exhaust retry budget");
    assert(failCalls === 3, "should attempt exactly maxTransportRetries times");

    const infiniteConfig = { ...config, maxTransportRetries: 0 };
    let infiniteCalls = 0;
    const recoveredInfinite = await runWithTransportRetry(
      infiniteConfig,
      session,
      "mock infinite",
      async () => {
        infiniteCalls += 1;
        if (infiniteCalls < 4) {
          throw new RecoverableSessionError(`infinite fail ${infiniteCalls}`);
        }
        return "ok-infinite";
      },
    );
    assert(
      recoveredInfinite.status === "ok" && recoveredInfinite.value === "ok-infinite",
      "maxTransportRetries 0 should retry until success",
    );
    assert(infiniteCalls === 4, "infinite budget should not stop at a fixed count");

    let successCalls = 0;
    const recovered = await runWithTransportRetry(config, session, "mock recover", async () => {
      successCalls += 1;
      if (successCalls < 2) {
        throw new RecoverableSessionError("transient");
      }
      return "ok";
    });
    assert(recovered.status === "ok" && recovered.value === "ok", "should succeed after retry");
    assert(successCalls === 2, "should succeed on second attempt");

    let fatalThrown = false;
    try {
      await runWithTransportRetry(config, session, "mock fatal", async () => {
        throw new Error("not recoverable");
      });
    } catch {
      fatalThrown = true;
    }
    assert(fatalThrown, "non-recoverable errors should propagate");

    let providerFatalThrown = false;
    try {
      await runWithTransportRetry(config, session, "mock provider fatal", async () => {
        throw new ProviderFatalError("auth revoked");
      });
    } catch (err) {
      providerFatalThrown = err instanceof ProviderFatalError;
    }
    assert(providerFatalThrown, "ProviderFatalError should propagate from runWithTransportRetry");
    assert(
      classifyFailure(new ProviderFatalError("auth revoked")) === "provider-fatal",
      "ProviderFatalError must not classify as transport",
    );
    assert(
      classifyFailure(new RecoverableSessionError("stall")) === "transport",
      "RecoverableSessionError should still classify as transport",
    );

    let recoverCalls = 0;
    const accepted = await runWithTransportRetry(
      { ...config, maxTransportRetries: 0 },
      session,
      "mock accept",
      async () => {
        recoverCalls += 1;
        throw new RecoverableSessionError("stall with plan ready");
      },
      {
        recoverWith: () => (recoverCalls >= 1 ? "accepted-plan" : undefined),
      },
    );
    assert(
      accepted.status === "ok" && accepted.value === "accepted-plan",
      "recoverWith should accept cook-ready outcome instead of infinite retry",
    );
    assert(recoverCalls === 1, "recoverWith should stop after first recoverable stall");

    escalateTransportExhaustion(config, session, "mock phase");
    assert(session.phase === "recovery", "exhaustion should move dish to recovery");

    const persisted = loadSession(config);
    assert(persisted?.phase === "recovery", "recovery phase should persist");

    const escalated = initSession(config, "escalation spec");
    const recoverySnapshot = () => escalated.recovery;
    escalateTransportExhaustion(config, escalated, "first intent", "continue-rank", { stepId: "step-a" });
    assert(recoverySnapshot()?.attempts === 1, "first escalation should start attempts at 1");
    assert(recoverySnapshot()?.cause === "transport", "escalation cause should be transport");
    assert(recoverySnapshot()?.stepId === "step-a", "escalation should record stepId");

    escalateTransportExhaustion(config, escalated, "same intent", "continue-rank");
    assert(recoverySnapshot()?.attempts === 2, "same intent+cause should increment attempts");
    assert(recoverySnapshot()?.stepId === "step-a", "stepId should be preserved when not provided");

    escalateTransportExhaustion(config, escalated, "same intent again", "continue-rank");
    assert(recoverySnapshot()?.attempts === 3, "third same-intent escalation should increment to 3");
    assert(
      recoverySnapshot()?.madeProgress === false,
      "same intent without progress should keep madeProgress false",
    );

    escalateTransportExhaustion(config, escalated, "fresh intent", "replan");
    assert(recoverySnapshot()?.intent === "replan", "fresh intent should overwrite stale recovery intent");
    assert(recoverySnapshot()?.attempts === 1, "fresh intent should restart attempts at 1");
    assert(
      recoverySnapshot()?.madeProgress === false,
      "fresh intent should reset madeProgress",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

await runTransportRetrySelfcheck();
console.log("transport-loop selfcheck passed");
