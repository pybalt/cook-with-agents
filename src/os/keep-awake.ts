import {
  resolvePlatformInhibitAdapter,
  type KeepAwakeHandle,
  type KeepAwakeStatus,
  type PlatformInhibitAdapter,
  type PlatformInhibitSession,
} from "./platform-inhibit.js";

export type {
  KeepAwakeHandle,
  KeepAwakeStatus,
  PlatformInhibitAdapter,
  PlatformInhibitAcquireOptions,
  PlatformInhibitSession,
} from "./platform-inhibit.js";

export { setPlatformInhibitAdapterForTests } from "./platform-inhibit.js";

export interface AcquireKeepAwakeOptions {
  display: boolean;
  reason: string;
  adapter?: PlatformInhibitAdapter;
  warn?: (message: string) => void;
}

interface ActiveHandle {
  display: boolean;
  released: boolean;
}

let platformSession: PlatformInhibitSession | null = null;
let currentPlatformDisplay: boolean | null = null;
let activeHandles: ActiveHandle[] = [];
let activeAdapter: PlatformInhibitAdapter | null = null;
let activeReason = "";

function noopHandle(display: boolean, detail: string): KeepAwakeHandle {
  const status: KeepAwakeStatus = { system: true, display, ok: false, detail };
  return {
    status,
    release(): void {},
  };
}

function unreleasedHandles(): ActiveHandle[] {
  return activeHandles.filter((handle) => !handle.released);
}

function aggregateDisplay(): boolean {
  return unreleasedHandles().some((handle) => handle.display);
}

function releasePlatformSession(): void {
  if (!platformSession) return;
  try {
    platformSession.release();
  } catch {
  }
  platformSession = null;
  currentPlatformDisplay = null;
  activeAdapter = null;
  activeReason = "";
}

function tryAcquirePlatform(
  adapter: PlatformInhibitAdapter,
  display: boolean,
  reason: string,
): PlatformInhibitSession {
  return adapter.acquire({ display, reason });
}

function syncPlatform(
  adapter: PlatformInhibitAdapter,
  reason: string,
): { ok: true; detail?: string } | { ok: false; detail: string } {
  const remaining = unreleasedHandles();
  if (remaining.length === 0) {
    releasePlatformSession();
    return { ok: true };
  }

  const wantDisplay = aggregateDisplay();
  const effectiveReason = reason || activeReason || "cook keep-awake";

  if (!platformSession) {
    try {
      platformSession = tryAcquirePlatform(adapter, wantDisplay, effectiveReason);
      currentPlatformDisplay = wantDisplay;
      activeAdapter = adapter;
      activeReason = effectiveReason;
      return { ok: true, detail: adapter.id };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, detail };
    }
  }

  if (activeAdapter !== adapter) {
    const previous = platformSession;
    try {
      const next = tryAcquirePlatform(adapter, wantDisplay, effectiveReason);
      previous.release();
      platformSession = next;
      currentPlatformDisplay = wantDisplay;
      activeAdapter = adapter;
      activeReason = effectiveReason;
      return { ok: true, detail: adapter.id };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, detail };
    }
  }

  if (currentPlatformDisplay === wantDisplay) {
    return { ok: true, detail: adapter.id };
  }

  const previous = platformSession;
  try {
    const next = tryAcquirePlatform(adapter, wantDisplay, effectiveReason);
    previous.release();
    platformSession = next;
    currentPlatformDisplay = wantDisplay;
    activeReason = effectiveReason;
    return { ok: true, detail: adapter.id };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, detail };
  }
}

export function acquireKeepAwake(options: AcquireKeepAwakeOptions): KeepAwakeHandle {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const adapter =
    options.adapter ?? resolvePlatformInhibitAdapter();

  if (!adapter) {
    const detail = `keep-awake unsupported on platform ${process.platform}`;
    warn(`keep-awake: failed — ${detail}`);
    return noopHandle(options.display, detail);
  }

  const handleState: ActiveHandle = { display: options.display, released: false };
  activeHandles.push(handleState);

  const sync = syncPlatform(adapter, options.reason);
  if (!sync.ok) {
    handleState.released = true;
    activeHandles = activeHandles.filter((handle) => handle !== handleState);
    warn(`keep-awake: failed — ${sync.detail}`);
    return noopHandle(options.display, sync.detail);
  }

  const status: KeepAwakeStatus = {
    system: true,
    display: options.display,
    ok: true,
    detail: sync.detail,
  };

  let released = false;
  return {
    status,
    release(): void {
      if (released) return;
      released = true;
      handleState.released = true;
      activeHandles = activeHandles.filter((handle) => handle !== handleState);
      if (activeAdapter) {
        syncPlatform(activeAdapter, activeReason);
      } else {
        releasePlatformSession();
      }
    },
  };
}
