# Paper to Slides: environment and native templates

Tracking: [#462](https://github.com/Johanson-colab/Archimedes/issues/462).
Scope approval: the user's explicit request to complete dependency management first,
then integrate their Light/Dark Archimedes PowerPoint templates, recorded in #462.

## User workflow

Open Paper to Slides and check the environment panel. **Prepare environment** reuses
compatible existing tools and downloads missing tools into the Archimedes user-data
directory. It does not install global Conda/npm packages or modify system PATH.
Progress, cancellation, retry and explicit verification are available on the page.
Generation remains disabled until the environment passes a real PPTX → PDF → PNG
conversion. The page also checks MinerU token presence and whether the selected
native CLI exists. CLI authentication and MinerU token validity are checked when
those services are actually used, not inferred from presence.

Select a PDF, Codex or Claude Code, language, length and **Archimedes Light/Dark**.
The native task receives absolute Python, Node, converter and template paths.
Upstream Conda and global npm examples are superseded by these managed paths.
The token is supplied through the child environment, never embedded in the prompt.
PDF extraction still uploads to MinerU; synthetic/render-only work and verified
extraction reuse do not require another upload or a MinerU token.

## Managed runtime

`shared/paper-slides-runtime.json` pins UV, Node and official LibreOffice assets by
platform/architecture and SHA-256. Noto Sans SC is downloaded from a pinned Google
Fonts commit with a checksum. Python 3.12.12 is installed through pinned UV's managed
Python distribution. Python requirements pin direct versions; transitive Python
dependencies are resolved at install time (there is no full hashed Python lock yet).
Node dependencies use a v3 integrity-pinned npm lockfile and installation scripts
are disabled. Installation subprocesses receive no Environment vault keys.

The versioned cache contains interpreters, Python libraries, Node modules, converter,
fonts and a readiness certificate. Readiness depends on selected executable/module/
font file metadata and bundled recipe/script digests, and is invalidated by an
explicit re-verification. This is a local cache validity check, not protection
against a malicious process with the same user's filesystem access.

PDF rasterization uses **PDFium through pypdfium2**, so Poppler is unnecessary.
LibreOffice uses a separate temporary user profile per conversion. Failed/stale PDF
output is never accepted as a fresh conversion. The original template font names
stay in the PPTX. Noto Sans SC provides CJK and fallback rendering on macOS/Linux;
Microsoft fonts such as Segoe UI are not redistributed. Rendering may differ when
the original fonts are unavailable, so generated decks still require visual QA.

Automatic download recipes cover macOS arm64/x64 and Windows x64. Python/Node
bootstrap recipes also cover Linux x64/arm64, where LibreOffice must already be
installed. Unsupported combinations fail explicitly. Fresh automatic setup and
conversion were tested on **macOS arm64**; Windows MSI extraction and macOS x64
execution have not been tested on their native machines. First use requires
network access and significant download/disk space; later runs reuse the cache.
There is no cache-management UI yet. Restart after cancellation can reuse verified
downloads; setup errors never produce a readiness certificate.

Original third-party licenses remain in their downloaded distributions/packages.
Noto Sans SC's OFL notice is included. UV is MIT/Apache-2.0, Node uses its bundled
license notices, LibreOffice uses MPL/LGPL licensing, and pypdfium2/PDFium include
their upstream BSD/Apache and third-party notices. The two PPTX files are the user's
supplied Archimedes templates and are copied intact with checksums in the catalog.

Codex uses the task-scoped `archimedes_export_slides_preview` host tool for conversion
because its native sandbox can prohibit LibreOffice startup. Each export requires
an explicit operation approval, accepts only workspace-contained PPTX/output paths,
uses a temporary input snapshot, and returns bounded PDF/PNG results. It does not
grant a general shell or a broader sandbox permission. Denied approval performs
no conversion. Older native slide sessions without this tool are continued once
in a new native session using saved conversation context; normal Work history
is retained. Claude can use the managed preview script directly.

## Native template rendering

The supplied files live under `electron/assets/paper-slides-templates/`. They include
16 content layouts plus a guide page. `catalog.json` names their editable text and
image slots and records the source hashes/dimensions. The guide is not delivered.

`render_template.py` duplicates the selected original slide XML and retains its
masters, layouts, themes, backgrounds, logos and original text formatting. It fills
named text slots, contains original figures in native image frames, updates page
numbers and adds speaker notes. Missing figures, unknown slots/layouts and excessive
text fail explicitly. Native text/shapes stay editable; paper figures remain images.
Visual QA is still required; slot character limits cannot guarantee text fit.

Both backend skills receive `references/archimedes-template.md`. Their standard
`scripts.render_pptx` route uses the host-selected native template automatically;
the model is not merely asked to imitate a color palette. A workspace copy is
immutable by checksum. An unmodified Archimedes-managed skill can upgrade with its
old source retained; user-modified, unmanaged or additional resources are preserved
and require explicit resolution instead of being silently overwritten.

## Verification

```sh
node --test electron/paper-slides-environment.test.cjs electron/paper-to-slides.test.cjs
node scripts/capture-paper-slides-environment.cjs
# Use the managed Python and its launch environment:
python scripts/check-paper-slides-templates.py /tmp/archimedes-template-check
# Opt-in live native-provider checks on macOS (authenticated CLI required):
npx --no-install electron scripts/check-paper-slides-native.cjs codex
npx --no-install electron scripts/check-paper-slides-native.cjs claude
```

The layout verifier uses synthetic figures/text, preserves masters byte for byte,
checks every internal relationship and speaker note, and converts/rasterizes all
16 layouts in both themes. No research PDF is uploaded during these tests. The
native-provider test is render-only and uses a temporary workspace; its test
approval callback authorizes operations for that fixture. This does not bypass
production native approval settings. Codex uses an ephemeral test session.

Recorded results on macOS arm64:

- Fresh managed Python/Node/LibreOffice/font installation passed actual conversion,
  without relying on existing system tools or the Codex desktop private runtime.
- All 32 template pages (16 layouts in each theme) passed structural checks and
  PDF/PNG conversion, followed by contact-sheet visual inspection.
- Real Codex (Dark) and Claude Code (Light) each generated a two-slide synthetic
  PPTX, PDF and two PNG previews. Full paper extraction through MinerU was not rerun.
- Focused tests: 72 passed. Full suite: 1,710 passed, seven skipped, one failed
  out of 1,718. The failure is the local LaTeX smoke test missing `phvr7t.tfm`,
  also reproduced on unchanged `main`.
- Type checks, renderer build, theme checks and `git diff --check` passed.

The first managed installation occupies approximately 2 GB in the local cache;
these downloaded binaries are not committed or bundled into the application.

| Paper UI before | Paper UI after |
| --- | --- |
| ![Before](assets/slides-managed-runtime/paper-before.png) | ![After](assets/slides-managed-runtime/paper-after.png) |

Same fixture, 1400×1000 viewport and theme. The real component's static markup is
captured in Chromium, with a prepared environment supplied as fixture state.
Dark-theme UI pairs and all-layout contact sheets are committed alongside it.
