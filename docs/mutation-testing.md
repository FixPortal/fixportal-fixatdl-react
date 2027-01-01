# Scoped mutation testing

Run `npm run test:mutation`, then `node scripts/assert-mutation-report.mjs`.
The weekly/manual `Scoped mutation` workflow runs both commands, has a 30-minute
job cap, and uploads `reports/mutation/` even when a step fails. The upload
step runs under `if: always()`; the report guard step does not, and it is the
only writer of the status-count summary (`reports/mutation/summary.json`).
What a failed run retains therefore depends on where it failed. If the version
check or canary fails, or the mutation child fails, the guard step is skipped
and the summary is not written; whatever Stryker already wrote to
`reports/mutation/` (HTML, JSON) is uploaded, and when that directory is empty
the upload step fails because `if-no-files-found` is `error`. If the guard
rejects an inconclusive report (no valid mutants, a runtime error or an unknown
status), it throws before writing the summary. Only a score below the floor
throws after the summary is written. It does not run mutation testing in the
pull-request lane.

The scope is four pure value/state modules: `decimalValue.ts`, `atdlValue.ts`,
`StateRuleEvaluator.ts` and `stateTransitions.ts`. This is not a whole-library,
React rendering, packaging or external-producer adequacy score. The TypeScript
checker rejects mutants that cannot compile; those are reported separately from
tests that catch a compiling regression. Vitest uses per-test coverage and related
tests, with concurrency two shared between the checker and test runner.

## First measured baseline

On 16 October 2026, Stryker JS 10.0.0, its Vitest runner and TypeScript checker
completed in 25m26s on an isolated Node 24 guest with four CPUs and 6 GiB memory.
The 518-test dry run passed. The measured source was `6c2dbed`; the subsequent
shared-corpus change in `aaf5d68` changes none of the four modules or their tests.

| Result        | Count |
| ------------- | ----: |
| Killed        |   416 |
| Timeout       |     3 |
| Survived      |   302 |
| No coverage   |     6 |
| Compile error |   341 |
| Runtime error |     0 |

There were 727 valid mutants and 1,068 generated mutants. Stryker's score was
57.63%, including timeouts as detected; killed alone accounts for 57.22% of valid
mutants. All three timeout reasons were hit-limit detections in mutated temporal
trimming loops. Compile errors remain outside the valid-mutant denominator.

### useAtdlFormState.ts: measured, not in scope

On 2 December 2026, with the same Stryker setup but `--mutate src/useAtdlFormState.ts` and
`--reporters clear-text` (concurrency two, a developer workstation), the file scored 82.68%
(547 killed, 2 timeout, 107 survived, 8 no coverage, 238 compile errors, 902 generated mutants)
after the validation and seeding tests added in batch 389. That run took 32m07s alone, so adding
the file to `stryker.config.json` would break the 30-minute `mutation.yml` ceiling that
`scripts/assert-mutation-report.test.mjs` and `scripts/assert-stryker-compat.test.mjs` pin.
Putting it in scope needs a separate job or a raised ceiling, which is an owner decision. This is
a one-off measurement, not a gated baseline.

The initial break floor is 55, with low 55 and high 80. This leaves 2.63 percentage
points below the observed score. It prevents a measured regression without claiming
that the current tests are adequate. The 302 survivors and six uncovered mutants
are inspection candidates; equivalent mutations and existing policy must be checked
before adding tests. Do not suppress compile errors to inflate a score or quote this
baseline after changing its scope, tests, checker or runner.

The report guard rejects missing results, zero valid mutants, unknown/incomplete
statuses, runtime errors, invalid threshold ordering and a score below the floor.
Thresholds must be finite numbers, and report paths must exactly match the four
configured targets. Eight new negative cases failed against the initial guard
and passed after these checks; all 20 CLI/workflow cases now pass.
Its CLI tests exercise these failures and pin its invocation after Stryker in the
actual bounded workflow. Removing the zero-result check, runtime-error check or
workflow invocation independently fails those assertions. The real baseline report
fails at a temporary floor of 58 and passes again at 55.

## Integration validation and limits

