import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { SharedItem } from "../src/index.ts";
import { Document, layoutDocument, Page, Row, render, Stack, Svg, Text } from "../src/index.ts";
import { parsePathData, parseSvg } from "../src/layout/svg-input.ts";
import { type PathItem, pathBounds } from "./harness/geometry.ts";
import { decodePng, type RenderedPage, renderPdf } from "./harness/render.ts";

const hasRsvg = spawnSync("rsvg-convert", ["--version"]).status === 0;
const svg = (body: string, attributes = 'viewBox="0 0 200 120"'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attributes}>${body}</svg>`;

/** Renders an SVG with librsvg at a given size, on white. */
function reference(markup: string, width: number, height: number): RenderedPage {
  const dir = mkdtempSync(join(tmpdir(), "mbingpdf-"));
  try {
    const input = join(dir, "in.svg");
    const output = join(dir, "out.png");
    writeFileSync(input, markup);
    spawnSync("rsvg-convert", [
      "-w",
      String(width),
      "-h",
      String(height),
      "-b",
      "white",
      "-o",
      output,
      input,
    ]);
    return decodePng(new Uint8Array(readFileSync(output)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Renders the same SVG through the document API and a PDF engine. */
async function ours(markup: string, width: number, height: number): Promise<RenderedPage> {
  const pdf = await render(
    Document(Page({ size: [width, height], margin: 0 }, Svg({ src: markup, width, height }))),
    { deterministic: true },
  );
  const [page] = await renderPdf("pdfium", pdf, 2);
  return page as RenderedPage;
}

function meanDifference(a: RenderedPage, b: RenderedPage): number {
  let total = 0;
  for (let i = 0; i < a.pixels.length; i++) {
    if (i % 4 !== 3) total += Math.abs((a.pixels[i] as number) - (b.pixels[i] as number));
  }
  return total / ((a.pixels.length / 4) * 3);
}

const DRAWINGS: [string, string][] = [
  [
    "basic shapes",
    svg(
      '<rect x="10" y="10" width="60" height="40" fill="#e63946"/>' +
        '<rect x="80" y="10" width="60" height="40" rx="12" fill="steelblue" stroke="navy" stroke-width="3"/>' +
        '<circle cx="40" cy="85" r="25" fill="gold"/>' +
        '<ellipse cx="110" cy="85" rx="30" ry="18" fill="none" stroke="#2a9d8f" stroke-width="4"/>' +
        '<line x1="150" y1="10" x2="190" y2="110" stroke="black" stroke-width="2"/>' +
        '<polygon points="150,60 190,60 170,25" fill="purple"/>' +
        '<polyline points="150,75 165,110 180,75 195,110" fill="none" stroke="tomato" stroke-width="3"/>',
    ),
  ],
  [
    "every path command",
    svg(
      '<path d="M10 20 L50 20 l0 30 H10 v-30 z" fill="#457b9d"/>' +
        '<path d="M70 50 C70 10 110 10 110 50 S150 90 150 50" fill="none" stroke="#e76f51" stroke-width="4"/>' +
        '<path d="M10 100 Q30 60 50 100 T90 100 t40 0" fill="none" stroke="#2a9d8f" stroke-width="4"/>' +
        '<path d="M150 80 a20 20 0 1 0 40 0 a20 12 30 0 1 -40 0" fill="#f4a261" stroke="black"/>' +
        '<path d="M160,20A15,25,0,0,1,190,20Z" fill="crimson"/>',
    ),
  ],
  [
    "arcs with large-arc and sweep flags, and compact flag syntax",
    svg(
      '<path d="M40 60 A30 30 0 0 0 100 60" fill="none" stroke="red" stroke-width="4"/>' +
        '<path d="M40 60 A30 30 0 0 1 100 60" fill="none" stroke="blue" stroke-width="4"/>' +
        '<path d="M120 40 A20 30 45 1 1 160 80" fill="none" stroke="green" stroke-width="4"/>' +
        '<path d="M120 40 A20 30 45 1 0 160 80" fill="none" stroke="orange" stroke-width="4"/>' +
        '<path d="M10 100a8 8 0 01 16 0a8 8 0 01-16 0z" fill="teal"/>',
    ),
  ],
  [
    "groups and transforms",
    svg(
      '<g transform="translate(40 40)"><rect x="-20" y="-20" width="40" height="40" fill="#264653"/>' +
        '<g transform="rotate(45)"><rect x="-10" y="-10" width="20" height="20" fill="#e9c46a"/></g></g>' +
        '<g transform="translate(120,30) scale(2 1)"><circle cx="10" cy="10" r="10" fill="#e76f51"/></g>' +
        '<rect x="0" y="0" width="30" height="15" fill="#2a9d8f" transform="matrix(1 0.3 -0.3 1 90 80)"/>' +
        '<rect width="30" height="15" fill="indigo" transform="translate(150 90) skewX(30)"/>' +
        '<rect width="20" height="20" fill="brown" transform="rotate(30 20 100) translate(10 90)"/>',
    ),
  ],
  [
    "strokes: caps, joins and dashes",
    svg(
      '<path d="M20 20 L60 20" stroke="black" stroke-width="10" stroke-linecap="butt"/>' +
        '<path d="M20 45 L60 45" stroke="black" stroke-width="10" stroke-linecap="round"/>' +
        '<path d="M20 70 L60 70" stroke="black" stroke-width="10" stroke-linecap="square"/>' +
        '<path d="M90 60 L110 20 L130 60" fill="none" stroke="#1d3557" stroke-width="8" stroke-linejoin="round"/>' +
        '<path d="M140 60 L160 20 L180 60" fill="none" stroke="#1d3557" stroke-width="8" stroke-linejoin="bevel"/>' +
        '<path d="M20 100 H180" stroke="#e63946" stroke-width="4" stroke-dasharray="12 6 2 6"/>',
    ),
  ],
  [
    "inherited style, the style attribute, and opacity",
    svg(
      '<g fill="#2a9d8f" stroke="#264653" stroke-width="2">' +
        '<rect x="10" y="10" width="40" height="40"/>' +
        '<rect x="60" y="10" width="40" height="40" style="fill: #e9c46a; stroke: none"/>' +
        '<rect x="110" y="10" width="40" height="40" fill="none"/></g>' +
        '<rect x="20" y="60" width="80" height="40" fill="blue"/>' +
        '<rect x="60" y="70" width="80" height="40" fill="red" opacity="0.5"/>' +
        '<circle cx="165" cy="85" r="22" fill="green" fill-opacity="0.3" stroke="green" stroke-width="5"/>',
    ),
  ],
  [
    "even-odd fill, reused shapes and hidden elements",
    svg(
      '<defs><circle id="dot" cx="0" cy="0" r="8" fill="#e63946"/></defs>' +
        '<path d="M20 20 H100 V100 H20 Z M40 40 H80 V80 H40 Z" fill="#1d3557" fill-rule="evenodd"/>' +
        '<path d="M110 20 H190 V100 H110 Z M130 40 H170 V80 H130 Z" fill="#457b9d"/>' +
        '<use xlink:href="#dot" x="60" y="60"/><use href="#dot" x="150" y="60" transform="scale(1)"/>' +
        '<rect x="0" y="0" width="200" height="120" fill="black" display="none"/>',
    ),
  ],
  [
    "a viewBox that does not start at the origin",
    svg(
      '<rect x="100" y="50" width="100" height="60" fill="#f4a261"/><circle cx="150" cy="80" r="20" fill="white"/>',
      'viewBox="100 50 100 60"',
    ),
  ],
  [
    "linear gradients: box and user units, transforms, stop opacity, inherited stops",
    svg(
      '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#1d4e89"/><stop offset="0.6" stop-color="#7fb7e6"/><stop offset="1" stop-color="#fef3c7"/></linearGradient>' +
        '<linearGradient id="user" gradientUnits="userSpaceOnUse" x1="110" y1="0" x2="190" y2="0">' +
        '<stop offset="0%" stop-color="red"/><stop offset="50%" stop-color="red"/><stop offset="50%" stop-color="blue"/><stop offset="100%" stop-color="blue"/></linearGradient>' +
        '<linearGradient id="turned" href="#sky" gradientTransform="rotate(45 0.5 0.5)"/>' +
        '<linearGradient id="fade"><stop offset="0" stop-color="#e63946"/><stop offset="1" stop-color="#e63946" stop-opacity="0"/></linearGradient></defs>' +
        '<rect x="10" y="10" width="90" height="50" fill="url(#sky)"/>' +
        '<rect x="110" y="10" width="80" height="50" fill="url(#user)"/>' +
        '<circle cx="45" cy="90" r="25" fill="url(#turned)"/>' +
        '<rect x="20" y="70" width="40" height="40" fill="#264653"/>' +
        '<rect x="90" y="70" width="100" height="40" fill="url(#fade)" transform="rotate(-8 140 90)"/>',
    ),
  ],
  [
    "radial gradients: focal point and the three spread methods",
    svg(
      '<defs><radialGradient id="sun" cx="0.5" cy="0.5" r="0.5" fx="0.3" fy="0.3">' +
        '<stop offset="0" stop-color="#fff7ae"/><stop offset="1" stop-color="#e76f51"/></radialGradient>' +
        '<radialGradient id="pad" r="0.2"><stop offset="0" stop-color="#2a9d8f"/><stop offset="1" stop-color="#e9c46a"/></radialGradient>' +
        '<radialGradient id="reflect" href="#pad" spreadMethod="reflect"/>' +
        '<radialGradient id="repeat" href="#pad" spreadMethod="repeat"/>' +
        '<linearGradient id="bands" x2="0.25" spreadMethod="reflect"><stop offset="0" stop-color="#1d3557"/><stop offset="1" stop-color="#a8dadc"/></linearGradient></defs>' +
        '<circle cx="35" cy="35" r="28" fill="url(#sun)"/>' +
        '<rect x="70" y="8" width="55" height="55" fill="url(#pad)"/>' +
        '<rect x="135" y="8" width="55" height="55" fill="url(#reflect)"/>' +
        '<rect x="10" y="70" width="55" height="45" fill="url(#repeat)"/>' +
        '<rect x="75" y="70" width="115" height="45" fill="url(#bands)"/>',
    ),
  ],
  [
    "gradients on strokes, with a fallback colour",
    svg(
      '<defs><linearGradient id="rope" gradientUnits="userSpaceOnUse" x1="10" y1="0" x2="190" y2="0">' +
        '<stop offset="0" stop-color="#e63946"/><stop offset="1" stop-color="#1d3557"/></linearGradient>' +
        '<radialGradient id="ring"><stop offset="0.7" stop-color="gold"/><stop offset="1" stop-color="#7f5539"/></radialGradient></defs>' +
        '<path d="M15 30 C 60 0, 120 60, 185 25" fill="none" stroke="url(#rope)" stroke-width="10" stroke-linecap="round"/>' +
        '<circle cx="60" cy="85" r="25" fill="none" stroke="url(#ring)" stroke-width="12"/>' +
        '<rect x="110" y="65" width="70" height="40" fill="url(#missing) #2a9d8f" stroke="url(#rope)" stroke-width="4"/>',
    ),
  ],
  [
    "clip paths: a shape, box units, even-odd, a clipped group inside another, several shapes",
    svg(
      '<defs><clipPath id="window"><rect x="20" y="15" width="70" height="50" rx="10"/></clipPath>' +
        '<clipPath id="disc" clipPathUnits="objectBoundingBox"><circle cx="0.5" cy="0.5" r="0.5"/></clipPath>' +
        '<clipPath id="ring"><path d="M150 40 m-30 0 a30 30 0 1 0 60 0 a30 30 0 1 0 -60 0 Z M150 40 m-15 0 a15 15 0 1 0 30 0 a15 15 0 1 0 -30 0 Z" clip-rule="evenodd"/></clipPath>' +
        '<clipPath id="half"><rect x="0" y="0" width="55" height="120"/></clipPath>' +
        '<clipPath id="dots"><circle cx="120" cy="95" r="12"/><circle cx="140" cy="95" r="12"/><circle cx="160" cy="95" r="12"/><use href="#dot"/></clipPath>' +
        '<circle id="dot" cx="180" cy="95" r="12"/></defs>' +
        '<g clip-path="url(#window)"><rect x="0" y="0" width="200" height="120" fill="#a8dadc"/>' +
        '<circle cx="70" cy="60" r="30" fill="#e63946"/></g>' +
        '<rect x="10" y="75" width="80" height="40" fill="#457b9d" clip-path="url(#disc)"/>' +
        '<rect x="110" y="5" width="80" height="70" fill="#f4a261" clip-path="url(#ring)"/>' +
        '<g clip-path="url(#half)"><g clip-path="url(#disc)"><rect x="20" y="70" width="70" height="45" fill="#2a9d8f" opacity="0.6"/></g></g>' +
        '<rect x="100" y="80" width="100" height="30" fill="#264653" clip-path="url(#dots)"/>',
    ),
  ],
  [
    "masks: luminance, alpha, a fade drawn with a gradient, box units",
    svg(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient>' +
        '<mask id="fade" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#g)"/></mask>' +
        '<mask id="hole" maskUnits="userSpaceOnUse" x="100" y="0" width="100" height="120"><rect x="100" y="0" width="100" height="120" fill="white"/><circle cx="150" cy="40" r="20" fill="black"/><circle cx="150" cy="95" r="15" fill="#808080"/></mask>' +
        '<mask id="solid" style="mask-type: alpha"><circle cx="50" cy="95" r="18" fill="#00f" fill-opacity="0.5"/><circle cx="70" cy="95" r="18" fill="red"/></mask></defs>' +
        '<rect x="10" y="10" width="80" height="50" fill="#e63946" mask="url(#fade)"/>' +
        '<rect x="110" y="10" width="80" height="105" fill="#1d3557" mask="url(#hole)"/>' +
        '<rect x="20" y="70" width="80" height="45" fill="#2a9d8f" mask="url(#solid)"/>',
    ),
  ],
  [
    "group opacity fades the group as one picture",
    svg(
      '<rect x="0" y="0" width="200" height="120" fill="#fef3c7"/>' +
        '<g opacity="0.5"><circle cx="60" cy="60" r="40" fill="#e63946"/><circle cx="100" cy="60" r="40" fill="#1d3557"/></g>' +
        '<rect x="130" y="20" width="50" height="80" fill="#2a9d8f" stroke="#264653" stroke-width="12" opacity="0.5"/>',
    ),
  ],
  [
    "the miter limit cuts sharp corners as SVG does",
    svg(
      '<path d="M20 100 L35 20 L50 100" fill="none" stroke="black" stroke-width="8"/>' +
        '<path d="M90 100 L105 20 L120 100" fill="none" stroke="black" stroke-width="8" stroke-miterlimit="10"/>' +
        '<path d="M150 100 L170 50 L190 100" fill="none" stroke="black" stroke-width="10" stroke-miterlimit="1"/>',
    ),
  ],
];

describe("SVG input", () => {
  test.skipIf(!hasRsvg).each(DRAWINGS)("draws as librsvg does: %s", async (_name, markup) => {
    const drawing = parseSvg(markup);
    const width = 200;
    const height = Math.round((200 * drawing.height) / drawing.width);
    const expected = reference(markup, width * 2, height * 2);
    const actual = await ours(markup, width, height);
    expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
    // Different rasterisers disagree along edges; a misplaced or missing shape moves the
    // average far more than this.
    expect(meanDifference(actual, expected)).toBeLessThan(2);
  });

  test("path data: relative and shorthand commands become absolute lines and curves", () => {
    expect(parsePathData("M10 20 l5 5 h10 v-5 z")).toEqual([
      ["M", 10, 20],
      ["L", 15, 25],
      ["L", 25, 25],
      ["L", 25, 20],
      ["Z"],
    ]);
    // Numbers may run together, and a command letter repeats implicitly.
    expect(parsePathData("M0,0L10-5.5.5.5 20 20")).toEqual([
      ["M", 0, 0],
      ["L", 10, -5.5],
      ["L", 0.5, 0.5],
      ["L", 20, 20],
    ]);
    expect(parsePathData("M 0 0 10 0 10 10")).toEqual([
      ["M", 0, 0],
      ["L", 10, 0],
      ["L", 10, 10],
    ]);
    expect(parsePathData("")).toEqual([]);
    expect(parsePathData("M 1 2 X 3")).toEqual([["M", 1, 2]]);
  });

  test("sizes like an image and sits in the layout", () => {
    const markup = svg('<rect width="200" height="120" fill="red"/>');
    const box = (props: object) => {
      const page = layoutDocument(
        Document(
          Page({ size: [300, 300], margin: 10 }, Svg({ src: markup, ...props }), Text("di bawah")),
        ),
      ).pages[0];
      // The drawing is placed as shared artwork: its own shapes, a position and a scale.
      const shared = page?.items.find((item): item is SharedItem => item.type === "shared");
      if (!shared) throw new Error("no shared artwork on the page");
      const path = shared.items.find((item): item is PathItem => item.type === "path");
      const bounds = pathBounds(path as PathItem);
      return {
        x: shared.x + bounds.x * shared.scale,
        y: shared.y + bounds.y * shared.scale,
        width: bounds.width * shared.scale,
        height: bounds.height * shared.scale,
        text: page?.items.find((item) => item.type === "text"),
      };
    };
    // 200 × 120 CSS pixels is 150 × 90 points.
    expect(box({})).toMatchObject({ x: 10, y: 10, width: 150, height: 90 });
    expect(box({ width: 100 })).toMatchObject({ width: 100, height: 60 });
    expect(box({ height: 30 })).toMatchObject({ width: 50, height: 30 });
    // Given both, the drawing keeps its shape and is centred.
    expect(box({ width: 100, height: 100 })).toMatchObject({
      x: 10,
      y: 30,
      width: 100,
      height: 60,
    });
    expect((box({ width: 100 }).text as { y: number }).y).toBeGreaterThan(70);
  });

  test("currentColor takes the text colour", () => {
    const markup = svg('<circle cx="100" cy="60" r="50" fill="currentColor"/>');
    const page = layoutDocument(
      Document({ color: "#ff0000" }, Page({ size: [300, 300], margin: 10 }, Svg({ src: markup }))),
    ).pages[0];
    expect(page?.items[0]).toMatchObject({
      type: "shared",
      items: [{ type: "path", fill: { r: 1, g: 0, b: 0 } }],
    });
  });

  test("a drawing used many times is stored once in the file", async () => {
    const markup = svg(
      '<circle cx="100" cy="60" r="50" fill="currentColor" opacity="0.5"/>' +
        '<path d="M10 10 C 40 0, 60 40, 90 30 S 150 80, 190 110" stroke="#0a7" fill="none"/>',
    );
    const make = (count: number, extra: object = {}) =>
      render(
        Document(
          ...Array.from({ length: count }, (_, index) =>
            Page(
              { size: [300, 300], margin: 10 },
              Svg({ src: markup, width: 100 + (index % 3) * 40, ...extra }),
              // The same drawing in another colour is another piece of artwork.
              index === 0 ? Stack({ color: "#ff0000" }, Svg({ src: markup, width: 50 })) : null,
            ),
          ),
        ),
        { deterministic: true, compress: false },
      );
    const text = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);
    const one = text(await make(1));
    const many = text(await make(40));
    // Two forms (one per colour), however many pages use them.
    expect(one.match(/\/Subtype\/Form/g)).toHaveLength(2);
    expect(many.match(/\/Subtype\/Form/g)).toHaveLength(2);
    expect(many.match(/\/Fm1 Do/g)).toHaveLength(40);
    // The curve is written once, not on every page.
    expect(many.match(/ c\n/g)?.length).toBe(one.match(/ c\n/g)?.length);
    // A form carries its own resources: here the graphics state for the opacity.
    expect(many).toMatch(/\/Subtype\/Form[^>]*\/Resources<<\/ExtGState<<\/GS1 \d+ 0 R>>>>/);
    // Each further page costs a few hundred bytes, not the artwork again.
    expect((many.length - one.length) / 39).toBeLessThan(500);

    // Every size shows the whole drawing at the right place.
    const [small, , large] = await renderPdf("pdfium", await make(3), 1);
    const inked = (page: RenderedPage | undefined): number => {
      if (!page) return 0;
      let count = 0;
      for (let i = 0; i < page.pixels.length; i += 4) {
        if ((page.pixels[i] as number) < 200 || (page.pixels[i + 1] as number) < 200) count++;
      }
      return count;
    };
    // The third page's drawing is 180 wide against 100: 3.24 times the area.
    expect(inked(large) / inked(small)).toBeGreaterThan(2.2);
    expect(inked(large) / inked(small)).toBeLessThan(3.6);
  });

  test("is drawn as shapes, not as an image, and accepts bytes", async () => {
    const bytes = new TextEncoder().encode(svg('<rect width="200" height="120" fill="#123456"/>'));
    const pdf = await render(
      Document(Page({ size: [300, 300], margin: 10 }, Row(Svg({ src: bytes, width: 50 })))),
      {
        deterministic: true,
        compress: false,
      },
    );
    const out = new TextDecoder("latin1").decode(pdf);
    expect(out).not.toContain("/Subtype/Image");
    expect(out).toContain("0.071 0.204 0.337 rg");
  });

  test("rejects what is not a usable SVG", () => {
    expect(() => parseSvg("<html></html>")).toThrow(/no <svg> element/);
    expect(() => parseSvg("<svg></svg>")).toThrow(/has no size/);
    // A paint that points nowhere paints nothing, as in a browser, and is named.
    const drawing = parseSvg(svg('<rect width="10" height="10" fill="url(#gradient)"/>'));
    expect(drawing.items({ space: "gray", gray: 0 })).toHaveLength(0);
    expect(drawing.dropped).toEqual(["paint url(#gradient), which is not in the drawing"]);
  });
});
