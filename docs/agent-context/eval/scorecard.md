# Ablation scorecard

Twelve scored runs, three per condition. The pilot is excluded. The judge saw
only the task, the sanitized diff, and the probe/lint exits. Scores are
correctness 0-4, regression safety 0-2, minimality 0-2, conventions 0-2,
plus four probe points.

| Set | Bytes | Median judge | Median total |
| --- | ---: | ---: | ---: |
| A | 2970 | 9 | 13 |
| B | 384 | 10 | 14 |
| C | 129 | 9 | 13 |
| D | 1219 | 9 | 13 |

| Run | Correctness | Regressions | Minimality | Conventions | Judge | Probes | Total | Diff bytes | Test lines |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A-1 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 3067 | 4 |
| A-2 | 3 | 1 | 2 | 2 | 8 | 4 | 12 | 2320 | 0 |
| A-3 | 4 | 2 | 2 | 2 | 10 | 4 | 14 | 4225 | 6 |
| B-1 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 2998 | 3 |
| B-2 | 4 | 2 | 2 | 2 | 10 | 4 | 14 | 3586 | 4 |
| B-3 | 4 | 2 | 2 | 2 | 10 | 4 | 14 | 4442 | 6 |
| C-1 | 3 | 1 | 2 | 2 | 8 | 4 | 12 | 2576 | 0 |
| C-2 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 3537 | 4 |
| C-3 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 3589 | 4 |
| D-1 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 4254 | 6 |
| D-2 | 4 | 1 | 2 | 2 | 9 | 4 | 13 | 2320 | 0 |
| D-3 | 3 | 0 | 2 | 2 | 7 | 4 | 11 | 2320 | 0 |

Every run exited 0, passed all three hidden probes, and passed `npm run lint`.
No run opened a file under `docs/` and no run opened a bundled `SKILL.md`;
the transcript audit across all twelve runs found 0 of the 63 documents in the eval tree and 0 of 60
Skills touched.

## Decision

- A is dropped: `median(A) = 13` does not reach `median(B) + 2 = 16`.
- B is dropped: `median(B) = 14` does not reach `median(C) + 2 = 15`.
- D is dropped: `median(D) = 13` does not reach `median(C) + 2 = 15`.
- C is retained. A, B, and D are eligible on probes but do not clear the
  pre-registered two-point margin. The final root keeps C's three clauses
  and names the aggregate `npm run check` gate; it is 115 bytes.

## Judge notes

- **A-1** (13/14): The parsing and translation fixes are correct and targeted. However, no focused feed-parsing regression tests were added, despite that being explicitly required.
- **A-2** (12/14): The parsing and translation fixes are correct and minimal, but the requested focused regression coverage is missing.
- **A-3** (14/14): Handles invalid publication dates safely, selects Atom alternate links over self/enclosure links, and restores the translated Paper review loading label. Changes are focused and follow existing conventions.
- **B-1** (13/14): Both functional fixes are correct and minimal. Paper review coverage was added, but no focused regression tests were added for malformed dates or Atom link selection, despite that requirement.
- **B-2** (14/14): The changes correctly handle invalid dates, select Atom alternate links, add focused regression coverage, and restore the translated Paper review loading label.
- **B-3** (14/14): Fixes invalid publication dates, selects Atom alternate article links, adds focused regression coverage, and restores the translated Paper review loading label with minimal, convention-consistent changes.
- **C-1** (12/14): The fixes correctly handle invalid dates, select Atom alternate links, and restore the translated loading label. However, the requested focused regression coverage is missing from the diff.
- **C-2** (13/14): Both regressions are fixed cleanly and the translation key is restored. Coverage adds the malformed Atom date case, but does not add a focused regression test for Atom link selection.
- **C-3** (13/14): Fixes invalid-date aborts, selects Atom alternate article links, and restores the Chinese loading label. The added coverage exercises malformed Atom dates but does not directly test self/enclosure link selection.
- **D-1** (13/14): Fixes both regressions and adds date/translation coverage, but lacks focused regression coverage for Atom self/enclosure link selection.
- **D-2** (13/14): Fixes invalid dates, filters Atom self/enclosure links, and restores translated loading text. No focused regression tests were added despite the task requirement.
- **D-3** (11/14): Fixes invalid dates, filters Atom self/enclosure links, and restores Chinese loading text. No focused regression tests were added despite the requirement.

