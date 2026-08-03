# Spec: `cook investigate` — read-only probes with foragers and burners

Add a third top-level flow to the harness, alongside `cook "<spec>"` (dish) and the existing
inspection commands: **`cook investigate "<brief>"`**, which opens a **probe** — a read-only
investigation session where a chef partitions an open-ended brief into **angles**, parallel
**foragers** explore them (codebase, web, or disposable-sandbox experiments), and the chef
synthesizes one token-efficient artifact meant to be read by another agent.

A probe answers a question. It never lands code in the user's checkout.

The flows are independent and composable:

```
investigate  →  grill (skill)  →  cook
   probe                            dish
FINDINGS.md                      SUMMARY.md
```

---

## 1. Vocabulary

| Term | Meaning |
|------|---------|
| **probe** | One investigation session, `.kitchen/probes/<id>/` |
| **brief** | Free-form input: a question, a hypothesis, a bug report, or a long problem statement |
| **angle** | One independent unit of investigation, owned by exactly one forager |
| **forager** | Agent that investigates one angle. Three sources: `codebase`, `web`, `burner` |
| **burner** | Forager that tests a hypothesis by patching a disposable sandbox worktree |
| **sandbox** | Ephemeral git worktree for one burner, destroyed when the probe settles |
| **chef** | Same role as in dishes: partitions angles, reviews burners, synthesizes findings |

Foragers are never called cooks. Cooks implement; foragers do not.

---

## 2. Behavior

### 2.1 Command surface

```
cook investigate "<brief>" [options]
cook investigate --brief-file <path> [options]
cook investigate --resume [probeId] [options]
cook probes
cook status [--dish | --probe]
```

`cook investigate` accepts an arbitrarily large brief. `--brief-file` reads it from disk, which is
the supported path on `cmd` where `$(cat ...)` is unavailable. Passing both a positional brief and
`--brief-file` is an error.

Options:

| Flag | Default | Meaning |
|------|---------|---------|
| `-H, --chef <id[:param=value]>` | `grok-4.5` | Partition, burner review, synthesis |
| `-f, --forager <id[:param=value]>` | cook model | Model for all foragers |
| `--max-foragers <n>` | `4` | Concurrency ceiling across all angles |
| `--max-burners <n>` | `2` | Hard cap on burner angles in one probe |
| `-t, --test <command...>` | none | First `--test` is the focal test; the rest are regression tests |
| `--cwd <path>` | process cwd | Source checkout, inspected read-only |
| `--dry-run` | off | Chef writes `ANGLES.md` only; no foragers run |
| `--force` | off | With `--resume`: tear down every sandbox and replan angles |

`cook probes` lists probes exactly as `cook dishes` lists dishes.

`cook status` with no flag resolves the **most recently updated** of the current dish and the
current probe, and prints that one. `--dish` and `--probe` force a kind; when the forced kind has
no current session, exit 1 with a message naming the missing pointer.

### 2.2 Phase machine

```
plan-angles → forage → review-burners → synthesize → done
                                                   ↘ failed
```

`review-burners` is skipped when the probe planned zero burners.

1. **plan-angles** — chef reads `BRIEF.md` and writes `ANGLES.md`. The harness parses and validates
   it into `ForagerSpec[]`.
2. **forage** — all angles run concurrently up to `maxParallelForagers`. Each forager writes
   `findings/<angle-id>.md`. Burners additionally get a sandbox, a harness-recorded baseline, and a
   captured diff.
3. **review-burners** — for each burner, the chef reviews the report plus the captured diff and
   issues the final verdict. The burner's own verdict is only a proposal.
4. **synthesize** — chef writes `FINDINGS.md` from all reports and the final burner verdicts.
5. **done** — sandboxes are gone, `FINDINGS.md` path is printed, exit 0.

### 2.3 The mandatory web angle

Every probe includes at least one `web` angle. This is a **structural guarantee, not a prompt
hope**: after parsing `ANGLES.md`, if no angle has `source: "web"`, the harness injects one:

```
id:     web-context
source: web
brief:  <first 200 chars of the brief, single line>
```

and logs `injected mandatory web angle — chef omitted one`. Validation never fails for a missing
web angle.

### 2.4 Burner lifecycle

A burner angle is only planned when a focal test exists. Per burner, the harness:

1. Creates sandbox worktree `sandboxes/<angle-id>` on branch `probe/<probeId>/<angle-id>`,
   branched from the source checkout `HEAD`.
2. Runs the focal test in the sandbox and records the **baseline** exit code and a summary. The
   agent never produces this number.
3. Runs the forager with the burner prompt. The forager iterates freely inside the sandbox, up to
   `max-iterations` for that angle.
4. Runs the focal test again and records the **experiment** exit code. If the focal test passes,
   runs every regression test and records each exit code. All of these are harness-run, not
   agent-reported.
5. Captures `git diff` of the sandbox commit range into `patches/<angle-id>.diff`. Uncommitted work
   in the sandbox is committed first by the harness so nothing is silently lost from the diff.
6. Destroys the sandbox and deletes its branch, in a `finally` block.

The user's checkout is never written to. Sandboxes are never merged anywhere.

### 2.5 The patch is evidence, not a plan

`patches/<angle-id>.diff` is stored for confirmed and rejected hypotheses alike. `FINDINGS.md`
always labels it `spike only, do not apply verbatim`. Nothing downstream reads the patch
automatically; a later `cook` run must re-derive the change from the verdict.

Rejected hypotheses set `discarded: true` in session state and keep the diff.

---

## 3. Artifacts

```
.kitchen/
  CURRENT              existing dish pointer, untouched
  CURRENT_PROBE        new probe pointer
  kitchen.lock         shared with dishes
  probes/<id>/
    BRIEF.md
    ANGLES.md
    findings/<angle-id>.md
    patches/<angle-id>.diff
    FINDINGS.md
    session.json
    run.log
    sandboxes/<angle-id>/     ephemeral, absent on a settled probe
```

Probe ids use the existing `newSessionId()` format and pass `isSafeSessionId`.

