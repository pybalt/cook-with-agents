import assert from "node:assert/strict";
import {
  acquireKeepAwake,
  setPlatformInhibitAdapterForTests,
  type PlatformInhibitAdapter,
} from "../os/keep-awake.js";
import {
  formatKeepAwakeLogLine,
  startKeepAwakeForCommand,
} from "../os/keep-awake-lifecycle.js";

function makeFakeAdapter(opts?: {
  fail?: boolean;
  events?: string[];
}): PlatformInhibitAdapter {
  const events = opts?.events ?? [];
  return {
    id: "fake",
    acquire({ display }) {
      if (opts?.fail) throw new Error("adapter boom");
      events.push(`acquire:${display ? "on" : "off"}`);
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          events.push("release");
        },
      };
    },
  };
}

function run(): void {
  const displayOnEvents: string[] = [];
  const displayOnAdapter = makeFakeAdapter({ events: displayOnEvents });
  const withDisplay = acquireKeepAwake({
    display: true,
    reason: "test",
    adapter: displayOnAdapter,
    warn: () => {},
  });
  assert.equal(withDisplay.status.ok, true);
  assert.equal(withDisplay.status.display, true);
  assert.equal(withDisplay.status.system, true);
  withDisplay.release();
  withDisplay.release();
  assert.deepEqual(displayOnEvents, ["acquire:on", "release"]);

  const displayOffEvents: string[] = [];
  const noDisplay = acquireKeepAwake({
    display: false,
    reason: "test",
    adapter: makeFakeAdapter({ events: displayOffEvents }),
    warn: () => {},
  });
  assert.equal(noDisplay.status.display, false);
  noDisplay.release();
  assert.deepEqual(displayOffEvents, ["acquire:off", "release"]);

  const nestedEvents: string[] = [];
  const nestedAdapter = makeFakeAdapter({ events: nestedEvents });
  const outer = acquireKeepAwake({
    display: true,
    reason: "outer",
    adapter: nestedAdapter,
    warn: () => {},
  });
  const inner = acquireKeepAwake({
    display: false,
    reason: "inner",
    adapter: nestedAdapter,
    warn: () => {},
  });
  assert.deepEqual(nestedEvents, ["acquire:on"]);
  inner.release();
  assert.deepEqual(nestedEvents, ["acquire:on"]);
  outer.release();
  assert.deepEqual(nestedEvents, ["acquire:on", "release"]);

  const failed = acquireKeepAwake({
    display: true,
    reason: "test",
    adapter: makeFakeAdapter({ fail: true }),
    warn: () => {},
  });
  assert.equal(failed.status.ok, false);
  assert.match(failed.status.detail ?? "", /adapter boom/);
  failed.release();

  setPlatformInhibitAdapterForTests(makeFakeAdapter());
  const unsupported = acquireKeepAwake({
    display: true,
    reason: "test",
    adapter: {
      id: "noop",
      acquire() {
        throw new Error("platform unavailable");
      },
    },
    warn: () => {},
  });
  assert.equal(unsupported.status.ok, false);
  unsupported.release();
  setPlatformInhibitAdapterForTests(undefined);

  assert.equal(
    formatKeepAwakeLogLine({ system: true, display: true, ok: true, detail: "fake" }),
    "keep-awake: system=on display=on ok=true fake",
  );
  assert.equal(
    formatKeepAwakeLogLine({ system: true, display: false, ok: false, detail: "nope" }),
    "keep-awake: system=on display=off ok=false nope",
  );

  const lifecycleEvents: string[] = [];
  setPlatformInhibitAdapterForTests(makeFakeAdapter({ events: lifecycleEvents }));
  const lines: string[] = [];
  const displayAllowed = startKeepAwakeForCommand({
    allowDisplaySleep: true,
    reason: "lifecycle",
    log: (line) => lines.push(line),
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^keep-awake: system=on display=off ok=true/);
  assert.equal(displayAllowed.status.display, false);
  displayAllowed.release();

  lines.length = 0;
  const displayBlocked = startKeepAwakeForCommand({
    allowDisplaySleep: false,
    reason: "lifecycle",
    log: (line) => lines.push(line),
  });
  assert.match(lines[0] ?? "", /^keep-awake: system=on display=on ok=true/);
  assert.equal(displayBlocked.status.display, true);
  displayBlocked.release();
  setPlatformInhibitAdapterForTests(undefined);

  console.log("keep-awake selfcheck passed");
}

run();
