/** From a document tree to pages, and from pages to a PDF file. */
import {
  type Conformance,
  type OutputIntent,
  orientedSize,
  PdfDocument,
  type PdfEncryptionOptions,
  type PdfImage,
  type PdfSignatureOptions,
} from "../core/index.ts";
import { shrinkImage } from "../image/index.ts";
import type { DisplayItem, DisplayPage, FieldInfo } from "./display.ts";
import {
  type Box,
  LayoutError,
  type LayoutSink,
  layout,
  normalize,
  type TocEntry,
} from "./engine.ts";
import { paintBox, shiftItems } from "./paint.ts";
import { writeDisplayPage } from "./pdf.ts";
import {
  DEFAULT_TEXT,
  inherit,
  type TextContext,
  toColor,
  toPageSize,
  toSides,
  useTheme,
} from "./style.ts";
import type { Child, DocumentProps, LayoutNode, PageInfo, PageProps } from "./types.ts";

export interface LayoutWarning {
  /** What kind of problem this is. */
  readonly code: "missing-glyph" | "low-resolution-image" | "missing-alt-text" | "unsupported-svg";
  readonly message: string;
  /** Where in the document the problem was first met: `Document > Page[0] > Text[2]`. */
  readonly path?: string;
}

export interface RenderOptions {
  /**
   * Leave the creation date out, so the same document always gives the same bytes. Useful for
   * tests and for caching.
   */
  deterministic?: boolean;
  /** Compress the file's contents. Default true. */
  compress?: boolean;
  /** Called for problems that do not stop the document from being made. */
  onWarning?: (warning: LayoutWarning) => void;
  /**
   * A standard the file must meet, or a list of them. `"PDF/X-4"` is for commercial printing
   * and needs an `outputIntent`; `"PDF/A-2b"` and its relatives are for archiving. All of them
   * need embedded fonts throughout, and are checked when the file is written.
   */
  conformance?: Conformance | readonly Conformance[];
  /**
   * The printing condition the document is prepared for: an ICC profile and its name.
   * Optional for PDF/A, which is taken to be sRGB without one.
   */
  outputIntent?: OutputIntent;
  /** Warn about images that would print below this resolution, such as 300. */
  minImageDpi?: number;
  /**
   * Store an image with far more pixels than it needs at this resolution (more than twice as
   * many) at this resolution instead, such as 300 for print or 150 for the screen: a large
   * upload drawn as a small logo then adds a few kilobytes, not hundreds. The picture is
   * averaged down; one drawn at several sizes keeps enough for the largest. JPEG files are
   * embedded as they are, whatever their size.
   */
  maxImageDpi?: number;
  /**
   * Make a tagged PDF: the file carries the document's structure (headings, paragraphs,
   * lists, tables, figures) and reading order, for screen readers and for text that reflows.
   * Give pictures an `alt`. Implied by `"PDF/UA-1"` and the `a` levels of PDF/A.
   */
  tagged?: boolean;
  /**
   * Protect the file with a password (AES-256), and say what may be done with it once open:
   * `{ userPassword: "…", permissions: { print: false, copy: false } }`.
   */
  encryption?: PdfEncryptionOptions;
  /**
   * Leave room for a digital signature, then sign the file with `signPdf` from
   * `mbingpdf/sign`: `{ field: "approval", reason: "Disetujui" }` signs the `SignatureField`
   * named `approval`; without a field the signature is invisible. Not with `encryption`.
   */
  signature?: PdfSignatureOptions;
  /** Treat warnings as errors: the first one stops the render. */
  strict?: boolean;
  /** Outline every element's box, to see how a layout is put together. */
  debug?: boolean;
}

/** The result of laying out a document: its pages, ready for any backend. */
export interface DocumentLayout {
  readonly pages: readonly DisplayPage[];
  readonly warnings: readonly LayoutWarning[];
}

const MM = 72 / 25.4;

interface PlannedPage {
  page: LayoutNode<"Page">;
  context: TextContext;
  width: number;
  height: number;
  body: Box | undefined;
}

/** Wraps page furniture, given as content or as a function of the page number, in a stack. */
function furniture(
  source: Child | ((info: PageInfo) => Child) | undefined,
  info: PageInfo,
): LayoutNode | undefined {
  if (source === undefined || source === null || typeof source === "boolean") return undefined;
  const content = typeof source === "function" ? source(info) : source;
  if (content === undefined || content === null || typeof content === "boolean") return undefined;
  return { type: "Stack", props: {}, children: [content] };
}

