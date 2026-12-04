# Archimedes

Run `npm run check` before proposing a change. It runs type checks, core tests, theme tokens, and agent-context checks.

## Non-negotiables

- Read the implementation and its tests before changing behavior. Docs describe intent; code and tests decide what is true.
- Do not weaken or delete a test to make a change pass. Report platform-specific failures exactly as observed.
- Preserve unrelated work. Ask before deleting files, rewriting history, or touching credentials.
- Never commit `.env.local`, API keys, `node_modules/`, `dist/`, or generated build output.
- Add user-facing strings to `src/i18n/translations/`; keep English keys, Chinese values, and sorted keys.
- Reuse `Dialog`, `Menu`, `Tabs`, `SettingsPrimitives`, `StateView`, and theme tokens. Do not add a parallel primitive or a hardcoded color.
- A behavior change needs a behavior test. A UI change needs before/after screenshots in `docs/assets/<feature>/` at the same viewport, theme, and state.

## Approval

Obtain an issue and written core-team approval before changing UI modules or workflows, data models, APIs, auth, permissions, collaboration, storage, dependencies, services, or build/release. Link both in the pull request.
