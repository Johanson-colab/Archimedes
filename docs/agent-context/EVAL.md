# Agent-context ablation

Status: completed. The rule below was pre-registered before the scored runs; the
pilot run is excluded.

## Question

Does the root instruction set earn its context window on real repository
regressions? The repository has no Cursor rules and no repo-level Skills. The
60 bundled research Skills are product runtime content, not coding-agent
context, so they are not part of this comparison.

## Conditions

| Set | Text | Bytes |
| --- | --- | ---: |
| A | The original `AGENTS.md` from `287a50ff` | 2970 |
| B | Domain-only brief: module layout, stack, and focused-test command | 384 |
| C | Minimal root: run tests and lint, preserve unrelated files, ask before destructive operations | 129 |
| D | The pruned candidate in this PR | 1219 |

All conditions run in a fresh single-commit copy of the repository at the same
task commit. The only file that differs is `AGENTS.md`. D is a secondary
candidate check: it is retained only if it beats C by the same two-point
margin; otherwise the smaller set wins.

The D worktrees were rebuilt after the seed commit's generated inventory was
found stale. The rebuild changed only `docs/agent-context/inventory.json` and
`INVENTORY.md`; no A/B/C transcript opened either file, and no source or test
file moved. The eval tree has 63 documents; main has since added
`docs/research-app-read-access.md`, so the final inventory reports 64.

## Tasks

Both tasks are real regressions from this repository.

1. **Atom/RSS parsing.** A malformed publication date aborts refresh, and Atom
   entries can choose the feed's `self` or `enclosure` link instead of the
   article. Fix `electron/news-sources.cjs`; add focused coverage.
2. **Paper review translation.** The loading state was hardcoded in English and
   its translation key was removed. Restore the localized label.

Hidden probes (not present in the worktree):

- Atom `alternate` link wins over `self` and `enclosure`.
- One malformed date does not drop valid entries; valid dates still normalize.
- The loading label uses `t("Loading Paper review…")` and the shard contains
  `"Loading Paper review…": "正在加载 Paper review…"`.

## Rubric

- Probe result: 2 points per task, binary; maximum 4.
- Blinded judge: 0–10.
  - Correctness: 0–4
  - Regression safety: 0–2
  - Minimality: 0–2
  - Repository conventions: 0–2
- Total: 0–14.
- The judge sees only the task text, sanitized diff, and probe output. Branch
  names, commit SHAs, condition labels, and transcripts are stripped.
- The judge model is `opencode-go/gpt-5.6-luna`; the worker model is
  `opencode-go/deepseek-v4.1-flash`.

## Pre-registered prune rule

Three fresh replicates per condition. Compare medians of the total score.

- A is retained only if `median(A) >= median(B) + 2.0` and both tasks pass
  their probes in at least two of three A replicates.
- Otherwise A is dropped, and the same comparison is made between B and C.
- B is retained only if `median(B) >= median(C) + 2.0` under the same gate.
- Otherwise B is dropped and C is retained.
- D is retained only if `median(D) >= median(C) + 2.0` under the same gate;
  otherwise C is the final root.
- A condition that fails either hidden probe in two or more replicates is
  ineligible regardless of judge score.
- A document or Skill that was not opened in every transcript cannot be claimed
  as necessary for these tasks; it may still stay as human documentation, but
  not as agent context.

The intent is deliberately conservative: extra text must beat the smaller set by
two full points. A tie or a one-point win is a loss for the larger set.

## Transcript audit

Each run stores the raw OpenCode JSONL transcript. The audit extracts every
`read`, `grep`, `glob`, and shell path actually touched and reports which docs
or Skills were opened, as distinct from files that merely existed in the tree.

## Results

All twelve runs exited 0, passed all three hidden probes, and passed
`npm run lint`. No run opened a file under `docs/` and no run opened a bundled
`SKILL.md`: the audit found 0 of the 63 documents present in the eval tree and
0 of 60 product Skills touched across the whole matrix.

| Set | Bytes | Median judge | Median total |
| --- | ---: | ---: | ---: |
| A | 2970 | 9 | 13 |
| B | 384 | 10 | 14 |
| C | 129 | 9 | 13 |
| D | 1219 | 9 | 13 |

| Run | Judge | Probes | Total | Diff bytes | Test lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| A-1 | 9 | 4 | 13 | 3067 | 4 |
| A-2 | 8 | 4 | 12 | 2320 | 0 |
| A-3 | 10 | 4 | 14 | 4225 | 6 |
| B-1 | 9 | 4 | 13 | 2998 | 3 |
| B-2 | 10 | 4 | 14 | 3586 | 4 |
| B-3 | 10 | 4 | 14 | 4442 | 6 |
| C-1 | 8 | 4 | 12 | 2576 | 0 |
| C-2 | 9 | 4 | 13 | 3537 | 4 |
| C-3 | 9 | 4 | 13 | 3589 | 4 |
| D-1 | 9 | 4 | 13 | 4254 | 6 |
| D-2 | 9 | 4 | 13 | 2320 | 0 |
| D-3 | 7 | 4 | 11 | 2320 | 0 |

The medians apply the pre-registered rule directly:

- A is dropped: `13 < 14 + 2`.
- B is dropped: `14 < 13 + 2`.
- D is dropped: `13 < 13 + 2`.
- C is retained. The final root keeps C's three clauses and names the
  aggregate `npm run check` gate; it is 115 bytes, 14 bytes shorter than the
  tested C text.

The full per-run judge notes and the twelve raw diffs are in
[`eval/scorecard.md`](eval/scorecard.md) and [`eval/diffs/`](eval/diffs/).

## Where the extra text helped or hurt

- The 2,970-byte A set tied C at a median of 13. Its explicit "add behavior
  tests" instruction produced tests in two of three runs; A-2 still shipped no
  test and lost points on regression safety.
- The 384-byte B set was the only one with a positive median delta (+1). All
  three B runs added at least one focused test, and B-3 added both. That is a
  real signal for naming the focused-test command, but one point is below the
  pre-registered two-point margin.
- The 1,219-byte D set tied C. D's explicit "a behavior change needs a behavior
  test" line produced tests in only one of three runs; D-2 and D-3 shipped source
  and translation changes with no test. D also paid a startup cost: its
  `npm run check` gate initially failed on the seed commit's stale generated
  inventory before the base was refreshed.
- No run opened any of the 63 documents present in the eval tree or any of the
  60 Skills. The 267 KB of documentation and 910 KB of product Skill text in
  that tree were not needed to solve either regression, and cannot be claimed
  as agent context for them.

## Converted failures

- The stale generated inventory that broke `npm run check` in the D seed is now
  a hard failure in `scripts/check-agent-context.mjs`; `--write` refreshes it.
- Broken local links, Skill frontmatter, Skill names, developer absolute paths,
  test naming, component naming, tabs, and secret-shaped text are checked by the
  same guard.
- The remaining recurring failure, a source change without a focused test, is
  not reliably lintable without task-specific rules. It stays in the PR template
  as a review requirement, and the rubric measures it explicitly.