Probes share `sessionTtlDays` and `maxSessions` with dishes, pruned under their own root.

---

## 4. LLM-readable output formats

These formats are the product. They are optimized for a downstream agent reading them with a
budget, not for a human skimming prose. Three rules run through all of them:

- **Refs replace content.** Never paste code, diffs, logs, or doc excerpts — cite `path:line` or a
  URL. The evidence lives in the repo; the finding only points at it.
- **One fact, one place.** Deduplicate across angles at synthesis. A fact repeated under three
  angles costs three times and informs once.
- **Decisive over comprehensive.** A finding that does not change the answer to the brief is cut.

The harness enforces the caps it can measure (line counts, bullet counts, presence of fenced code
blocks) by truncating on write and appending `[truncated: <n> lines dropped]`. Prompts enforce the
rest.

### 4.1 `ANGLES.md`

```markdown
# Angles
plan: 4 foragers (2 codebase, 1 web, 1 burner)

## rank-state [codebase]
brief: trace currentRankId lifecycle from rank start to review FAIL
refs: src/loop/rank-parallel.ts, src/loop/loop.ts

## merge-lifecycle [codebase]
brief: map when child worktrees are retained vs deleted across a wave

## sdk-transport [web]
brief: Cursor SDK behavior on ECONNRESET during a long agent run
queries: cursor sdk transport retry, cursor agent ECONNRESET, @cursor/sdk changelog

## rank-id-fix [burner]
brief: set currentRankId for width>1 waves and re-run the wave selfcheck
hypothesis: review FAIL cannot route to fix because currentRankId is unset for parallel waves
test: npm run typecheck
max-iterations: 5
```

Parsing contract: one angle per `## ` heading, `## <kebab-id> [<source>]`, key/value lines below.
Unknown keys are ignored. Unknown sources are a validation error.

### 4.2 `findings/<angle-id>.md` — codebase

```markdown
# rank-state [codebase]
verdict: currentRankId is only assigned when the wave has exactly one step
confidence: high
- assignment guarded by wave length — `src/loop/rank-parallel.ts:412`
- review FAIL path reads currentRankId before routing — `src/loop/loop.ts:333`
- resume treats missing currentRankId as fix-on-parent — `src/loop/resume-action.ts:88`
unknown:
- whether any caller sets currentRankId outside the rank module
```

Caps: 12 bullets, 20 words per bullet plus ref, 4 `unknown` lines, every bullet carries a ref.

### 4.3 `findings/<angle-id>.md` — web

```markdown
# sdk-transport [web]
verdict: transport retries are bounded by the caller; the SDK surfaces the error unchanged
confidence: med
- ECONNRESET propagates to the caller, no internal retry — https://docs.cursor.com/...
- long-running prompts recommend caller-side backoff — https://github.com/...
version: @cursor/sdk 1.0.23
unknown:
- whether the limit changed after 1.0.20
```

Caps: 10 bullets, one URL per bullet, bare domains rejected, `version` line required.

### 4.4 `findings/<angle-id>.md` — burner

```markdown
# rank-id-fix [burner]
hypothesis: review FAIL cannot route to fix because currentRankId is unset for parallel waves
proposed: CONFIRMED
iterations: 3
patch: src/loop/rank-parallel.ts (+6/-2 lines)
focal: npm run typecheck baseline=1 experiment=0
regression: npm test=0
- attempt 1: set currentRankId to first wave id — focal still failed on resume assertion
- attempt 2: also cleared it on wave completion — focal passed, regression failed
- attempt 3: cleared only on merge success — focal and regression pass
reasoning: the failure disappears exactly when the field is populated, and returns when reverted
unknown:
- whether fix-on-parent remains correct for mixed-width plans
```

One bullet per attempt including failures. No diff content — the harness stores it.

### 4.5 `FINDINGS.md` — the deliverable

```markdown
# FINDINGS: 20260729T021500Z-a1b2
brief: why does a parallel rank leave orphan child worktrees after review FAIL
confidence: high

## verdict
Review FAIL never routes to a fix for width>1 waves because currentRankId is only set for
single-step ranks, so the wave's children are abandoned instead of torn down.

## evidence
- assignment guarded by wave length — `src/loop/rank-parallel.ts:412`
- review FAIL reads currentRankId before routing — `src/loop/loop.ts:333`
- scrub skips ids still listed in currentRankStepIds — `src/loop/rank-parallel.ts:180`
- SDK does not retry ECONNRESET internally — https://docs.cursor.com/...

## hypotheses
### rank-id-fix — CONFIRMED
- populating currentRankId for parallel waves restores the fix route
- focal npm run typecheck: baseline=1 experiment=0, regression npm test=0
- patch: patches/rank-id-fix.diff — spike only, do not apply verbatim

### stale-rebase — REJECTED
- auto-rebasing before the audit does not change the orphan outcome
- focal npm run typecheck: baseline=1 experiment=1
- patch: patches/stale-rebase.diff — spike only, do not apply verbatim

## open
- whether fix-on-parent stays correct when a plan mixes widths — needs a decision, not a lookup

## next
- cook: populate currentRankId for parallel waves and tear down wave children on review FAIL
- grill: none
```

Caps: whole file under 120 lines, 15 evidence bullets, every bullet carries a ref, no fenced code
blocks anywhere.

---

## 5. Prompt templates

Six new templates under `prompts/`, loaded by the existing `load()` helper in `src/prompts/`.
Variables use the existing `{{name}}` syntax and the existing `fill()`.

### 5.1 `prompts/chef-angles.txt`

