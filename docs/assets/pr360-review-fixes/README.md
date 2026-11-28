# PR #360 review follow-up verification

Verified on 2026-11-28 on branch `codex/model-registry-358`. This branch now contains only the fixes unique to #360; overlapping follow-ups are kept in their dedicated PRs so each fix lands once.

## Fixes on this branch

- Graph extraction retries read the `model_profile_used` event recorded for the original turn and resolve that saved profile instead of the global default. The event stores only the profile ID, never the API key.
- Manual compaction passes the chat's selected API profile through the preload bridge and resolves it with `getAgentModelConfig()` instead of the role default.

Before evidence (`docs/assets/graph-retry-profile/before.log`, `docs/assets/compaction-profile/before.log`): retry sent `Bearer default-key` instead of the profile key, and the selected-profile ID was never read. After: the focused run in `docs/assets/pr360-review-fixes/after.log` reports 91 tests, 91 passed, 0 failed.

## Overlaps moved to dedicated PRs

- Model-search key handling is kept in #450. The canonical implementation fixes `MenuSurface` at the source by ignoring typeahead/navigation keys that originate in a text input, while allowing Escape and Tab to reach menu dismissal.
- Native compaction effort clearing is kept in #453. Its branch already contains the same behavior with its own regression and before/after log.
- Both implementations were removed from this branch so #360 can merge without duplicating them.

## Threads verified as already fixed at the current head

- Native-thinking override, tool-capability gating, retained chat model choice, Responses partial text and connection-test localization, context-compaction status, and native compaction binding all have current-head implementations and passing focused tests.

## Project gates

- `npm run lint`, `npm run build`, and `npm run check:theme` passed; the build retains its existing large-chunk warning.
- Full `npm test`: 1,692 tests, 1,685 passed, 1 failed, 6 skipped. The remaining failure is `bundled navigator executes from a foreign cwd and reports the first stage without retrieval`, which also fails with the changed sources stashed (`docs/assets/pr360-review-fixes/base-failures.log`) because the Python fixture cannot import `scripts.next_step` in this environment.

The written core-team approval for the persisted model registry remains unresolved and is not claimed here.