/** Lays out a document into pages of drawing instructions, without writing a file. */
export function layoutDocument(
  document: LayoutNode,
  options: {
    minImageDpi?: number;
    debug?: boolean;
    /** Mark what each part of a page is (paragraph, figure with its description, furniture). */
    tagged?: boolean;
  } = {},
): DocumentLayout {
  if (document?.type !== "Document") throw new LayoutError("render() needs a Document element");
  // A table of contents shows page numbers that are only known once the document is laid out,
  // and its own length can move those pages. So: lay out, read off the headings, and repeat
  // until the page numbers stop changing (twice is the usual case).
  let toc: TocEntry[] = [];
  let result = layoutPass(document, options, toc);
  for (let pass = 0; pass < 5 && result.usesToc; pass++) {
    const same =
      toc.length === result.headings.length &&
      toc.every(
        (entry, i) =>
          entry.id === result.headings[i]?.id && entry.page === result.headings[i]?.page,
      );
    if (same) break;
    toc = result.headings;
    result = layoutPass(document, options, toc);
  }
  return { pages: result.pages, warnings: result.warnings };
}

/** One run of layout, given the headings found by the run before. */
function layoutPass(
  document: LayoutNode,
  options: {
    minImageDpi?: number;
    maxImageDpi?: number;
    /** The smaller copies made so far of each image, kept from one pass to the next. */
    shrunk?: Map<PdfImage, PdfImage[]>;
    debug?: boolean;
    tagged?: boolean;
    onBoxes?: (page: number, boxes: InspectedBox[]) => void;
  },
  toc: readonly TocEntry[],
  consume?: (page: DisplayPage) => void,
): DocumentLayout & { usesToc: boolean; headings: TocEntry[] } {
  const lowResolution: string[] = [];
  const sink: LayoutSink = {
    missingCharacters: new Map(),
    path: ["Document"],
    page: { width: 0, height: 0 },
    toc,
    headingCount: 0,
    usesToc: false,
    ...(options.tagged ? { tagged: true } : {}),
  };
  // The theme's "body" style, if it has one, is the document's default text.
  const theme = (document.props as DocumentProps).theme;
  useTheme(theme);
  const themed: TextContext = { ...DEFAULT_TEXT, theme };
  const {
    theme: _theme,
    attachments: _attachments,
    metadata: _metadata,
    ...documentText
  } = document.props as DocumentProps;
  const base = inherit(
    theme?.text?.body ? inherit(themed, { style: "body" }) : themed,
    documentText,
  );

  // Anything that is not a Page is put on a default page, so small documents need no ceremony.
  const sections: LayoutNode<"Page">[] = [];
  let loose: LayoutNode[] = [];
  const flush = (): void => {
    if (loose.length > 0) sections.push({ type: "Page", props: {}, children: loose });
    loose = [];
  };
  for (const child of normalize(document.children)) {
    if (child.type === "Page") {
      flush();
      sections.push(child as LayoutNode<"Page">);
    } else loose.push(child);
  }
  flush();
  if (sections.length === 0) sections.push({ type: "Page", props: {}, children: [] });

  const measureIn = (
    node: LayoutNode | undefined,
    context: TextContext,
    width: number,
    height: number,
  ): Box | undefined =>
    node ? layout(node, context, { width, height, fresh: true }, undefined, sink).box : undefined;

  // First pass: flow each section's content onto as many pages as it needs.
  const planned: PlannedPage[] = [];
  for (const [sectionIndex, page] of sections.entries()) {
    sink.path = ["Document", `Page[${sectionIndex}]`];
    const props = page.props as PageProps;
    const [width, height] = toPageSize(props.size, props.orientation);
    const margin = toSides(props.margin ?? 20 * MM);
    // On a page, `size` is the paper; the text size is `fontSize`.
    const { size: _paper, fontSize, ...textProps } = props;
    const context = inherit(base, {
      ...textProps,
      ...(fontSize !== undefined ? { size: fontSize } : {}),
    });
    sink.page = { width, height };
    const contentWidth = width - margin.left - margin.right;
    const contentHeight = height - margin.top - margin.bottom;
    if (!(contentWidth > 0 && contentHeight > 0)) {
      throw new LayoutError("The page margins leave no room for content");
    }
    // A header or footer may differ from page to page (none on the first, a running head on
    // the rest), so each page's is measured for that page. The page count is not known yet:
    // their height may depend on the page number, not on the total.
    const room = (number: number): { header: number; body: number } => {
      const sample = { page: number, pages: number };
      const header =
        measureIn(furniture(props.header, sample), context, contentWidth, contentHeight)?.height ??
        0;
      const footer =
        measureIn(furniture(props.footer, sample), context, contentWidth, contentHeight)?.height ??
        0;
      const body = contentHeight - header - footer;
      if (!(body > 0)) throw new LayoutError("The header and footer leave no room for content");
      return { header, body };
    };
    const constant = typeof props.header !== "function" && typeof props.footer !== "function";
    let space = room(planned.length + 1);
    const bodyHeight = space.body;

    // Content that is to be centred, or pushed apart by a spacer, needs a body as tall as
    // the page; otherwise the body is as tall as its content.
    const stretches =
      props.justify !== undefined ||
      normalize(page.children).some(
        (child) => child.type === "Spacer" && (child.props as { size?: number }).size === undefined,
      );
    const body: LayoutNode = {
      type: "Stack",
      props: {
        ...(props.gap !== undefined ? { gap: props.gap } : {}),
        ...(props.justify !== undefined ? { justify: props.justify } : {}),
        ...(stretches ? { minHeight: bodyHeight } : {}),
      },
      children: page.children,
    };
    let state: unknown;
    let guard = 0;
    do {
      if (state !== undefined && !constant) space = room(planned.length + 1);
      const result = layout(
        body,
        context,
        { width: contentWidth, height: space.body, fresh: true },
        state,
        sink,
      );
      if (result.box) {
        result.box.x = margin.left;
        result.box.y = margin.top + space.header;
      } else if (result.state !== undefined) {
        throw new LayoutError("Content does not fit on an empty page and cannot be split");
      }
      planned.push({ page, context, width, height, body: result.box });
      state = result.state;
      if (++guard > 100_000)
        throw new LayoutError("The document did not finish after 100,000 pages");
    } while (state !== undefined);
  }

  // In a tagged document, running heads, feet and backgrounds are furniture, not text.
  const furnish = (painted: DisplayItem[], furniture?: "Header" | "Footer"): DisplayItem[] =>
    options.tagged && painted.length > 0
      ? [
          {
            type: "tagged",
            tag: { role: "Artifact", ...(furniture ? { furniture } : {}) },
            items: painted,
          },
        ]
      : painted;

  // Second pass: now that the page count is known, add headers, footers and backgrounds.
  const buildPage = (plan: PlannedPage, index: number): DisplayPage => {
    const props = plan.page.props as PageProps;
    const margin = toSides(props.margin ?? 20 * MM);
    const info: PageInfo = { page: index + 1, pages: planned.length };
    sink.page = { width: plan.width, height: plan.height };
    const contentWidth = plan.width - margin.left - margin.right;
    const contentHeight = plan.height - margin.top - margin.bottom;
    const items: DisplayItem[] = [];
    const bleed = Math.max(0, props.bleed ?? 0);
    // The top-left corner of the bleed; plain zero, not negative zero, when there is none.
    const edge = bleed === 0 ? 0 : -bleed;
    let backdrop: Box | undefined;
    if (props.fill !== undefined) {
      items.push({
        type: "path",
        commands: [["R", edge, edge, plan.width + bleed * 2, plan.height + bleed * 2]],
        fill: toColor(props.fill),
      });
    }
    const background = furniture(props.background, info);
    if (background) {
      // The background covers the bleed too, so full-bleed artwork needs no special care.
      const width = plan.width + bleed * 2;
      const height = plan.height + bleed * 2;
      sink.page = { width, height };
      const box = measureIn(
        { ...background, props: { width, height } },
        plan.context,
        width,
        height,
      );
      if (box) {
        const painted: DisplayItem[] = [];
        paintBox(box, 0, 0, painted);
        items.push(...furnish(shiftItems(painted, -bleed, -bleed)));
        backdrop = box;
      }
      sink.page = { width: plan.width, height: plan.height };
    }
    const header = measureIn(
      furniture(props.header, info),
      plan.context,
      contentWidth,
      contentHeight,
    );
    if (header) {
      const painted: DisplayItem[] = [];
      paintBox(header, margin.left, margin.top, painted);
      items.push(...furnish(painted, "Header"));
    }
    if (plan.body) paintBox(plan.body, 0, 0, items);
    const placed: [Box, number, number][] = [];
    if (backdrop) placed.push([backdrop, edge, edge]);
    if (header) placed.push([header, margin.left, margin.top]);
    if (plan.body) placed.push([plan.body, 0, 0]);
    const footer = measureIn(
      furniture(props.footer, info),
      plan.context,
      contentWidth,
      contentHeight,
    );
    if (footer) {
      const painted: DisplayItem[] = [];
      paintBox(footer, margin.left, plan.height - margin.bottom - footer.height, painted);
      items.push(...furnish(painted, "Footer"));
    }
    if (footer) placed.push([footer, margin.left, plan.height - margin.bottom - footer.height]);
    if (options.debug) {
      // Outline every box, nested boxes in fainter lines.
      const outline = (box: Box, originX: number, originY: number, depth: number): void => {
        const x = box.page ? box.x : originX + box.x;
        const y = box.page ? box.y : originY + box.y;
        if (box.width > 0 && box.height > 0) {
          items.push({
            type: "path",
            commands: [["R", x, y, box.width, box.height]],
            stroke: {
              color: { space: "rgb", r: 1, g: 0, b: Math.min(1, depth * 0.25) },
              width: 0.25,
            },
          });
        }
        for (const child of box.children) outline(child, x, y, depth + 1);
      };
      for (const [box, x, y] of placed) outline(box, x, y, 0);
    }
    if (options.onBoxes) {
      options.onBoxes(
        index,
        placed.map(([box, x, y]) => describeBox(box, x, y)),
      );
    }
    const marks =
      props.marks === true
        ? { crop: true, registration: true }
        : props.marks
          ? { crop: props.marks.crop ?? false, registration: props.marks.registration ?? false }
          : undefined;
    return {
      width: plan.width,
      height: plan.height,
      items,
      ...(bleed > 0 ? { bleed } : {}),
      ...(marks && (marks.crop || marks.registration) ? { marks } : {}),
    };
  };

  // Images stretched too far print blurred; say so before the job goes to press.
  const minDpi = options.minImageDpi;
  const reported = new Set<object>();
  const checkResolution = (list: readonly DisplayItem[], pageNumber: number): void => {
    if (minDpi === undefined) return;
    const visit = (list: readonly DisplayItem[], pageNumber: number): void => {
      for (const item of list) {
        if (
          item.type === "group" ||
          item.type === "tagged" ||
          item.type === "clip" ||
          item.type === "mask"
        )
          visit(item.items, pageNumber);
        else if (item.type === "image" && !reported.has(item.image)) {
          const size = orientedSize(item.image);
          const dpi = Math.min((size.width * 72) / item.width, (size.height * 72) / item.height);
          if (dpi < minDpi - 0.5) {
            reported.add(item.image);
            lowResolution.push(
              `An image on page ${pageNumber} prints at ${Math.round(dpi)} dpi, below the ${minDpi} dpi asked for ` +
                `(${size.width} × ${size.height} pixels shown ${Math.round(item.width)} × ${Math.round(item.height)} points).`,
            );
          }
        }
      }
    };
    visit(list, pageNumber);
  };

  // An image with far more pixels than its place on the page can show is stored smaller.
  const maxDpi = options.maxImageDpi;
  const shrunk = options.shrunk ?? new Map<PdfImage, PdfImage[]>();
  const fitResolution = (list: readonly DisplayItem[]): readonly DisplayItem[] => {
    if (maxDpi === undefined || !(maxDpi > 0)) return list;
    let changed = false;
    const out = list.map((item): DisplayItem => {
      if (
        item.type === "group" ||
        item.type === "tagged" ||
        item.type === "clip" ||
        item.type === "mask"
      ) {
        const items = fitResolution(item.items);
        if (items === item.items) return item;
        changed = true;
        return { ...item, items };
      }
      if (item.type !== "image") return item;
      const size = orientedSize(item.image);
      const scale = Math.max(
        (item.width * maxDpi) / 72 / size.width,
        (item.height * maxDpi) / 72 / size.height,
      );
      const width = Math.ceil(item.image.width * scale);
      const height = Math.ceil(item.image.height * scale);
      if (!(width * height * 2 <= item.image.width * item.image.height)) return item;
      let copies = shrunk.get(item.image);
      if (!copies) {
        copies = [];
        shrunk.set(item.image, copies);
      }
      // The smallest copy that is large enough, so the same document always gives the same file.
      let image = copies
        .filter((copy) => copy.width >= width && copy.height >= height)
        .sort((a, b) => a.width - b.width)[0];
      if (!image) {
        image = shrinkImage(item.image, width, height);
        if (image === item.image) return item;
        copies.push(image);
      }
      changed = true;
      return { ...item, image };
    });
    return changed ? out : list;
  };

  const headings: TocEntry[] = [];
  const collectHeadings = (list: readonly DisplayItem[], pageNumber: number): void => {
    for (const item of list) {
      if (
        item.type === "group" ||
        item.type === "tagged" ||
        item.type === "clip" ||
        item.type === "mask"
      )
        collectHeadings(item.items, pageNumber);
      else if (item.type === "heading") {
        headings.push({ title: item.title, level: item.level, id: item.id, page: pageNumber });
      }
    }
  };

  // Pages are painted one at a time and handed on at once when someone is waiting for them,
  // so a long document never holds more than one page of drawing instructions.
  const pages: DisplayPage[] = [];
  planned.forEach((plan, index) => {
    let page = buildPage(plan, index);
    plan.body = undefined;
    checkResolution(page.items, index + 1);
    const items = fitResolution(page.items);
    if (items !== page.items) page = { ...page, items };
    collectHeadings(page.items, index + 1);
    if (consume) consume(page);
    else pages.push(page);
  });

  const warnings: LayoutWarning[] = [];
  if (sink.missingCharacters.size > 0) {
    const list = [...sink.missingCharacters.keys()].map((character) => `"${character}"`).join(", ");
    const [where] = sink.missingCharacters.values();
    warnings.push({
      code: "missing-glyph",
      message: `No font in use has a glyph for ${list}. Add a font that covers them to the font list.`,
      ...(where ? { path: where } : {}),
    });
  }
  for (const message of lowResolution) warnings.push({ code: "low-resolution-image", message });
  if (sink.missingAlt !== undefined) {
    warnings.push({
      code: "missing-alt-text",
      message:
        "A picture has no description, so it is left out of the document's structure. " +
        "Give it an `alt`, or mark it `decorative`.",
      path: sink.missingAlt,
    });
  }

  if (sink.svgDropped) {
    // One warning for each piece of artwork, naming everything it lost.
    const byPlace = new Map<string, string[]>();
    for (const [what, where] of sink.svgDropped) {
      const list = byPlace.get(where) ?? [];
      list.push(what);
      byPlace.set(where, list);
    }
    for (const [where, list] of byPlace) {
      warnings.push({
        code: "unsupported-svg",
        message: `SVG artwork uses what mbingpdf does not draw, so it will look different from a browser: ${list.join(", ")}.`,
        path: where,
      });
    }
  }

  return { pages, warnings, usesToc: sink.usesToc, headings };
}

