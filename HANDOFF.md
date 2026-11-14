# HANDOFF — mbingpdf
_Updated: 2026-11-14 12:58 WIB · Session 5 · Milestone: M6 Advanced (M0–M5 done but for manual checks) · Branch: main_

## Where we are
mbingpdf 0.2.3, `@mbingpdf/react` and `@mbingpdf/vue` 0.1.2 and `@mbingpdf/dev` 0.1.1 are on npm (tag `v0.2.3`).
Both applications now make all their documents with the library: the running-event app (Vue, round 6 clean) and
the rental app (React, rounds 1 and 2 answered). Every release is recorded in a dated root `CHANGELOG.md` and as a
GitHub Release. M6 goes on by demand.

## Done this session
- Running-event app round 5: `maxImageDpi` stores oversized images at the size they are drawn
  (`src/image/resize.ts`, `src/layout/render.ts`); released as 0.2.1. Round 6 came back clean.
- Rental app round 1 (0.2.2, adapters 0.1.2): headers and footers measured per page; a heading never ends a page
  even alone in its box; percentage heights inside `Absolute` (`src/layout/engine.ts`); letter-spaced text stays
  copyable (`paint.ts`, `pdf.ts`); themes without circular types (`theme.ts`); `leading` on text; `PdfPreview`
  `fallback` and a quieter lazy `usePdf` (`packages/react`, `packages/vue`).
- Rental app round 2 (0.2.3): no stray space after a letter-spaced label; image advice corrected in
  `docs/guide/adopting.md` (photographs stay JPEG).
- Changelog and versioning: `scripts/changelog.mjs` writes the root `CHANGELOG.md` on `pnpm version`;
  `docs/09-versioning.md` is the policy; GitHub Releases exist for v0.1.0 to v0.2.3; the Release workflow now
  tags and writes the GitHub Release itself (`.github/workflows/release.yml`).
- Answers written into both apps' own notes files (uncommitted there, by design).

## In progress (not finished)
Nothing half-done.

## Next steps (in order)
1. Ask the owner which M6 item comes next; recommended: interactive forms (AcroForm), then digital signatures
   (both fit the rental agreement). Plan in `docs/05-roadmap.md`, M6.
2. If either app reports again, read the new round in its mbingpdf notes file and fix what it finds.
3. At the next release, watch the workflow's new "Tag and write the GitHub Release" step: it has never run.
4. Follow-ups only on demand: preview zoom; a JPEG encoder so `maxImageDpi` can shrink photographs (row 96,
   deferred until a third application with photographs asks); `maxLines`; long-table speed; crop marks in the SVG
   preview; GS1-128, Data Matrix, PDF417; WOFF2 in browsers (row 79).
5. To release: `pnpm changeset` per change, `pnpm version`, commit "Version x.y.z", push, wait for CI, then
   `gh workflow run release.yml --ref main -f dry-run=false`. Details in `docs/09-versioning.md`.

## Waiting on the owner
- Which M6 item comes next (suggested: forms).
- Confirming the versioning rule in `docs/09-versioning.md` (below 1.0: fixes and non-breaking additions are
  patches; minors only for changes an application must act on).
- Manual checks with Acrobat: PDF/X-4 preflight, copying text, the accessibility checker on a PDF/UA file.

## Decisions this session
- Images stored at drawn size → row 90 · per-page headers and footers → row 91 · headings never end a page → row 92
- Percentage heights in `Absolute` → row 93 · copyable letter spacing → row 94 · theme types → row 95
- `maxImageDpi` leaves JPEG alone → row 96 · versioning and changelog → row 97

## Health
- Git: clean · last commit 22007f3 One dated changelog for every release (before this record) · in sync
- Checks: typecheck pass · lint pass (5 old warnings) · build pass · size pass · tests 626 of 626 pass
- Published: mbingpdf 0.2.3; @mbingpdf/react, /vue 0.1.2; @mbingpdf/dev 0.1.1 — all with provenance

## Gotchas / don't redo
- The repo is public; the two apps are private. Keep their details generic in committed files.
- Run `vitest` from the repository root; never `--root /` (it scans the disk and hangs). Put throwaway probes
  under `packages/mbingpdf/test/.tmp/` and delete them.
- Run checks as their own step before committing; look at CI before the next push.
- CI's gzip measures about 1 kB more than this machine's: leave size budgets a few kB of room.
- `UPDATE_GOLDEN=1` also rewrites PNGs with invisible differences: `git checkout` them, keep `digests.json`.
- CI type-checks before it builds: nothing may depend on `dist/` existing (the site maps to source).
- Release: never give `actions/setup-node` a `registry-url`. `npm view` lags a few minutes after a publish; the
  workflow log is the truth. Never edit `CHANGELOG.md` at the root by hand: it is generated.
- On 0.x a caret range does not cross minors, which is why non-breaking work ships as patches.
- Letter spacing: `Tc` alone does not make poppler extract the words; the `ActualText` span does. pdf.js still
  splits widely spaced text (known, documented).
- Photographs are smaller as JPEG than as PNG or WebP decoded to pixels; do not advise otherwise.
- WebP: compare against libwebp; VP8 tables came from the installed library, never type them.
- `pkill -f <pattern>` in a Bash call can match its own shell and kill it.
- Chart colours and anything from the theme must be resolved inside `draw`, not when the element is made.
- Barcode patterns typed from memory were wrong twice; the scanners (zbar, ZXing) are the judge.
- veraPDF runs from Docker image `verapdf/cli`. Do not use Yoga; no Brotli decoder without a decision (row 79).
- Toolchain here: Node 26, pnpm 10, Deno 2, system Chromium, qpdf, poppler, zbar, ZXing, Docker, ImageMagick.
  No Bun (CI covers it).

## Resume checklist
1. Read this file, then `CLAUDE.md` if it exists, then M6 in `docs/05-roadmap.md`.
2. `git status` / `git log -5` — confirm it matches "Health" above.
3. Start "Next steps" #1.