The final package gate passed 723 tests with zero skips, unchanged source coverage
floors, typecheck, build, package dry-run and all five distribution checks. ESLint
reported zero errors and 116 existing warnings. The first post-mutation lint attempt
also scanned retained generated mutants; `.stryker-tmp` and mutation reports are now
explicitly ignored by Git, formatting and linting. Application source coverage and
lint scope are unchanged.

The tools add development dependencies only. Existing locked package versions are
unchanged. A `qs` 6.16.1 override fixes the advisories introduced by the mutation
tool's new transitive dependency; it is not a runtime package dependency.

The first local measurement does not establish hosted runtime or scheduled-run
history. Retain each hosted result with its commit, statuses and duration before
making either claim. A manual hosted run is not scheduled evidence.

## Stryker 10 / Vitest 5 compatibility guard

`npm run test:mutation` explicitly checks the project-local installed versions
(Stryker 10.3.0, Vitest 5.1.2, TypeScript 6.0.3) and runs a real nested-test
mutation canary before the unchanged four-module run. Required Node 22 and Node 24
CI also run this canary. No install hook is used and nothing in `node_modules` is
patched.

Vitest 5 matches test names joined with `>`; Stryker 10.0.0 joined nested names
with spaces, which could silently skip nested assertions during per-test mutation
runs ([Vitest migration guide](https://vitest.dev/guide/migration/#testnamepattern-matches-the-joined-full-name),
[upstream issue 6210](https://github.com/stryker-mutator/stryker-js/issues/6210),
[upstream fix 6214](https://github.com/stryker-mutator/stryker-js/pull/6214)).
Stryker 10.1.0 (re-released as 10.1.1) ships the fix, so the local runner patch and
its file-hash pins were removed. The canary requires its known false-condition
mutant to be killed by the nested literal assertion, with an active-mutant/hit/failure
witness. A successful tool exit alone is insufficient. Unknown versions fail closed
before running mutation tests.

Stryker 10.2.0 was reviewed against this guard: `@stryker-mutator/vitest-runner`
differs from 10.1.1 only in its `package.json`, so the test-name matching is
unchanged. Core adds a `BitwiseOperator` mutator, so mutant counts and scores from
10.2.0 onwards are not directly comparable with earlier runs.

Stryker 10.3.0 was reviewed the same way: core and `@stryker-mutator/vitest-runner`
ship the same runtime code as 10.2.0. `@stryker-mutator/typescript-checker` now
selects its native path automatically for TypeScript 7.1 and later, replacing the
`experimentalNativePreview` option; TypeScript 6 still takes the classic path, which
the canary runs.

The historical manual run 38849487101 (57.63411279229711%, 727 valid mutants)
remains a raw measurement made with this compatibility limitation. It does not
establish a corrected score. The existing 55 floor, production mutation scope and
30-minute scheduled job cap are unchanged.

The corrected [manual run 38877208375](https://github.com/FixPortal/fixportal-fixatdl-react/actions/runs/38877208375)
at `a26f3bcd63bdb386609788aba58faaab2f4d5f8d` (whose `package.json` pins Vitest
5.0.3, before the bumps to the versions the guard now requires) completed its
mutation step in 26m32s and passed the conclusive nonempty-report guard. It measured
76.89133425034387% on the same 727 valid mutants: 555 Killed, 4 Timeout,
162 Survived, 6 NoCoverage and 341 CompileError excluded from the valid count.
Killed-only score is 76.34112792297113%. All 1068 generated mutants match the
historical report by file/span/mutator/replacement, with identical source strings;
139 formerly Survived are Killed and one is Timeout. This is manual evidence,
not a scheduled-run history or proof that each remaining survivor is a test gap.

The entrypoint propagates the full mutation child's exit status. A child killed
by a signal fails with status 1; its missing numeric code cannot become success.
This is separate from report validation, which cannot replace honest child status.

This mutation entrypoint currently requires **Linux** for bounded process-group
cleanup; Windows mutation execution is not qualified. Ordinary package tests
retain their existing platform support. Version changes require explicit review
against the canary, not a silent fallback or automatic installation.