/** One box of a laid-out document, as `inspect()` reports it. */
export interface InspectedBox {
  /** The kind of element: `"Stack"`, `"Text"`, `"Table"`, … */
  readonly type: string;
  /** Position and size on the page in points, from its top-left corner. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** For text: its lines. */
  readonly text?: readonly string[];
  readonly id?: string;
  /**
   * For a form field: its name and the value it starts with. A check box or radio button's
   * value is whether it is ticked.
   */
  readonly field?: { readonly name: string; readonly value?: string | boolean };
  readonly children?: readonly InspectedBox[];
}

function fieldSummary(info: FieldInfo): { name: string; value?: string | boolean } {
  switch (info.kind) {
    case "text":
      return { name: info.name, value: info.value };
    case "select":
      return { name: info.name, ...(info.value !== undefined ? { value: info.value } : {}) };
    case "checkbox":
    case "radio":
      return { name: info.name, value: info.checked };
    case "signature":
      return { name: info.name };
  }
}

function describeBox(box: Box, originX: number, originY: number): InspectedBox {
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const x = box.page ? box.x : originX + box.x;
  const y = box.page ? box.y : originY + box.y;
  return {
    type: box.kind ?? "Box",
    x: round(x),
    y: round(y),
    width: round(box.width),
    height: round(box.height),
    ...(box.text ? { text: box.text.lines.map((line) => line.text) } : {}),
    ...(box.id !== undefined ? { id: box.id } : {}),
    ...(box.field ? { field: fieldSummary(box.field.info) } : {}),
    ...(box.children.length > 0
      ? { children: box.children.map((child) => describeBox(child, x, y)) }
      : {}),
  };
}

