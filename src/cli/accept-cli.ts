import type { GrillRunOptions } from "../types/types.js";
import {
  clearAcceptSignal,
  writeAcceptSignal,
  type AcceptSignal,
} from "../kitchen/accept-signal.js";
import { resolveDishId } from "../kitchen/state.js";
import type { MergeVerdict } from "../loop/merge-audit-stub.js";
import type { Verdict } from "../types/types.js";

function parseMergeVerdict(value: string | undefined): MergeVerdict {
  const normalized = (value ?? "PASS").trim().toUpperCase();
  if (normalized === "PASS" || normalized === "FIX" || normalized === "ROLLBACK_RANK") {
    return normalized;
  }
  throw new Error(
    `cook accept merge: --verdict must be PASS, FIX, or ROLLBACK_RANK (got ${value})`,
  );
}

function parseReviewVerdict(value: string | undefined): Verdict {
  if (!value) {
    throw new Error("cook accept review: --verdict is required (PASS, FAIL, or DONE)");
  }
  const normalized = value.trim().toUpperCase();
  if (normalized === "PASS" || normalized === "FAIL" || normalized === "DONE") {
    return normalized;
  }
  throw new Error(
    `cook accept review: --verdict must be PASS, FAIL, or DONE (got ${value})`,
  );
}

export function runAcceptCommand(config: GrillRunOptions): number {
  const dishId = resolveDishId(config, config.dishId);
  if (!dishId) {
    console.error(
      `No dish to accept (missing ${config.kitchenDir}/CURRENT or pass --dish <id>)`,
    );
    return 1;
  }

  const kind = config.acceptKind;
  if (kind !== "merge" && kind !== "review") {
    console.error("cook accept: expected `merge` or `review`");
    return 1;
  }

  let signal: AcceptSignal;
  if (kind === "merge") {
    const scope = config.acceptScope;
    if (scope !== "child" && scope !== "parent") {
      console.error("cook accept merge: --scope child|parent is required");
      return 1;
    }
    if (scope === "child" && !config.acceptStepId?.trim()) {
      console.error("cook accept merge --scope child: --step <stepId> is required");
      return 1;
    }
    clearAcceptSignal(config, dishId);
    signal = {
      kind: "merge",
      scope,
      stepId: scope === "child" ? config.acceptStepId!.trim() : undefined,
      verdict: parseMergeVerdict(config.acceptVerdict),
      at: new Date().toISOString(),
    };
  } else {
    clearAcceptSignal(config, dishId);
    signal = {
      kind: "review",
      verdict: parseReviewVerdict(config.acceptVerdict),
      at: new Date().toISOString(),
    };
  }

  const path = writeAcceptSignal(config, dishId, signal);
  if (signal.kind === "merge") {
    const step = signal.stepId ? ` step=${signal.stepId}` : "";
    console.log(
      `accepted merge ${signal.scope}${step} verdict=${signal.verdict} → ${path}`,
    );
  } else {
    console.log(`accepted review verdict=${signal.verdict} → ${path}`);
  }
  return 0;
}
