/**
 * SVG artwork beyond flat colour: gradients, clip paths, masks and group opacity, drawn as
 * vectors in the PDF and the same way in the SVG preview; and what is not drawn, named.
 * (How each looks next to librsvg is checked in svg-input.test.ts.)
 */
import { describe, expect, test } from "vitest";
import { cmyk, PdfDocument, PdfName, rgb, spot } from "../src/core/index.ts";
import { Document, Font, mm, Page, render, Stack, Svg, Text } from "../src/index.ts";
import { parseSvg } from "../src/layout/svg-input.ts";
import { renderSvg } from "../src/svg/index.ts";
import { env, readFont } from "./harness/env.ts";
import { validate, veraPdf } from "./harness/verapdf.ts";

const inter = new Font(readFont("Inter-Variable"));
const latin1 = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);
const svg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">${body}</svg>`;

/** One drawing with every kind of paint, clip and mask. */
const SHEET = svg(
  '<defs><linearGradient id="sky" x2="0" y2="1"><stop offset="0" stop-color="#1d4e89"/><stop offset="1" stop-color="#fef3c7" stop-opacity="0.4"/></linearGradient>' +
    '<radialGradient id="sun" fx="0.3" fy="0.3"><stop offset="0" stop-color="currentColor"/><stop offset="1" stop-color="white"/></radialGradient>' +
    '<linearGradient id="bands" x2="0.2" spreadMethod="repeat"><stop offset="0" stop-color="#1d3557"/><stop offset="1" stop-color="#a8dadc"/></linearGradient>' +
    '<clipPath id="window"><rect x="10" y="10" width="80" height="50" rx="8"/></clipPath>' +
    '<mask id="fade"><rect x="0" y="0" width="200" height="120" fill="url(#sky)"/></mask></defs>' +
    '<g clip-path="url(#window)"><rect width="200" height="120" fill="url(#sky)"/><circle cx="60" cy="50" r="25" fill="url(#sun)"/></g>' +
    '<rect x="100" y="10" width="90" height="50" fill="url(#bands)" stroke="url(#sky)" stroke-width="4"/>' +
    '<g opacity="0.6" mask="url(#fade)"><circle cx="50" cy="90" r="20" fill="#e63946"/><circle cx="70" cy="90" r="20" fill="#2a9d8f"/></g>',
);

const sheet = (props: object = {}, documentProps: object = {}) =>
  Document(
    { font: inter, title: "Paint", lang: "en", ...documentProps },
    Page(
      { size: [240, 160], margin: 20 },
      Svg({ src: SHEET, width: 200, alt: "A test sheet", ...props }),
    ),
  );

