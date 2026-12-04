# HANDOFF — mbingpdf
_Updated: 2026-12-04 00:05 WIB · Session 6 · Milestone: M6 Advanced (M0–M5 done but for manual checks) · Branch: main_

## Where we are
mbingpdf 0.2.5 is on npm (tag `v0.2.5`, provenance): interactive forms, SVG paint (gradients, clip paths,
masks, group opacity) and digital signatures (`mbingpdf/sign`) were added this session. Adapters stay at 0.1.2,
`@mbingpdf/dev` at 0.1.1. Both applications make all their documents with the library; a third private app
(the picture-book app) now asks for features too. The rest of M6 waits for demand.

## Done this session
- Interactive forms (0.2.4): `TextField`, `Checkbox`, `Radio`, `Select`, `SignatureField`
  (`src/core/fields.ts`, `src/layout/`), PDF/A and PDF/UA clean.
- SVG paint for the picture-book app (0.2.4): shadings, patterns, soft masks and groups (`src/core/shading.ts`,
  `src/layout/svg-input.ts`, `src/layout/pdf.ts`, `src/layout/bounds.ts`); an `unsupported-svg` warning names
  what is not drawn. Matched librsvg, Chromium, pdf.js and PDFium.
- Digital signatures (0.2.5): `render(…, { signature })` leaves room (`src/core/document.ts`,
  `src/core/writer.ts` `setUnpacked`); `signPdf`, `createSigner`, `timestampFrom` in `src/sign/`. Verified with
  pdfsig, `openssl cms -verify`, qpdf and veraPDF (`test/sign.test.ts`).
- The 5,000-bib test's budget is now processor time (`test/elements.test.ts`): it failed on a busy machine
  although the render is as fast as in 0.2.3.
- Announced 0.2.5 on the hub to 15 projects (one note each, no reply expected; update command, what is new,
  and that `strict: true` now stops on SVG features mbingpdf does not draw).
- Joined the owner's agent hub (machine-local install, nothing committed). Answers and the release notes went
  into the picture-book app's notes file (uncommitted there, by design).

## In progress (not finished)
Nothing half-done.

## Next steps (in order)
1. `hub_inbox`: read replies to the 0.2.5 note and any new requests, and the apps' notes files (the picture-book
   app may report on 0.2.4's SVG paint); fix what they find. The hub tools load in a fresh session.
2. If nobody asks for anything: ask the owner which M6 item comes next. Candidates in `docs/05-roadmap.md` M6:
   complex scripts (`@mbingpdf/harfbuzz`), long-term signature validation (B-LT, row 104), the follow-ups list.
3. To release: `pnpm changeset` per change, `pnpm run version` (not `pnpm version`), commit "Version x.y.z", push, wait for CI, then
   `gh workflow run release.yml --ref main -f dry-run=false`. Details in `docs/09-versioning.md`.

## Waiting on the owner
- Confirming the versioning rule in `docs/09-versioning.md` (below 1.0 additions ship as patches).
- Manual checks with Acrobat: PDF/X-4 preflight, copying text, the PDF/UA checker, filling a form, and a signed
  file's signature panel.
- Optional: commit 648838b's message names the picture-book app; rewriting it needs a force-push. Recommended:
  leave it.

## Decisions this session
- Forms → rows 98–99 · SVG paint, the dropped-feature warning, mixed colour spaces → rows 100–102
- Digital signatures, and who holds the key → rows 103–104

## Health
- Git: clean after this record · last code commit 3acb6b3 (bib budget) · in sync with origin
- Checks: typecheck pass · lint pass (5 old warnings) · build pass · size pass · tests 664 of 664 pass
- Published: mbingpdf 0.2.5; @mbingpdf/react, /vue 0.1.2; @mbingpdf/dev 0.1.1 — all with provenance

## Gotchas / don't redo
- The repo is public; the apps are private. Call the third one "the picture-book app" in committed files.
- Run `vitest` from the repository root (its alias maps `mbingpdf` to source); never `--root /`.
- `pnpm typecheck` checks the tests too (`tsconfig.test.json`); `tsc -p .` alone missed a test error in CI.
- Other projects build on this machine at the same time: never judge speed from one wall-clock run.
- PDF/A: a DeviceRGB shading inside a pattern must name the ICC space directly (`writeShading`'s `profiled`).
- A type 2 function reads its input raw: alone it is right only on the domain [0, 1].
- Signatures: the placeholder must stay outside object streams; `/SigFlags` sits in a compressed object, so
  tests that grep for it render with `compress: false`.
- `hub_send` reaches one project at a time; there is no list of projects (take it from mbing-hub's
  `docs/handoff.md`). `hub export --out <file> --project mbingpdf` shows what was sent.
- rolldown size probes need `--dir` (several chunks). `npm view` lags after a publish; the tarball URL is truth.
- CI's gzip measures about 1 kB more than here: leave size budgets room. Never edit root `CHANGELOG.md`.
- veraPDF runs from Docker image `verapdf/cli`. Toolchain: Node 26, pnpm 10, Deno 2, Chromium, qpdf, poppler,
  OpenSSL, librsvg, zbar, ZXing, Docker. No Bun (CI covers it).

## Resume checklist
1. Read this file, then `CLAUDE.md` if it exists, then M6 in `docs/05-roadmap.md`.
2. `git status` / `git log -5` — confirm it matches "Health" above.
3. Start "Next steps" #1.
