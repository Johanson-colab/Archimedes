# Archimedes native PowerPoint templates

The task chooses Light or Dark. The host supplies the original PPTX and its catalog; do not redraw the template or change its background, logos, dimensions, typography or fixed artwork. Do not include its template guide. Read the catalog before outlining; select and repeat its 16 native layouts to fit the paper. Slide count is determined by the paper and the selected length, not the 16 example pages.

Each slide in slide_spec.json must contain:

- id, template_layout (catalog layout name), template_text (a mapping from named catalog text slots to strings), elements (image elements only), speaker_notes and evidence.
- Fill titles, captions, sources and relevant body slots using the catalog. Unused mapped text slots are cleared. Keep each field within max_chars; split dense content into more slides. The max is a guard, not proof that text fits; visual review is required.
- Each image element has kind:"image", path relative to workdir, template_slot:"image1" (or another catalog slot), and alt. All required image slots in the chosen layout need an actual image. Source figures retain their aspect ratio; select another layout to enlarge a dense figure.
- Preserve the existing evidence records and outline figure_ref links. Evidence element_indices refer to the image elements; document redraws or deliberate omissions with reasons. Codex audit_deck remains required.

Example:

```json
{"slides":[{"id":"s1","template_layout":"figure","template_text":{"section_label":"METHOD","title":"Research plan search","caption":"Original architecture diagram","source":"Source: paper, Figure 1"},"elements":[{"kind":"image","template_slot":"image1","path":"figures/figure1.png","alt":"Original method diagram"}],"speaker_notes":"Explain the paper's actual components.","evidence":[{"source_id":"fig1","mode":"original","element_indices":[0]}]}]}
```

Run scripts.render_pptx normally with the managed Python. The host-selected template automatically routes rendering to scripts.render_template. Generated text and shapes stay native/editable; inserted paper figures remain images. Follow rendering with scripts.export_preview and visual QA. Do not substitute a newly drawn PptxGenJS design for the selected original template.
