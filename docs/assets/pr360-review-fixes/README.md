# PR #360 review follow-up verification

Verified on 2026-11-28 on branch `codex/model-registry-358` at `d1bb72d4` plus the fixes in this branch. This change is primarily behavior and error-code wiring; the model-search fix changes no visual layout, so the evidence is before/after test output.

## New fixes

- Graph extraction retries now read the `model_profile_used` event recorded for the original turn and resolve that saved profile instead of the global default.
- Manual compaction carries the chat's selected API profile into the summary request.
- Native compaction clears an inherited reasoning effort when the chat's bound model differs from the saved profile model.
- Menu typeahead ignores keystrokes originating in a text input; the model search no longer stops Escape/Tab propagation, so the menu can dismiss itself.

Before evidence:

- `docs/assets/graph-retry-profile/before.log`: retry used `Bearer default-key` instead of the profile's key.
- `docs/assets/compaction-profile/before.log`: profile ID and bound-model effort assertions failed.
- `docs/assets/model-search-keys/before.log`: Escape did not close the picker from the search field.

After: the combined focused run in `docs/assets/pr360-review-fixes/after.log` reports 106 tests, 106 passed, 0 failed.

## Threads verified as already fixed at the current head

- Native-thinking override: `electron/agent/reasoning.cjs` uses `getModelCapabilities(config).nativeThinking`, not the model-ID heuristic alone.
- Chat model choice across navigation: `App.tsx` writes the per-thread model choice outside the still-viewing guard.
- Partial Responses text: `electron/agent/openai-responses.cjs` attaches accumulated text to `AbortError`.
- Responses connection-test failures: `formatModelConnectionError` recognizes both `Connection failed` and `Model request failed` prefixes; a dedicated focused test passes.
- Context-adjustment status: `agent.cjs` records `context_compacted` without emitting an untranslated user-facing string.
- Native compaction model: `thread-commands.cjs` builds the backend from the thread's native binding.

## Project gates

- `npm run lint`, `npm run build`, and `npm run check:theme` passed; the build retains its existing large-chunk warning.
- Full `npm test`: 1,694 tests, 1,687 passed, 1 failed, 6 skipped. The remaining failure is `bundled navigator executes from a foreign cwd and reports the first stage without retrieval`, which fails identically with the changed sources stashed (`docs/assets/pr360-review-fixes/base-failures.log`) because the Python fixture cannot import `scripts.next_step` in this environment. An additional live-bridge failure appeared in one earlier full run but did not reproduce on rerun.

The written core-team approval for the persisted model registry remains unresolved and is not claimed by these fixes.
