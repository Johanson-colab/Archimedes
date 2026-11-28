# Model picker key handling

PR #450 keeps the native before/after captures in this directory. These show Escape closing the picker from the search field after the original fix.

The implementation was then generalized: `MenuSurface` ignores typeahead and navigation keys that originate in a text input, and the model search no longer needs a local `onKeyDown` filter. This keeps arrow keys inside the search field while Escape and Tab still reach menu dismissal. It fixes the root cause for any future input inside a menu, not only this picker.

## Generalized regression

`docs/assets/model-picker-escape/before-generalized.log` was run with the original local key filter restored: the source assertion failed and the JSDOM test lost focus on ArrowDown, then stalled. `after-generalized.log` passes 5/5 with the generalized fix.

The committed screenshots remain valid: the visible Escape behavior is unchanged, only the key routing underneath is more general.
