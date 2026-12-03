# mbingpdf

A TypeScript library for generating production-grade PDF documents in any JavaScript runtime: browsers, Node, Bun, Deno and edge functions.

**Status: 0.2, early.** On npm as [`mbingpdf`](https://www.npmjs.com/package/mbingpdf). The API may still change before 1.0; every release is recorded in [CHANGELOG.md](CHANGELOG.md), and [docs/09-versioning.md](docs/09-versioning.md) says how versions are numbered.

```sh
npm install mbingpdf
```

```ts
import { Document, Page, Row, Stack, Text, Image, render, mm } from "mbingpdf";

const pdf = await render(
  Document(
    { title: "Invoice INV-0042" },
    Page(
      { size: "A4", margin: mm(20), footer: ({ page, pages }) => Text({ align: "center" }, `Page ${page} of ${pages}`) },
      Row({ justify: "space-between" }, Image({ src: logo, width: mm(40) }), Text({ size: 22 }, "Invoice")),
      Stack({ gap: 4 }, Text("Yayasan Contoh"), Text("Jl. Merdeka No. 17, Bandung")),
    ),
  ),
); // Uint8Array
```

What works today:

- **Documents** (`mbingpdf`) — rows and stacks with flexbox-style sizing, tables with repeated headers, lists, multi-column sections, grids, text with mixed styles and links, images, SVG artwork and QR codes as vectors, absolute positioning and free drawing. Content flows over pages with forced breaks, keep-together, keep-with-next and widow/orphan control; headers and footers know the page number and total; headings become bookmarks and a table of contents.
- **Barcodes and charts** — Code 128, EAN-13, EAN-8, UPC-A, Code 39 and ITF as vectors (`mbingpdf/barcode` for the patterns alone); bar, line and pie charts; text on a `Canvas`.
- **Forms** — text fields (with comb boxes for ID numbers), check boxes, radio groups, drop-down lists and signature places the reader fills in on screen; they meet PDF/A and PDF/UA.
- **Images** — JPEG embedded as it is, PNG with its transparency, and WebP (lossy, lossless and transparent) decoded by the library itself, with the same pixels as libwebp on every runtime (`mbingpdf/webp`).
- **Themes** — fonts with weights, colours and text styles defined once with `defineTheme` and used by name.
- **Print** — CMYK and spot colours, bleed, crop and registration marks, ICC output intent, PDF/X-4.
- **Standards** — PDF/A-2 and PDF/A-3 for archiving, and tagged PDF with PDF/UA-1 for accessibility: headings, lists, tables and figures become the file's structure. Checked with veraPDF in the tests.
- **Protection** — password encryption with AES-256 and permissions; digital signatures (PAdES) with RSA or elliptic-curve keys, a signing service or a time-stamping authority (`mbingpdf/sign`); files attached inside the PDF, including Factur-X e-invoices.
- **Text** (`mbingpdf/text`) — Unicode line breaking, hyphenation for English and Indonesian, justification, font fallback and fit-to-width.
- **Fonts** (`mbingpdf/font`) — TrueType, OpenType/CFF and (on servers) WOFF2: subsetting, variable-font instancing, and shaping (ligatures, kerning, accents) that matches HarfBuzz for Latin, Greek and Cyrillic.
- **Preview** (`mbingpdf/svg`) — the same pages as SVG, for showing a document on screen. [`@mbingpdf/react`](https://github.com/navis23/mbingpdf-engine/tree/main/packages/react) and [`@mbingpdf/vue`](https://github.com/navis23/mbingpdf-engine/tree/main/packages/vue) wrap it in a `PdfPreview` component.
- **Images** (`mbingpdf/image`) — JPEG and PNG, embedded without re-encoding where possible.
- **The PDF writer** (`mbingpdf/core`) — pages, vector graphics, RGB and CMYK colour, opacity, print boxes, the 14 standard fonts.

[`@mbingpdf/dev`](https://github.com/navis23/mbingpdf-engine/tree/main/packages/dev) adds a preview server that redraws a document on every save.

**[mbingpdf.enterbiner.com](https://mbingpdf.enterbiner.com)** has the documentation and a [playground](https://mbingpdf.enterbiner.com/playground/) that runs the library in your browser.

## Documentation

- [Quick start](./docs/guide/quick-start.md) — from a first document to themes, tables and print.
- [Element reference](./docs/guide/elements.md) — every element and its properties.
- [Moving a printed page to mbingpdf](./docs/guide/adopting.md) — for an app that prints HTML today.
- [`examples/`](./examples) — starter templates: invoice, report, letter, certificate, label sheet, rental form to fill in. Build them with `pnpm build && pnpm --filter mbingpdf-examples build`.
- [Benchmarks](./docs/benchmarks.md) — speed and file size next to PDFKit, pdfmake and @react-pdf/renderer.
- [`docs/`](./docs/README.md) — the design and the roadmap.

## Development

```sh
pnpm install
pnpm check          # lint, typecheck, test, build, size
pnpm test:update    # approve changed output (golden images and digests) after reviewing it
pnpm test:runtime   # built package gives byte-identical output on Node, Deno and Chromium
pnpm size           # gzip size of each entry point against its budget
pnpm site:dev       # the website (site/), with live reload
```

The tests use `qpdf` for structural checks when it is installed, and render every sample with pdf.js and PDFium to compare against approved images in `packages/mbingpdf/test/golden/`.

## Goals

- Describe a document; the engine handles layout, page breaks, headers and footers.
- Text measured from the font itself, so output is identical on every runtime.
- Print-ready: CMYK, bleed, trim marks, PDF/X-4.
- Typed themes: brand fonts, colours and styles defined once.
- Framework-neutral, with optional React and Vue preview components.

## Licence

MIT