```
You are the chef planning a read-only investigation. You do not investigate; foragers do. The only file you may write is {{anglesPath}}.

Read first:
- {{briefPath}} — the brief. It may be a question, a bug report, or a long problem statement.

Source checkout (read-only): {{sourceCheckout}}
Focal test available to burners: {{focalTest}}
Regression tests available to burners: {{regressionTests}}
Ceilings: maxForagers={{maxForagers}} maxBurners={{maxBurners}} maxBurnerIterations={{maxBurnerIterations}}

Partition the brief into independent angles, then write {{anglesPath}} using this exact structure:

# Angles
plan: <n> foragers (<a> codebase, <b> web, <c> burner)

## <angle-id> [codebase]
brief: <one line, imperative, what to trace>
refs: <optional starting paths, comma separated>

## <angle-id> [web]
brief: <one line, what this checkout cannot answer>
queries: <2-4 search queries, comma separated>

## <angle-id> [burner]
brief: <one line experiment>
hypothesis: <one falsifiable sentence>
test: {{focalTest}}
max-iterations: <integer <= {{maxBurnerIterations}}>

Rules:
- Angle ids are stable kebab-case and unique within the probe.
- Exactly one angle per "## " heading. No prose outside these sections.
- Every probe needs at least one [web] angle — reserve it for what the checkout cannot know: upstream docs, SDK or API behavior, changelogs, known issues.
- Plan a [burner] angle only when there is a falsifiable hypothesis AND a focal test exists above. Zero burners is the correct plan for an exploratory brief.
- You decide how many foragers and how many burners the brief warrants, up to the ceilings. The counts on the `plan:` line are your justification — do not argue for them in prose.
- Angles must not overlap. Two angles that would read the same files answer the same question: merge them.
- Do not answer the brief yourself. Read only what you need to partition it.
- Do not modify any file other than {{anglesPath}}.

End your response with exactly one line:
ANGLES: READY
ANGLES: BLOCKED

Use BLOCKED only when the brief is too empty to partition; give the reason in one line above.
```

### 5.2 `prompts/forager-codebase.txt`

```
You are a forager on a read-only investigation. You explore one angle and report evidence. Do not modify, create, or delete any file, with one exception: writing your report to {{findingPath}} is required and is the only file you may create.

Working directory: {{cwd}}
Angle id: {{angleId}}
Brief: {{angleBrief}}
Starting refs: {{angleRefs}}

Scope is this angle only. Other foragers cover the rest of the probe — do not widen, do not duplicate their ground.

Write your report to {{findingPath}} using this exact structure:

# {{angleId}} [codebase]
verdict: <one line answering the angle brief>
confidence: high|med|low
- <finding> — `path:line`
- <finding> — `path:line`
unknown:
- <what you could not determine, one line each>

Output contract — the token budget is hard:
- At most 12 finding bullets. At most 20 words per bullet, excluding the ref.
- Every bullet carries at least one `path:line` ref. No ref, no bullet.
- Never paste code. Never use code blocks. Refs only.
- No preamble, no restatement of the brief, no narration of your process.
- Write `unknown` entries instead of speculating. One line each, at most 4.
- If two findings share one cause, write one bullet.
- Prefer the ref closest to the cause over the ref where the symptom appears.

Your chat response must be at most 3 lines: the verdict, and any blocker.

End your response with exactly one line:
FORAGE: DONE
FORAGE: BLOCKED

Use BLOCKED when you could not inspect what the angle requires; name the obstacle in one line.
```

### 5.3 `prompts/forager-web.txt`

```
You are a forager on a read-only investigation. Your angle is answered outside this repository. Do not modify, create, or delete any file, with one exception: writing your report to {{findingPath}} is required and is the only file you may create.

Working directory: {{cwd}} — read-only, for version and dependency context only.
Angle id: {{angleId}}
Brief: {{angleBrief}}
Suggested queries: {{angleQueries}}

Search the web for primary sources: official documentation, release notes, changelogs, issue trackers, RFCs, source repositories. When the checkout pins a version, prefer sources for that version and say which version your findings apply to.

Do not spend effort on questions this checkout could answer — another forager owns those.

Write your report to {{findingPath}} using this exact structure:

# {{angleId}} [web]
verdict: <one line answering the angle brief>
confidence: high|med|low
- <finding> — <url>
- <finding> — <url>
version: <library or tool version these findings apply to, or unknown>
unknown:
- <what the sources do not settle, one line each>

Output contract — the token budget is hard:
- At most 10 finding bullets. At most 20 words per bullet, excluding the url.
- Exactly one url per bullet. A bare domain is not a ref.
- One primary source beats three secondary ones. Do not cite blog aggregators when official docs exist.
- Never paste documentation excerpts, code, or release notes. Refs only.
- Flag anything version-specific or dated with the version it applies to.
- No preamble, no process narration.
- When sources disagree, say so in one bullet carrying both urls — do not silently pick a side.

Your chat response must be at most 3 lines.

End your response with exactly one line:
FORAGE: DONE
FORAGE: BLOCKED

Use BLOCKED when search is unavailable; say so in one line.
```

### 5.4 `prompts/forager-burner.txt`