describe("SVG paint", () => {
  test("gradients, clips, masks and group opacity become display items", () => {
    const items = parseSvg(SHEET).items(rgb(1, 0, 0));
    const types = (list: readonly { type: string; items?: readonly unknown[] }[]): string[] =>
      list.flatMap((item) => [
        item.type,
        ...(item.items ? types(item.items as { type: string }[]) : []),
      ]);
    expect(types(items as never)).toEqual([
      "clip",
      "path",
      "path",
      // The repeated gradient's fill, then its stroke in a gradient of its own.
      "path",
      "path",
      "mask",
      "group",
      "path",
      "path",
    ]);
    const [clip, bands, rim, mask] = items as never as [
      { items: { gradient: { stops: { color: unknown }[] } }[] },
      { gradient: { spread: string } },
      { stroke: { gradient: unknown } },
      { mode: string; items: { isolated: boolean; opacity: number }[] },
    ];
    // currentColor in a stop is the Svg's colour.
    expect(clip.items[1]?.gradient.stops[0]?.color).toEqual(rgb(1, 0, 0));
    expect(bands.gradient.spread).toBe("repeat");
    expect(rim.stroke.gradient).toBeDefined();
    expect(mask.mode).toBe("luminance");
    expect(mask.items[0]).toMatchObject({ isolated: true, opacity: 0.6 });
  });

  test("the PDF draws them as shadings, patterns, soft masks and groups, never as an image", async () => {
    const pdf = latin1(await render(sheet(), { compress: false, deterministic: true }));
    expect(pdf).not.toContain("/Subtype/Image");
    expect(pdf).toContain("/ShadingType 2");
    expect(pdf).toContain("/ShadingType 3");
    expect(pdf).toMatch(/\/Sh\d+ sh/);
    // The stroke's gradient is a pattern; the opacities are soft masks of gray shadings.
    expect(pdf).toContain("/PatternType 2");
    expect(pdf).toMatch(/\/Pattern CS\n\/P\d+ SCN/);
    expect(pdf).toContain("/S/Luminosity");
    expect(pdf).toContain("/S/Transparency");
    // The repeated gradient is written out over the periods the shape needs.
    expect(pdf).toMatch(/\/Domain\[0 5\]/);
  });

  test("a stroke-only or fill-only shape with opacity needs no group", async () => {
    const lone = svg('<circle cx="50" cy="50" r="30" fill="red" opacity="0.5"/>');
    const both = svg(
      '<circle cx="50" cy="50" r="30" fill="red" stroke="blue" stroke-width="8" opacity="0.5"/>',
    );
    const make = async (src: string) =>
      latin1(await render(Document(Page(Svg({ src, width: 100 }))), { compress: false }));
    expect(await make(lone)).not.toContain("/S/Transparency");
    expect(await make(both)).toContain("/S/Transparency");
  });

  test("gradient colours go the way solid colours go: CMYK and spot inks stay so", async () => {
    const fade = svg(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="currentColor"/><stop offset="1" stop-color="white"/></linearGradient></defs>' +
        '<rect width="200" height="120" fill="url(#g)"/>',
    );
    const make = async (color: unknown) =>
      latin1(
        await render(Document(Page(Svg({ src: fade, width: 100, color } as never))), {
          compress: false,
        }),
      );
    expect(await make(cmyk(0.1, 0.8, 0.2, 0))).toContain("/ColorSpace/DeviceCMYK");
    expect(await make("#336699")).toContain("/ColorSpace/DeviceRGB");
    // One ink fading to white is that ink from full to none.
    const ink = spot("PANTONE 286 C", cmyk(1, 0.75, 0, 0.02));
    const spotFade = svg(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>' +
        '<rect width="200" height="120" fill="url(#g)"/>',
    );
    const pdf = latin1(
      await render(Document(Page(Svg({ src: spotFade, width: 100, color: ink }))), {
        compress: false,
      }),
    );
    expect(pdf).toMatch(/\/ColorSpace \d+ 0 R/);
    expect(pdf).toContain("/Separation/PANTONE#20286#20C");
  });

  test("monochrome paints gradients in the one colour too", () => {
    // A mask keeps its own shades: it says what shows, not in what colour.
    const items = parseSvg(SHEET).items(rgb(0, 0, 1), true);
    const flat = JSON.stringify(items, (key, value) => (key === "mask" ? undefined : value));
    expect(flat).not.toContain('"gradient"');
    expect(flat).toContain('"fill":{"space":"rgb","r":0,"g":0,"b":1}');
  });

  test("the preview draws the same gradients, clips and masks", () => {
    const [page] = renderSvg(sheet());
    expect(page).toContain("<linearGradient");
    expect(page).toContain("<radialGradient");
    expect(page).toContain('spreadMethod="repeat"');
    expect(page).toContain("<clipPath");
    expect(page).toContain("<mask");
    expect(page).toContain('stop-opacity="0.4"');
  });

  test("what is not drawn is named, and strict stops the render", async () => {
    const lossy = svg(
      '<style>.a { fill: red }</style><text id="title" x="10" y="20">Hi</text><image href="a.png" width="10" height="10"/>' +
        '<defs><pattern id="dots" width="4" height="4"><circle cx="2" cy="2" r="1"/></pattern></defs>' +
        '<g id="blurred" filter="url(#blur)"><rect width="10" height="10" fill="url(#dots)"/></g>' +
        '<path d="M0 0 L10 10" stroke="black" marker-end="url(#arrow)"/>' +
        '<rect width="10" height="10" fill="url(#nowhere)"/>',
    );
    // Only the line is drawn: a fill of an unknown pattern or of nothing paints nothing.
    expect(parseSvg(lossy).items(rgb(0, 0, 0))).toHaveLength(1);
    expect(parseSvg(lossy).dropped).toEqual([
      "a <style> sheet (its rules are not read)",
      '<text id="title">',
      "<image>",
      'filter on <g id="blurred">',
      'pattern fill <pattern id="dots">',
      "markers on <path>",
      "paint url(#nowhere), which is not in the drawing",
    ]);
    const document = Document(Page(Stack(Text("Above"), Svg({ src: lossy, width: 50 }))));
    const warnings: { code: string; message: string; path?: string }[] = [];
    await render(document, { onWarning: (warning) => warnings.push(warning) });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      code: "unsupported-svg",
      path: "Document > Page[0] > Stack[0] > Svg[1]",
    });
    expect(warnings[0]?.message).toContain('<text id="title">');
    await expect(render(document, { strict: true })).rejects.toThrow(/does not draw/);
    // A drawing that uses only what is drawn says nothing.
    const quiet: unknown[] = [];
    await render(sheet(), { onWarning: (warning) => quiet.push(warning) });
    expect(quiet).toEqual([]);
  });

  test("the core paints a shading inside a clip and fills with a pattern", () => {
    const doc = new PdfDocument({ compress: false });
    const page = doc.addPage({ size: [100, 100] });
    const shading = doc.createShading({
      kind: "axial",
      coords: [0, 0, 100, 0],
      stops: [
        { offset: 0, color: cmyk(1, 0, 0, 0) },
        { offset: 0.5, color: rgb(1, 1, 1) },
        { offset: 1, color: cmyk(0, 1, 0, 0) },
      ],
    });
    expect(shading.space).toBe("cmyk");
    page.content.save().rect(10, 10, 80, 80).clip().endPath().shading(shading).restore();
    page.content.fillPattern(doc.createPattern(shading)).rect(0, 0, 10, 10).fill();
    page.end();
    const pdf = latin1(doc.finish());
    expect(pdf).toContain("/Sh1 sh");
    expect(pdf).toContain("/Pattern cs\n/P1 scn");
    // Three stops, two segments stitched together; white is no colour on paper.
    expect(pdf).toContain("/FunctionType 3");
    expect(pdf).toContain("/C0[0 0 0 0]/C1[0 1 0 0]");
    expect(new PdfName("Sh1").value).toBe("Sh1");
  });

  test.skipIf(!veraPdf)(
    "artwork with gradients, clips and masks meets PDF/A-2b, also in a CMYK print file",
    async () => {
      const press = env.icc.slice();
      press.set([0x70, 0x72, 0x74, 0x72], 12);
      const files = {
        screen: await render(sheet(), { conformance: "PDF/A-2b" }),
        print: await render(
          Document(
            { font: inter, title: "Paint" },
            Page(
              { size: [240, 160], margin: 20, bleed: mm(3) },
              Svg({ src: SHEET, width: 200, color: cmyk(0, 0.6, 1, 0) }),
            ),
          ),
          {
            conformance: ["PDF/X-4", "PDF/A-2b"],
            outputIntent: { profile: press, identifier: "CGATS TR 001" },
          },
        ),
        tagged: await render(sheet(), { conformance: "PDF/A-2a" }),
      };
      expect(await validate(files, "auto")).toEqual({
        screen: "2b: ok",
        print: "2b: ok",
        tagged: "2a: ok",
      });
      const ua = await render(sheet(), { conformance: "PDF/UA-1" });
      expect(await validate({ ua }, "ua1")).toEqual({ ua: "ua1: ok" });
    },
    180_000,
  );
});
