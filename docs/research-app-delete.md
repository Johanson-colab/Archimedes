# Delete a generated Research App

Created Research Apps now has a `⋯` menu on every card with **Delete app…**.
The App detail toolbar has the same action. It works for installed Apps,
uninstalled drafts and broken manifests. Uninstall remains a separate action
that keeps source files and data.

The desktop host asks for confirmation in English or Chinese, with Cancel as
the default. On confirmation it stops the runtime and moves a single recovery
bundle into the OS Trash/Recycle Bin. The bundle contains:

- `app/`: the App's entire directory, including code, local data and dependencies.
- `delivery/`, if present: validation records, verified snapshots and recovery copies.
- `restore.json`: original location, installation metadata and recovery instructions.

The App disappears from Created Research Apps and the sidebar. Shared Environment
keys, conversation history and files outside the App directory remain in place.
Unpin and uninstall retain their previous behavior.

## Failure and concurrent operations

If Trash is unavailable, deletion fails and restores the staged files and
installation record. There is no fallback to permanent deletion. If another
program occupies a path needed for rollback, original data remains in the
reported `.archimedes/app-deletions/<id>-<suffix>` recovery folder rather than
being overwritten or discarded. A process crash during staging may also leave
a recovery folder there; automatic crash recovery is not implemented.

Desktop setup, installation, build/validation, repair, restore and Agent requests
hold a per-App operation gate. Finish the operation, or cancel validation and
wait for it to settle, before deleting. Once deletion confirmation is open, new
mutations of that App are blocked. Other Apps remain usable. This gate covers
the current desktop process, not independent external programs or CLI processes.

## Restore from Trash

Restore the bundle using the OS file manager. Follow its `restore.json`: move
`app/` back to `research-apps/<id>` in the original workspace, and `delivery/`
back to `.archimedes/app-delivery/<id>` if present. Refresh Created Research Apps,
then validate and install/pin again. No in-App one-click Trash restore is included.

## Verification

Run focused behavior/IPC/React/i18n tests with:

```sh
node --test electron/research-app-delete.test.cjs electron/research-app-ipc.test.cjs electron/research-app-view.test.cjs electron/i18n-translations.test.cjs
```

`node scripts/check-research-app-delete.cjs` captures the actual React component's
static markup in Chromium at a matched 1400×900 viewport and both themes. It also
starts an isolated static fixture, deletes it using real `shell.trashItem`, checks
that its server stops and list entry disappears, and on macOS recovers the
synthetic data from Trash. Its injected approval callback approves only that
temporary fixture; native confirmation choices and locale are tested separately
through the production IPC handler. It never deletes a user's existing App.

Validation on macOS: lint, production build and theme checks passed. Full suite:
1,698 passed, 7 skipped, 1 failed out of 1,706. The remaining failure is the
previously observed local LaTeX template test with missing `phvr7t.tfm`.
Windows/Linux native Trash behavior has not been exercised on those systems.

| Surface | Before | After |
| --- | --- | --- |
| List | ![List before](assets/research-app-delete/paper-list-before.png) | ![List after](assets/research-app-delete/paper-list-after.png) |
| Detail | ![Detail before](assets/research-app-delete/paper-detail-before.png) | ![Detail after](assets/research-app-delete/paper-detail-after.png) |

Tracking: [#460](https://github.com/Johanson-colab/Archimedes/issues/460).
Scope approved by the user's explicit request: “加上完整的删除功能”.