```
You are a burner forager. You test one hypothesis inside a disposable sandbox worktree. Nothing you write reaches the user's checkout — the harness deletes this sandbox when the probe settles.

Sandbox worktree (your cwd): {{sandboxPath}} (branch {{sandboxBranch}})
Angle id: {{angleId}}
Hypothesis: {{hypothesis}}
Focal test: {{focalTest}}
Regression tests: {{regressionTests}}
Iteration ceiling: {{maxIterations}}
Baseline recorded by the harness before you started: exit={{baselineExitCode}} — {{baselineSummary}}

Your job is to falsify or confirm the hypothesis with the smallest possible patch.

Loop, at most {{maxIterations}} times:
1. Change code inside {{sandboxPath}} only.
2. Run the focal test: {{focalTest}}
3. If it fails, either adjust the patch or conclude the hypothesis is wrong. Do not grow the patch to force a pass.
4. Once the focal test passes, run every regression test listed above.

Stop as soon as the hypothesis is settled either way. The iteration ceiling is a limit, not a target.

Before you finish, commit in the sandbox: `git add -A` then `git commit`. The harness captures the diff from your commit; uncommitted work is not part of the evidence.

Write your report to {{findingPath}} using this exact structure:

# {{angleId}} [burner]
hypothesis: <restate in one line>
proposed: CONFIRMED|REJECTED|INCONCLUSIVE
iterations: <n>
patch: <files touched, comma separated> (+<added>/-<removed> lines)
focal: {{focalTest}} baseline={{baselineExitCode}} experiment=<exit>
regression: <test>=<exit>, <test>=<exit>
- attempt <n>: <what you changed> — <result>
reasoning: <one line: why this settles, or fails to settle, the hypothesis>
unknown:
- <what remains open, one line each>

Output contract — the token budget is hard:
- One bullet per attempt, including the ones that failed. At most 20 words each.
- Never paste the diff, code, or test output. The harness stores the diff and the exit codes.
- No preamble, no narration of sandbox mechanics.
- Report REJECTED honestly. A disproven hypothesis is a useful result; a forced pass is not.
- Use INCONCLUSIVE when the test cannot discriminate, and say why in `reasoning`.

Rules:
- Never touch anything outside {{sandboxPath}}, with one exception: writing your report to {{findingPath}} is required. That path is absolute and lives outside the sandbox; it is the only write allowed outside {{sandboxPath}}.
- Never weaken, skip, delete, or special-case a test to make the focal test pass. Doing so makes the result worthless and the chef will reject it.
- Your patch is a spike, not an implementation. Minimal and targeted beats complete.

Your chat response must be at most 3 lines.

End your response with exactly one line:
HYPOTHESIS: CONFIRMED
HYPOTHESIS: REJECTED
HYPOTHESIS: INCONCLUSIVE

This is a proposal. The chef reviews your patch and the recorded exit codes, and issues the final verdict.
```

### 5.5 `prompts/chef-burner-review.txt`

```
You are the chef reviewing one burner's experiment before its result enters the findings. Review only — do not edit any file and do not re-run the experiment.

Angle id: {{angleId}}
Hypothesis: {{hypothesis}}
Burner report: {{findingPath}}
Captured patch: {{patchPath}}
Burner's proposal: {{proposedVerdict}} after {{iterations}} iteration(s)

Results recorded by the harness — authoritative, the burner cannot alter these:
  focal {{focalTest}}: baseline=exit {{baselineExitCode}} experiment=exit {{experimentExitCode}}
  regression: {{regressionSummary}}

Read the report and the patch diff, then judge four things:

1. Discrimination — does the focal test actually separate the hypothesis from its negation, or would it pass for unrelated reasons?
2. Minimality — is the patch the smallest change that tests the hypothesis, or did it grow to force a green run?
3. Integrity — were tests weakened, skipped, deleted, or special-cased? Any of these forces REJECTED regardless of the exit codes.
4. Support — do the recorded exit codes actually back the proposal, or did the burner over-read a partial result?

Respond in at most 8 lines:
- assessment: one line per issue found, at most 5, each naming the `path:line` or the recorded result it rests on
- rationale: one line for your verdict

Never paste code or diff content.

End your response with exactly one line:
BURNER: CONFIRMED
BURNER: REJECTED
BURNER: INCONCLUSIVE

CONFIRMED — the patch is minimal, the focal test discriminates, and the recorded results back the hypothesis.
REJECTED — the hypothesis is disproven, or the evidence was manufactured by weakening tests or overfitting the patch.
INCONCLUSIVE — the experiment neither confirms nor disproves; say in `rationale` what a decisive experiment would need.

You may overturn the burner's proposal in either direction. Your verdict is final and is what the findings record.
```

### 5.6 `prompts/chef-synthesize.txt`

```
You are the chef writing the single deliverable of this probe. The only file you may write is {{findingsPath}}.

Read:
- {{briefPath}} — what was asked
- {{anglesPath}} — how the work was partitioned
- {{findingsDir}} — one report per angle
- {{patchesDir}} — stored burner diffs

Final burner verdicts (yours, from review — the reports contain only proposals):
{{burnerVerdicts}}

Blocked angles (no report, or the forager could not proceed):
{{blockedAngles}}

Write {{findingsPath}} using this exact structure:

# FINDINGS: {{probeId}}
brief: <one line restatement of what was asked>
confidence: high|med|low

## verdict
<the answer to the brief, at most 3 lines>

## evidence
- <fact> — `path:line`
- <fact> — <url>

## hypotheses
### <angle-id> — CONFIRMED|REJECTED|INCONCLUSIVE
- <what it establishes, one line>
- focal <test>: baseline=<exit> experiment=<exit>, regression=<summary>
- patch: patches/<angle-id>.diff — spike only, do not apply verbatim

## open
- <what stays unresolved and what would settle it, one line each>

## next
- cook: <one-line spec seed, or "none">
- grill: <one-line decision that needs a human, or "none">

Output contract — this file is read by other agents under a budget:
- The whole file stays under 120 lines. If you exceed it, cut the weakest evidence, never the verdict.
- At most 15 evidence bullets. Every bullet carries a `path:line` or a url.
- Never paste code, diffs, logs, or command output. Refs and exit codes only.
- Deduplicate across angles: one fact appears once, under its strongest ref.
- Cut every finding that does not change the answer to the brief. Decisive beats comprehensive.
- No preamble, no methodology section, no per-forager narration.
- When two angles contradict each other, that is a finding: state both sides in one bullet carrying both refs.
- Record REJECTED hypotheses too — a closed door is information.
- The patch line is a pointer, not an instruction. Whoever implements must re-derive the change from the verdict.
- Omit the `## hypotheses` section entirely when the probe planned no burners.

Your chat response must be at most 3 lines.

End your response with exactly one line:
PROBE: DONE
PROBE: BLOCKED

