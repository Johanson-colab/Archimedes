# paper2slides provenance

Source: https://github.com/QuZhan51496/paper2anything, commit 72bf82dfe7bc8c170d64ed30086e178ddad50210, Apache License 2.0; see LICENSE.

`claude/` is based on the upstream paper2slides skill. `codex/` adds evidence auditing, stage fingerprints, environment checks, and guidance revisions. Both now carry Archimedes-specific managed-runtime and native-template integration: PDFium page rendering, managed Node selection, and template/preview adapters. Archimedes changes the installed skill name to `archimedes-paper2slides` to avoid overwriting user skills. Neither bundle includes credentials. Unmodified managed installations can upgrade with the previous source retained; modified or unmanaged resources are never silently overwritten.
