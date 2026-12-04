# Theme tokens

The source of truth is `src/tokens.css`. The executable contract is
`scripts/check-theme-tokens.mjs`; the user-controlled layer is
`src/appearance.ts`.

## Rules

- `src/main.tsx` imports `tokens.css` before `styles.css`.
- Semantic tokens are declared in both `:root` and `:root[data-theme="paper"]`.
- Legacy `--night-*` names are aliases to semantic tokens, never literal values.
- Theme tokens are not re-declared in `styles.css` or `typography.css`.
- Rules consume semantic tokens. Do not add `.theme-paper .component { … }`
  overrides.
- Hardcoded colors may only go down. Lower the matching limit in
  `scripts/theme-baseline.json` when a migration lands.

## Add or migrate a token

1. Add the primitive and semantic value to both themes in `tokens.css`.
2. Add the semantic name to the required list in
   `scripts/check-theme-tokens.mjs`.
3. Replace the hardcoded color with `var(--semantic-token)`.
4. Run `npm run check:theme`; lower `scripts/theme-baseline.json` only for colors
   actually removed.

For theme-scoped rules, the codemod is dry-run by default:

```sh
npm run codemod:theme
npm run codemod:theme -- --list
npm run codemod:theme -- --write
```

Appearance settings are validated and normalized in `src/appearance.ts`.
Theme packs use `schemaVersion: 2`; v1 packs migrate on read. Invalid colors,
depth, density, radius, or style values fall back before they reach
`localStorage`.

## Commands

```sh
npm run audit:theme
npm run check:theme
npm run lint
npm run build
```
