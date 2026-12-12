# Geist for the native reader

The two static TrueType faces come from [Geist Variable](../../src/assets/fonts/Geist-Variable.woff2) in this repository. Copyright 2024 The Geist Project Authors. The source and both converted fonts use the [SIL Open Font License 1.1](OFL.txt). Include this copyright notice and license when distributing the fonts with the app. No system fonts are bundled.

To regenerate the files, run these commands from the repository root using FontTools 4.63.0 with Brotli support. The first step creates an intermediate variable font. Generate the semibold face before replacing the intermediate with the regular face.

```sh
cp src/assets/fonts/OFL.txt native/fonts/OFL.txt
fonttools ttLib.woff2 decompress src/assets/fonts/Geist-Variable.woff2 -o native/fonts/Geist-Regular.ttf
fonttools varLib.instancer native/fonts/Geist-Regular.ttf wght=600 --static --update-name-table --no-recalc-timestamp -o native/fonts/Geist-SemiBold.ttf
fonttools varLib.instancer native/fonts/Geist-Regular.ttf wght=400 --static --update-name-table --no-recalc-timestamp -o native/fonts/Geist-Regular.ttf
```

## Archimedes wordmark

[The original SVG component](../../src/brand/ArchimedesWordmark.tsx) defines the condensed Newsreader outlines and custom dot above the “i”. The native reader uses [wordmark.png](wordmark.png), rendered from that component with the original view box, transforms and paths. We set `currentColor` to white and rasterized it on a transparent background with `rsvg-convert --width=432`, four times the 108 px display width. The reader applies the theme color at runtime.

The Geist license above covers the bundled typefaces. The wordmark comes separately from the project's brand artwork.
