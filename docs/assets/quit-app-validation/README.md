# Research App quit lifecycle

These logs compare the same focused regression tests against the pre-fix production files and the fixed branch. The pre-fix run uses a temporary `git archive` of the parent commit with only the new test files overlaid; it does not use a worktree or modify the branch.

Command:

```bash
node --test electron/accepted-workspace-owner.test.cjs electron/paper-deep-reading-ipc.test.cjs electron/research-app-runtime.test.cjs electron/research-app-delivery.test.cjs electron/experiment-run-cancellation.test.cjs
```

- `before.log`: 37 passed, 3 failed. The failures show that App-only validation did not trigger the quit guard, validation shutdown had no completion barrier, and a stopping Python App was no longer counted as active.
- `after.log`: 40 passed, 0 failed. The tests cover Chinese quit copy, window restoration after cancellation, awaiting App-only validation, stopping-runtime tracking, and the repaired extracted-handler fixture.

The lifecycle tests themselves are nonvisual, but the change introduces a native confirmation modal. The matched captures below show the same deterministic Electron window, Chinese locale, paper-like theme, 1000 × 680 window content, and crop rectangle. The before stage reproduces the pre-change behavior (no confirmation modal); the after stage invokes the current localized dialog copy. No real research work or credentials are involved. `BrowserWindow.capturePage()` cannot include an OS-native modal, so the script uses macOS `screencapture` and crops both images to the same window region.

```bash
node scripts/capture-quit-dialog.cjs before
node scripts/capture-quit-dialog.cjs after
```

| Native quit surface | Before | After |
| --- | --- | --- |
| Chinese confirmation | ![Before quit confirmation](quit-dialog-before.png) | ![After quit confirmation](quit-dialog-after.png) |