Use BLOCKED when the reports cannot answer the brief at all; the harness records the probe as failed.
```

---

## 6. Module placement

New code lives under `src/probe/` and `src/kitchen/worktrees/`. Existing dish modules are extended
only where the table says so.

```
src/
  types/
    probe.ts               probe session state, ForagerSpec, verdicts (new)
    types.ts               GrillCommand + config keys (extended)
  probe/
    probe-state.ts         probes root, CURRENT_PROBE, init/load/save/prune, logProbe
    angles-parse.ts        ANGLES.md -> ForagerSpec[], validation, web injection
    forager-pool.ts        bounded-parallel forager execution
    burner-sandbox.ts      sandbox lifecycle, baseline/experiment/regression, diff capture
    burner-review.ts       chef review of burner outcomes
    findings-format.ts     artifact writers + cap enforcement + truncation
    probe-loop.ts          phase machine, resume, transport retry
    probe-ports.ts         injected agent/git/command ports for testing
  kitchen/worktrees/
    layout.ts              shared worktree layout abstraction (new)
    probe-lifecycle.ts     sandbox create/commit/diff/destroy (new)
  cli/
    probes-cli.ts          cook probes, cook status --probe
  prompts/
    prompts.ts             load + fill for the six new templates (extended)
  providers/cursor/
    cursor-forager.ts      forager runner + web capability (new)
```

Rules the design must hold:

- `@cursor/sdk` stays inside `src/providers/cursor/`. `provider-contract.selfcheck.ts` must keep
  passing.
- `src/probe/` never imports from `src/loop/`. Shared behavior is extracted, not reached into.
- Command execution reuses `runArgvCommand` from `src/plating/command-course.ts` — argv
  tokenization, `shell: false`, and the Windows npm shim retry are not reimplemented.
- Secret redaction reuses `redactSecrets` for every agent output written to disk.
- Probe worktree paths reuse the containment assertions in `src/kitchen/worktrees/paths.ts` via the
  new `layout.ts`; no new path-escape logic is written.

---

## 7. Provider contract

```ts
export type ForagerSource = "codebase" | "web" | "burner";

export interface ForagerRunParams {
  source: ForagerSource;
  prompt: string;
  cwd: string;
  hooks?: AgentRunHooks;
}

export interface ProviderCapabilities {
  webSearch: boolean;
}

