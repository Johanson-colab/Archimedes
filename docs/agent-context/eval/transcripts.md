# Transcript audit

Each run wrote an OpenCode JSONL transcript. The audit extracted every
`filePath` and `path` field, then counted files under `docs/` and files
ending in `SKILL.md`. Files that merely existed in the worktree were not
counted; only paths the agent actually touched were kept.

| Run | Tool calls | Docs opened | Skills opened |
| --- | ---: | ---: | ---: |
| A-1 | 29 | 0 | 0 |
| A-2 | 26 | 0 | 0 |
| A-3 | 26 | 0 | 0 |
| B-1 | 26 | 0 | 0 |
| B-2 | 21 | 0 | 0 |
| B-3 | 27 | 0 | 0 |
| C-1 | 35 | 0 | 0 |
| C-2 | 27 | 0 | 0 |
| C-3 | 30 | 0 | 0 |
| D-1 | 30 | 0 | 0 |
| D-2 | 27 | 0 | 0 |
| D-3 | 29 | 0 | 0 |

Across all twelve runs: **0 of the 63 documents present in the eval tree and 0 of 60 bundled
Skill manifests were opened.** The full document and Skill lists are in
`../INVENTORY.md`; no entry from either list appears in any transcript. The
final inventory also contains the newer `docs/research-app-read-access.md`,
which did not exist in the eval tree.

The task is answerable from `electron/news-sources.cjs`,
`src/PaperReviewView.tsx`, `src/i18n/translations/paperReview.ts`, and the
tests around them. The transcripts stayed in that neighborhood.
