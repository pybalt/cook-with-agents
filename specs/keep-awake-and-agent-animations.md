# Spec: Keep-awake for long-lived CLI + Kitchen Pass agent animations

## Context

`cook-with-agents` runs long agent sessions. The host OS sometimes suspends / hibernates / blanks the display due to "inactivity", which stalls agent work even though the CLI is waiting on network. Kitchen Pass (`cook ui`) already streams agent thoughts/tools/commits; it needs clearer live activity animations and a visible keep-awake status.

Grill-locked decisions live in repo-root `PLAN.md`. Implement that plan.

## Requirements

### A. Keep-awake (OS inhibit)

1. Add a zero-new-dependency module (suggested: `src/os/keep-awake.ts`) exporting something like:
   - `acquireKeepAwake({ display: boolean; reason: string }): KeepAwakeHandle`
   - `KeepAwakeHandle` with `release()`, plus readable status `{ system: true; display: boolean; ok: boolean; detail?: string }`
2. Platforms:
   - **Windows:** hold `SetThreadExecutionState` with `ES_CONTINUOUS | ES_SYSTEM_REQUIRED` and, when `display: true`, also `ES_DISPLAY_REQUIRED`. Clear with `ES_CONTINUOUS` alone on `release()`.
   - **Linux:** prefer `systemd-inhibit` (idle + sleep; include display/idle as appropriate) held for process lifetime; else D-Bus screensaver/login1 inhibit; else warn no-op.
   - **macOS:** `caffeinate -dims` (or `-ims` when display allowed) tied to this process; else warn no-op.
   - Unknown / failure: **warn + continue** with a no-op handle (`ok: false`).
3. Wire acquire/release into every long-lived command: dish `run` / resume path, `investigate`, `wait`, and `ui`. Always `release()` in `finally` and on SIGINT/SIGTERM best-effort.
4. CLI:
   - `--allow-display-sleep` → acquire with `display: false` (system sleep still inhibited).
   - Env `COOK_ALLOW_DISPLAY_SLEEP=1` same effect.
   - Document in help text.
5. When a dish/probe session exists, log one line early, e.g. `keep-awake: system=on display=on|off ok=true|false …`.
6. Selfcheck: mockable platform adapter tests for acquire/release and flag parsing; help + cli-args assertions for `--allow-display-sleep`. Do not require real OS inhibit in CI.

### B. UI keep-awake badge

1. UI server includes `keepAwake: { system: boolean; display: boolean; ok: boolean; detail?: string }` on `/api/snapshot` reflecting **the UI process** handle.
2. Dashboard shows near the connection indicator something like:
   - `awake: on · display not allowed` (default)
   - `awake: on · display allowed` (`--allow-display-sleep`)
   - `awake: off` (acquire failed / ok=false), visually distinct (warn/dim).
3. Prefer also surfacing the worker keep-awake line from the selected dish/probe `run.log` when present (secondary; do not block on perfect parsing).

### C. Agent activity animations (level B)

In `src/ui/dashboard.ts` only (vanilla CSS/JS, no new deps):

1. Use existing agent snapshot fields (`lastKind`, `lastEventTs`, live window ~20s).
2. Per-live-kind card treatment:
   - `thinking` — shimmer / soft wave on icon ring
   - `tool_call` — spinning ring + badge with tool name
   - `assistant` — brief glow
   - `commits` — icon bounce + badge `shipping…`
   - `status` / other — subtle pulse (existing live dot is fine as baseline)
3. Animated text badge under agent name when live (`thinking…`, tool name, `speaking…`, `shipping…`); idle when not live.
4. Honor `prefers-reduced-motion: reduce` (no looping animations; static badge OK).

5. **Stream readability (conversation tab):** consecutive `thinking` / `assistant` events for the same agent coalesce into one bubble (join token fragments). Within the coalesced text, start a new line after each sentence-ending `.` `!` or `?`. Do not coalesce across tool_call / status / commits / role changes.

## Non-goals

- Full opt-out of system-sleep inhibit
- New npm dependencies
- Redesign of the whole dashboard
- Changing event journal schema beyond optional status fields / run.log lines

## Acceptance / plating

- `npm run typecheck` passes (full selfcheck suite in package.json).
- Help lists `cook ui` keep-awake behavior and `--allow-display-sleep`.
- Manual smoke (dogfood): `cook ui --allow-display-sleep` shows `display allowed`; without the flag shows `display not allowed`; agent cards animate from seeded or live `lastKind`.

## Implementation notes

- Match existing code style: English identifiers, no decorative comments, `cmd` as console in docs/examples.
- Update `src/types/types.ts`, `src/config/config.ts`, selfchecks, and UI snapshot types together.
- Prefer extracting OS calls behind a narrow adapter so selfchecks can inject fakes.