/**
 * Lays out a document and returns the box of every element on every page, as plain data.
 * For tests ("the total is on the last page, right-aligned") and for bug reports: positions
 * are rounded to a thousandth of a point, so the result can be compared or stored as JSON.
 */
export function inspect(document: LayoutNode): { page: number; boxes: InspectedBox[] }[] {
  if (document?.type !== "Document") throw new LayoutError("inspect() needs a Document element");
  let pages: { page: number; boxes: InspectedBox[] }[] = [];
  let toc: TocEntry[] = [];
  for (let pass = 0; pass < 6; pass++) {
    pages = [];
    const result = layoutPass(
      document,
      { onBoxes: (index, boxes) => pages.push({ page: index + 1, boxes }) },
      toc,
      () => {},
    );
    const settled =
      !result.usesToc ||
      (toc.length === result.headings.length &&
        toc.every(
          (entry, i) =>
            entry.id === result.headings[i]?.id && entry.page === result.headings[i]?.page,
        ));
    if (settled) break;
    toc = result.headings;
  }
  return pages;
}

/** Lays out a document and writes it as a PDF file. */
function renderSync(document: LayoutNode, options: RenderOptions = {}): Uint8Array {
  if (document?.type !== "Document") throw new LayoutError("render() needs a Document element");
  const props = document.props as DocumentProps;
  const info: Record<string, string> = {};
  for (const key of ["title", "author", "subject", "keywords", "creator"] as const) {
    const value = props[key];
    if (value !== undefined) info[key] = value;
  }
  const standards =
    options.conformance === undefined
      ? []
      : typeof options.conformance === "string"
        ? [options.conformance]
        : options.conformance;
  const tagged =
    options.tagged === true ||
    standards.some(
      (standard) =>
        standard === "PDF/UA-1" || (standard.startsWith("PDF/A") && standard.endsWith("a")),
    );
  const layoutOptions = {
    ...(options.minImageDpi !== undefined ? { minImageDpi: options.minImageDpi } : {}),
    ...(options.maxImageDpi !== undefined
      ? { maxImageDpi: options.maxImageDpi, shrunk: new Map<PdfImage, PdfImage[]>() }
      : {}),
    ...(options.debug ? { debug: true } : {}),
    ...(tagged ? { tagged: true } : {}),
  };
  // Each page is written as soon as it is painted. A table of contents needs its page numbers
  // from a finished layout, so such a document is written again until they agree.
  let toc: TocEntry[] = [];
  for (let pass = 0; ; pass++) {
    const pdf = new PdfDocument({
      info,
      deterministic: options.deterministic ?? false,
      compress: options.compress ?? true,
      ...(props.lang !== undefined ? { lang: props.lang } : {}),
      ...(options.conformance ? { conformance: options.conformance } : {}),
      ...(options.outputIntent ? { outputIntent: options.outputIntent } : {}),
      ...(tagged ? { tagged: true } : {}),
      ...(props.metadata ? { metadata: props.metadata } : {}),
      ...(options.encryption ? { encryption: options.encryption } : {}),
      ...(options.signature ? { signature: options.signature } : {}),
    });
    for (const file of props.attachments ?? []) pdf.attach(file);
    const result = layoutPass(document, layoutOptions, toc, (page) =>
      writeDisplayPage(pdf, page, { boxes: options.conformance !== undefined }),
    );
    const settled =
      !result.usesToc ||
      pass >= 5 ||
      (toc.length === result.headings.length &&
        toc.every(
          (entry, i) =>
            entry.id === result.headings[i]?.id && entry.page === result.headings[i]?.page,
        ));
    if (settled) {
      for (const warning of result.warnings) {
        if (options.strict) {
          throw new LayoutError(
            warning.path ? `${warning.message} (at ${warning.path})` : warning.message,
          );
        }
        options.onWarning?.(warning);
      }
      return pdf.finish();
    }
    toc = result.headings;
  }
}

export interface Render {
  /** Lays out a document and returns the bytes of the PDF file. */
  (document: LayoutNode, options?: RenderOptions): Promise<Uint8Array>;
  /** The same, as a stream of bytes for writing to a file or a network response. */
  stream(document: LayoutNode, options?: RenderOptions): ReadableStream<Uint8Array>;
  /** The same, without a promise, for code that cannot wait. */
  sync(document: LayoutNode, options?: RenderOptions): Uint8Array;
}

export const render: Render = Object.assign(
  async (document: LayoutNode, options?: RenderOptions): Promise<Uint8Array> =>
    renderSync(document, options),
  {
    sync: renderSync,
    stream: (document: LayoutNode, options?: RenderOptions): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          try {
            const bytes = renderSync(document, options);
            // Hand the file over in pieces, so a slow consumer applies back-pressure.
            const chunk = 64 * 1024;
            for (let offset = 0; offset < bytes.length; offset += chunk) {
              controller.enqueue(bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      }),
  },
);
