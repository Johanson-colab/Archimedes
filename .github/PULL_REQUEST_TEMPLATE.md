## Summary

Describe the change and link the issue.

## Verification

- [ ] `npm run check`
- [ ] Focused tests for the changed behavior
- [ ] `npm run build` when the renderer or shared types changed

Paste the actual command results, including failures. Do not weaken or skip a
failing test to make the PR green.

## UI evidence

For every changed UI surface, commit a before/after pair under
`docs/assets/<feature>/` using the same viewport, theme, and state. For
nonvisual changes, provide before/after test output, logs, or benchmarks
instead.

## Risk and approval

- [ ] The change is linked to an issue.
- [ ] Written core-team approval is linked for UI modules or workflows, data
      models, APIs, auth, permissions, collaboration, storage, dependencies,
      services, or build/release changes.
- [ ] No `.env.local`, API key, `node_modules/`, `dist/`, or generated build
      output is included.
- [ ] Unrelated work is untouched.