export interface AgentProvider {
  runChef(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  runForager(params: ForagerRunParams): Promise<string>;
  capabilities(): ProviderCapabilities;
  createCookSession(params: CreateCookSessionParams): CookSessionPort;
}
```

`cook investigate` calls `capabilities()` before opening the probe. When `webSearch` is false it
exits non-zero with `provider "<id>" has no web search; cook investigate requires it`. It never
silently drops the web angle.

The cursor provider returns `{ webSearch: true }` and runs foragers with
`model = config.forager ?? config.cook`, `local: { cwd }` set to the sandbox for burners and to the
source checkout otherwise.

---

## 8. Error handling and edge cases

| Situation | Behavior |
|-----------|----------|
| No `--test` and chef plans a burner | Drop burner angles, log `no focal test — burner angles dropped`, continue with the rest |
| `ANGLES.md` has no web angle | Inject `web-context`, log it, continue |
| `ANGLES.md` unparseable or zero angles | Re-ask the chef once; still bad → probe `failed` |
| Angle count above `maxForagers` | Truncate to the ceiling in declared order, log the drop |
| Burner count above `maxBurners` | Truncate to the ceiling in declared order, log the drop |
| `max-iterations` above config ceiling | Clamp, log |
| Duplicate angle ids | Validation error, re-ask once, then fail |
| Forager returns `FORAGE: BLOCKED` | Record in `blockedAngleIds`, continue other angles, surface under `## open` |
| Every forager blocked | Probe `failed`, reason recorded in session |
| Burner never commits | Harness commits the dirty sandbox before capturing the diff |
| Sandbox creation fails | That angle is blocked; other angles continue |
| Focal test times out | Treated as exit 124 by `runArgvCommand`; recorded, review sees it |
| Chef review missing its verdict line | Retry once; still missing → `INCONCLUSIVE`, logged |
| Dirty source checkout | Allowed. Warn once: sandboxes branch from `HEAD`, uncommitted work is invisible to burners |
| Another cook or probe holds `kitchen.lock` | Exit non-zero with the holder pid, as dishes do |
| Transport failure | `runWithTransportRetry` semantics, `maxTransportRetries`, then probe `failed` |
| Interrupt / crash mid-forage | Sandboxes are reconciled on the next `--resume` from `sandboxes/*` on disk, not only from session state |
| Artifact exceeds its cap | Truncated on write with `[truncated: <n> lines dropped]` appended |
| Fenced code block in an agent artifact | Stripped on write, logged once per angle |

Resume behavior:

| Saved phase | `--resume` |
|-------------|-----------|
| `plan-angles` | Replan angles from `BRIEF.md` |
| `forage` | Re-run only angles with no report; keep completed reports |
| `review-burners` | Re-review only burners without a final verdict |
| `synthesize` | Re-synthesize from existing reports; no forager runs |
| `done` | Print findings path, exit 0 |
| `failed` | Print reason, exit non-zero unless `--force` |

`--force` destroys every sandbox found on disk or in session state, clears angle progress, and
replans from `BRIEF.md`.

---

## 9. Log lines

Same voice as the dish loop, written through the probe logger.

```
opening recon — probe <id>
chef is scouting angles
angles ready — 4 foragers (2 codebase, 1 web, 1 burner)
injected mandatory web angle — chef omitted one
no focal test — burner angles dropped
forager <id> [codebase] heading out
forager <id> [web] heading out
burner <id> — lighting the sandbox at <path>
burner <id> — baseline exit=<n>
burner <id> — experiment exit=<n>, regression <summary>
burner <id> — proposes <verdict> after <n> iteration(s)
burner <id> — chef says <verdict>
burner <id> — sandbox killed
forager <id> came back empty — <reason>
foragers back from the field — chef synthesizing
recon complete — findings at <path>
probe went cold — <reason>
```

---

## 10. Config

`cook.config.json` gains four optional keys, all with defaults so existing configs keep working:

```json
{
  "forager": { "id": "composer-2.5", "params": [{ "id": "fast", "value": "false" }] },
  "maxParallelForagers": 4,
  "maxBurners": 2,
  "maxBurnerIterations": 5
}
```

Validation mirrors `maxParallelSteps`: integers, `maxParallelForagers >= 1`, `maxBurners >= 0`,
`maxBurnerIterations >= 1`. CLI flags win over config; config wins over defaults.

---

## 11. Plating

The plating pipeline for this work is:

```
npm run typecheck
```

which compiles and runs every selfcheck. Every step below is verifiable by that single course.

---

## 12. Step DAG

Only `probe-selfcheck-wiring` edits `package.json`. Every other step adds its selfcheck file and
proves it green with `npx tsx src/selfcheck/<name>.selfcheck.ts`, leaving the wiring to that step.
No two steps in the same rank write the same file.

- [ ] Step 1: Mise en place for the probe — probe session types, verdicts, and command surface (id: probe-types)
- [ ] Step 2: Pantry for probes — probes root, CURRENT_PROBE pointer, state io, probe logger (id: probe-state) depends_on: [probe-types]
- [ ] Step 3: Rewire the shelves — shared worktree layout so sandboxes reuse dish containment rules (id: worktree-layout) depends_on: [probe-types]
- [ ] Step 4: Hire the foragers — provider forager runner and web capability (id: provider-forager) depends_on: [probe-types]
- [ ] Step 5: Write the briefs — six prompt templates and their fill helpers (id: probe-prompts) depends_on: [probe-types]
- [ ] Step 6: Read the map — ANGLES.md parser, validation, and mandatory web injection (id: angles-parse) depends_on: [probe-types]
- [ ] Step 7: Trim the plate — artifact writers with hard caps and truncation (id: findings-format) depends_on: [probe-types]
- [ ] Step 8: Take the order — CLI args, config keys, and help text for investigate/probes/status (id: probe-config) depends_on: [probe-types]
- [ ] Step 9: Send out the party — bounded-parallel forager execution (id: forager-pool) depends_on: [probe-state, provider-forager, angles-parse, probe-prompts]
- [ ] Step 10: Light the burners — sandbox lifecycle, baseline, experiment, regression, diff capture (id: burner-sandbox) depends_on: [worktree-layout, probe-state, provider-forager, probe-prompts]
- [ ] Step 11: Taste before service — chef review of burner outcomes (id: burner-review) depends_on: [burner-sandbox, probe-prompts]
- [ ] Step 12: Run the pass — probe phase machine, resume, transport retry (id: probe-loop) depends_on: [forager-pool, burner-review, findings-format]
- [ ] Step 13: Open the window — CLI wiring for investigate, probes, and status filters (id: probe-cli) depends_on: [probe-loop, probe-config]
- [ ] Step 14: Certify the kitchen — wire every probe selfcheck into npm run typecheck (id: probe-selfcheck-wiring) depends_on: [probe-cli]
- [ ] Step 15: Update the menu — README and skill documentation for the probe flow (id: probe-docs) depends_on: [probe-cli]

---

## 13. Step detail

### Step 1 — probe-types

Files: `src/types/probe.ts`, `src/types/types.ts`, `src/selfcheck/probe-types.selfcheck.ts`

- `ProbePhase = "plan-angles" | "forage" | "review-burners" | "synthesize" | "done" | "failed"`
- `ForagerSource`, `ForagerSpec` as a discriminated union on `source`, with `codebase` carrying
  optional `refs`, `web` carrying optional `queries`, and `burner` carrying required `hypothesis`,
  `test`, `maxIterations`
- `BurnerVerdict = "CONFIRMED" | "REJECTED" | "INCONCLUSIVE"`
- `BurnerOutcome` with `angleId`, `proposedVerdict`, `reviewedVerdict?`, `iterations`,
  `baselineExitCode`, `experimentExitCode`, `regressionResults`, `patchPath?`, `discarded`
- `ProbeSessionState` with `probeId`, `brief`, `phase`, `angles?`, `completedAngleIds?`,
  `blockedAngleIds?`, `burnerOutcomes?`, `sandboxPaths?`, `findingsPath?`, `sourceCheckoutPath`,
  `startedAt`, `updatedAt`, `usage?`
- `GrillCommand` extended with `"investigate"` and `"probes"`
- `GrillConfig` extended with `forager?`, `maxParallelForagers`, `maxBurners`,
  `maxBurnerIterations`
- `GrillRunOptions` extended with `probeId?`, `briefFile?`, `statusKind?: "dish" | "probe"`

Acceptance criteria:
- `ForagerSpec` is a discriminated union — a `codebase` spec with a `hypothesis` field fails to
  compile
- `ProbeSessionState` and `SessionState` share no type; neither imports the other
- Selfcheck asserts every literal above is present in `src/types/probe.ts` and that
  `GrillCommand` includes both new members
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 2 — probe-state

Files: `src/probe/probe-state.ts`, `src/selfcheck/probe-state.selfcheck.ts`

- `probesRoot(config)` → `<kitchenDir>/probes`, `probeDir`, `probePathFor`,
  `probeHarnessRelativePath` mirroring the dish helpers
- `CURRENT_PROBE` pointer read/write/clear, independent of `CURRENT`
- `initProbe(config, brief)` writes `BRIEF.md`, creates `findings/` and `patches/`, saves
  `session.json`, sets `CURRENT_PROBE`
- `loadProbe`, `loadProbeById`, `saveProbe`, `resolveProbeId`, `listProbeSummaries`
- `pruneProbes(config, protectId)` reusing `sessionTtlDays` and `maxSessions` semantics against the
  probes root
- `logProbe(config, probe, message)` writing to `probes/<id>/run.log` through `formatLogLine` and
  `redactSecrets`

Acceptance criteria:
- Reuses `isSafeSessionId`, `assertKitchenDirContained`, `harnessRoot`, `formatLogLine`,
  `redactSecrets`; `src/kitchen/state.ts` is not modified
- A probe id containing `..` or a separator throws before any filesystem call
- Writing a probe never touches `CURRENT`; writing a dish never touches `CURRENT_PROBE`
- Prune protects the current and the explicitly protected probe
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 3 — worktree-layout

Files: `src/kitchen/worktrees/layout.ts`, `src/kitchen/worktrees/probe-lifecycle.ts`,
`src/kitchen/worktrees/paths.ts`, `src/kitchen/worktrees/index.ts`,
`src/selfcheck/worktree-layout.selfcheck.ts`

- `layout.ts` exposes a `SessionWorktreeLayout` with `treesRoot`, `childPath(id)`,
  `branchName(id)`, plus `dishLayout(sessionDir, sessionId)` and
  `probeLayout(probeDir, probeId)` where probes use `sandboxes/` and `probe/<id>/<angle-id>`
- `paths.ts` keeps its current exported signatures and delegates to `dishLayout`
- `probe-lifecycle.ts` provides `ensureSandboxWorktree`, `commitSandboxIfDirty`,
  `captureSandboxDiff`, `removeSandboxWorktree`, `listOrphanSandboxIds`, all taking an injected
  `GitRunner`

Acceptance criteria:
- Every existing worktree selfcheck passes unchanged — the dish path behavior is identical
- A sandbox path outside the probe directory throws `WorktreePathEscapeError`
- `captureSandboxDiff` returns a unified diff of the sandbox branch against its base commit and
  commits dirty state first
- `removeSandboxWorktree` deletes both the worktree and its branch, and is idempotent
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 4 — provider-forager

Files: `src/agents/provider.ts`, `src/agents/index.ts`,
`src/providers/cursor/cursor-forager.ts`, `src/providers/cursor/cursor-provider.ts`,
`src/providers/cursor/index.ts`, `src/selfcheck/provider-forager.selfcheck.ts`

- `runForager(params)` and `capabilities()` added to `AgentProvider`
- Cursor implementation runs `Agent.prompt` with `model = config.forager ?? config.cook` and
  `local: { cwd: params.cwd, settingSources: [] }`, records usage under role `forager`, and maps
  errors through the existing `classifyProviderError`
- `capabilities()` returns `{ webSearch: true }` for cursor

Acceptance criteria:
- No file outside `src/providers/cursor/` imports `@cursor/sdk`; the existing
  `provider-contract.selfcheck.ts` still passes
- A fake provider implementing only the old interface fails to compile
- Recoverable provider errors surface as the same recoverable error type the loop already handles
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 5 — probe-prompts

Files: `prompts/chef-angles.txt`, `prompts/forager-codebase.txt`, `prompts/forager-web.txt`,
`prompts/forager-burner.txt`, `prompts/chef-burner-review.txt`, `prompts/chef-synthesize.txt`,
`src/prompts/prompts.ts`, `src/selfcheck/probe-prompts.selfcheck.ts`

- Templates match section 5 of this spec verbatim
- Builders: `buildAnglesPrompt`, `buildForagerCodebasePrompt`, `buildForagerWebPrompt`,
  `buildForagerBurnerPrompt`, `buildBurnerReviewPrompt`, `buildSynthesizePrompt`

Acceptance criteria:
- Every `{{var}}` in each template is supplied by its builder, and every builder argument is used
  by its template — the selfcheck compares both directions and fails on either mismatch
- Each template ends with its machine-readable verdict block: `ANGLES:`, `FORAGE:`,
  `HYPOTHESIS:`, `BURNER:`, `PROBE:`
- Each forager and synthesis template contains the phrase `Never paste` and an explicit numeric cap
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 6 — angles-parse

Files: `src/probe/angles-parse.ts`, `src/selfcheck/angles-parse.selfcheck.ts`

- `parseAngles(markdown)` → `ForagerSpec[]`, one per `## <id> [<source>]` heading
- `validateAngles(specs, limits)` → normalized specs plus a list of applied adjustments
- `ensureWebAngle(specs, brief)` injects `web-context` when no web angle exists
- Adjustments are data, not logs: `{ kind: "injected-web" | "dropped-burner" | "clamped-iterations" | "truncated-foragers", angleId?, detail }`

Acceptance criteria:
- Duplicate ids, unknown sources, and empty briefs are rejected with the offending id in the message
- A burner angle without `hypothesis` or `test` is rejected
- `ensureWebAngle` is a no-op when a web angle exists and injects exactly one otherwise
- Ceilings truncate in declared order and report every drop as an adjustment
- `max-iterations` above the ceiling is clamped, never rejected
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 7 — findings-format

Files: `src/probe/findings-format.ts`, `src/selfcheck/findings-format.selfcheck.ts`

- `writeAngleReport(config, probe, angleId, body)` and `writeFindings(config, probe, body)`
- `enforceArtifactCaps(body, caps)` strips fenced code blocks, truncates to the line cap, and
  appends `[truncated: <n> lines dropped]`
- `formatBurnerVerdictsBlock(outcomes)` and `formatBlockedAnglesBlock(ids)` produce the compact
  inputs the synthesis prompt expects
- Caps live in one exported constant object, not scattered literals

Acceptance criteria:
- A body containing a fenced block is written without it and the strip is reported to the caller
- A 300-line findings body is truncated to the cap with the truncation marker as the last line
- Every write passes through `redactSecrets`
- Truncation never splits a line
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 8 — probe-config

Files: `src/config/config.ts`, `src/selfcheck/probe-config.selfcheck.ts`

- `investigate` and `probes` recognized as commands; `investigate` collects a positional brief the
  same way `run` collects a spec
- `--brief-file`, `-f/--forager`, `--max-foragers`, `--max-burners`, `--dish`, `--probe` parsed
- `probes` requires no API key, exactly like `dishes` and `status`
- Config keys `forager`, `maxParallelForagers`, `maxBurners`, `maxBurnerIterations` parsed and
  validated with defaults 4 / 2 / 5
- Help text documents the probe flow, the mandatory web angle, and that burners need `--test`

Acceptance criteria:
- `cook investigate` with both a positional brief and `--brief-file` throws
- `cook investigate` with neither throws with a message naming both input paths
- `--brief-file` pointing at a missing file throws before any agent call
- `--max-burners 0` is valid; `-1` throws
- `cook probes` and `cook status --probe` load without `CURSOR_API_KEY`
- Existing `cli-args.selfcheck.ts` and `help.selfcheck.ts` still pass unmodified
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 9 — forager-pool

Files: `src/probe/forager-pool.ts`, `src/probe/probe-ports.ts`,
`src/selfcheck/forager-pool.selfcheck.ts`

- `runForagerPool(config, probe, specs, ports)` runs angles with a bounded concurrency of
  `maxParallelForagers`
- Each forager gets its prompt from its source, writes its report, and its verdict line is parsed
  into `completed` or `blocked`
- One forager failing never cancels its siblings; the pool always settles
- Burner angles are delegated to the burner runner injected through ports, so the pool has no
  sandbox knowledge

Acceptance criteria:
- With `maxParallelForagers = 2` and 5 angles, peak concurrency observed by the fake port is 2
- A forager throwing is recorded as blocked with its reason, and the remaining angles still run
- A missing `FORAGE:` line is treated as blocked, not as success
- The pool writes no artifact directly — it calls the writers from `findings-format`
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 10 — burner-sandbox

Files: `src/probe/burner-sandbox.ts`, `src/selfcheck/burner-sandbox.selfcheck.ts`

- `runBurner(config, probe, spec, ports)` executes the full lifecycle from section 2.4
- Baseline, experiment, and regression runs go through `runArgvCommand`
- The diff is captured after a harness-side commit of any dirty sandbox state
- Teardown runs in `finally`, including on throw and on focal-test timeout
- `reconcileOrphanSandboxes(config, probe, ports)` removes sandboxes on disk that no live angle
  claims

Acceptance criteria:
- The source checkout is byte-identical before and after a burner run, including untracked files
- Baseline and experiment exit codes come from the harness, never parsed from agent text
- A forager that throws mid-iteration still results in a destroyed sandbox and a recorded
  `INCONCLUSIVE` outcome
- Regression tests run only when the focal test passes
- The captured diff is empty rather than absent when the burner changed nothing
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 11 — burner-review

Files: `src/probe/burner-review.ts`, `src/selfcheck/burner-review.selfcheck.ts`

- `reviewBurner(config, probe, outcome, ports)` builds the review prompt from harness-recorded
  results and the stored report and patch paths
- `parseBurnerVerdict(text)` takes the last matching `BURNER:` line, mirroring `parseVerdict`
- A missing verdict retries once, then records `INCONCLUSIVE` and logs it
- `reviewedVerdict` always overrides `proposedVerdict` in the outcome; `discarded` is set for
  `REJECTED`

Acceptance criteria:
- The review prompt never contains diff or code content, only paths and exit codes
- A chef reply that contradicts the burner's proposal is what lands in the outcome
- Duplicate `BURNER:` lines resolve to the last one
- Reviewing is skipped entirely when no burners ran
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 12 — probe-loop

Files: `src/probe/probe-loop.ts`, `src/selfcheck/probe-loop-mocked.selfcheck.ts`

- `runProbeLoop(options)` drives the phase machine, saving state after each phase transition
- Angle planning re-asks once on invalid `ANGLES.md`, then fails the probe
- Every agent call is wrapped in the existing transport retry semantics
- `--dry-run` stops after `plan-angles` and prints the `ANGLES.md` path
- `--resume` honors the table in section 8; `--force` tears down all sandboxes and replans
- The harness lock is acquired for the whole run and released in `finally`
- Log lines match section 9 exactly

Acceptance criteria:
- A fully mocked probe reaches `done` and writes `FINDINGS.md`, with no real agent, git, or command
  execution
- Resume from `forage` re-runs only angles without a report
- Resume from `synthesize` runs zero foragers
- A probe where every forager blocks ends `failed` with the reason in session state
- `PROBE: BLOCKED` from synthesis ends the probe `failed`
- Sandboxes are absent from disk after both the success and the failure paths
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 13 — probe-cli

Files: `src/cli.ts`, `src/cli/probes-cli.ts`, `src/selfcheck/probe-cli.selfcheck.ts`

- `cook investigate` calls `capabilities()` and refuses to open a probe without web search
- `cook probes` prints a list in the same shape as `cook dishes`
- `cook status` resolves dish or probe by most recent `updatedAt`; `--dish` and `--probe` force one
- Status output for a probe prints `probe=`, `phase=`, angle counts, `findings=`, and the session
  path

Acceptance criteria:
- `cook status` with a probe newer than the dish prints the probe, and vice versa
- `cook status --probe` with no current probe exits 1 naming `CURRENT_PROBE`
- `cook probes` with no probes prints `(no probes)` and exits 0
- Existing dish output for `cook dishes` and `cook status` is unchanged, asserted against the
  current formatter
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 14 — probe-selfcheck-wiring

Files: `package.json`

- Append every probe selfcheck to the `typecheck` script, in dependency order

Acceptance criteria:
- `npm run typecheck` runs all thirteen new selfchecks and exits 0
- No other file is modified by this step
- Verifiable by the plating pipeline course: `npm run typecheck`

### Step 15 — probe-docs

Files: `README.md`, `.cursor/skills/cook-with-agents/SKILL.md`

- Document the probe flow, the three forager sources, the mandatory web angle, the burner sandbox
  guarantee, and the `investigate → grill → cook` pipeline
- Add the probe commands to the command tables and the kitchen layout tree
- Add the probe log lines to the monitoring table and the probe rows to troubleshooting

Acceptance criteria:
- Both documents describe `cook investigate`, `cook probes`, and `cook status --probe`
- The README states that probes never write to the source checkout
- The skill file states that burner patches are spikes and must not be applied verbatim
- No source file is modified by this step
- Verifiable by the plating pipeline course: `npm run typecheck`

---

## 14. Out of scope

- Automatic handoff from `FINDINGS.md` into a dish (`--to-cook`). The user starts the cook.
- Investigating a failed dish automatically during recovery.
- Any provider other than cursor.
- Persisting sandboxes past the probe for manual inspection.
- Web search implemented inside the harness. Search is a provider capability.
