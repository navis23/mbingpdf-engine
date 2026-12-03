/** The PDF backend: writes a display list to a page of a PDF document. */
import {
  type AnyFont,
  type Color,
  type ContentStream,
  cmyk,
  gray,
  type LinkOptions,
  PdfDict,
  type PdfDocument,
  type PdfForm,
  type PdfPage,
  type PdfShading,
  PdfString,
  type PdfStructElement,
} from "../core/index.ts";
import { apply, type Bounds, invert, paintedBounds, pathBounds } from "./bounds.ts";
import type {
  DisplayItem,
  DisplayPage,
  FieldItem,
  Gradient,
  PathCommand,
  SharedItem,
  StrokeStyle,
  StructureTag,
} from "./display.ts";

/** What links, anchors and headings turn into; they belong to a page, not to its drawing. */
interface Hooks {
  link(item: Extract<DisplayItem, { type: "link" }>, options: LinkOptions): void;
  anchor(item: Extract<DisplayItem, { type: "anchor" }>): void;
  heading(item: Extract<DisplayItem, { type: "heading" }>): void;
  field(item: FieldItem, element: PdfStructElement | undefined): void;
}

const NO_HOOKS: Hooks = {
  link: () => {},
  anchor: () => {},
  heading: () => {},
  field: () => {
    throw new Error("A form field cannot be part of artwork that is repeated");
  },
};

/** The artwork already stored in each document, by its array of items. */
const stored: WeakMap<PdfDocument, WeakMap<readonly DisplayItem[], PdfForm>> = new WeakMap();

/** The stored form of a piece of shared artwork, drawing it the first time it is met. */
function formFor(document: PdfDocument, item: SharedItem): PdfForm {
  let forms = stored.get(document);
  if (!forms) {
    forms = new WeakMap();
    stored.set(document, forms);
  }
  let form = forms.get(item.items);
  if (!form) {
    form = document.createForm([0, 0, item.width, item.height]);
    // Display items measure down from the top; a form measures up from its bottom.
    form.content.transform(1, 0, 0, -1, 0, item.height);
    drawItems(document, form.content, item.items, NO_HOOKS, undefined);
    form.end();
    forms.set(item.items, form);
  }
  return form;
}

/**
 * The elements made so far for each document, by their parent and their key: an element that
 * continues on a later page is found here and added to.
 */
const elements: WeakMap<PdfStructElement, Map<object, PdfStructElement>> = new WeakMap();

/** The element a tagged item stands for: the one begun on an earlier page, or a new one. */
function elementFor(parent: PdfStructElement, tag: StructureTag): PdfStructElement {
  let known = elements.get(parent);
  if (tag.key !== undefined && tag.continued) {
    const begun = known?.get(tag.key);
    if (begun) return begun;
  }
  const element = parent.add(tag.role as Exclude<StructureTag["role"], "Artifact">, {
    ...(tag.alt !== undefined ? { alt: tag.alt } : {}),
    ...(tag.scope !== undefined ? { scope: tag.scope } : {}),
    ...(tag.colSpan !== undefined ? { colSpan: tag.colSpan } : {}),
  });
  if (tag.key !== undefined) {
    if (!known) {
      known = new Map();
      elements.set(parent, known);
    }
    known.set(tag.key, element);
  }
  return element;
}

/**
 * Keeps what is drawn on a tagged page inside marked content: each mark belongs either to an
 * element of the structure or to an artifact. A run is opened when the first mark needs it
 * and closed when the next one belongs elsewhere.
 */
class Marker {
  readonly #page: PdfPage;
  #open: PdfStructElement | StructureTag | undefined;

  constructor(page: PdfPage) {
    this.#page = page;
  }

  /** Makes sure the marks that follow belong to `owner`: an element, or an artifact's tag. */
  enter(owner: PdfStructElement | StructureTag): void {
    if (this.#open === owner) return;
    this.close();
    if ("add" in owner) this.#page.beginContent(owner);
    else {
      this.#page.beginArtifact(
        owner.furniture ? { type: "Pagination", subtype: owner.furniture } : {},
      );
    }
    this.#open = owner;
  }

  close(): void {
    if (this.#open) this.#page.endContent();
    this.#open = undefined;
  }
}

const PLAIN_ARTIFACT: StructureTag = { role: "Artifact" };

/** Where drawing stands in a tagged document. */
interface Tagging {
  readonly marker: Marker;
  /** The element that content belongs to. */
  readonly element: PdfStructElement;
  /** Set inside an artifact: everything is furniture, whatever tags it carries. */
  readonly artifact?: StructureTag;
}

function tracePath(content: ContentStream, commands: readonly PathCommand[]): void {
  for (const command of commands) {
    if (command[0] === "M") content.moveTo(command[1], command[2]);
    else if (command[0] === "L") content.lineTo(command[1], command[2]);
    else if (command[0] === "R") content.rect(command[1], command[2], command[3], command[4]);
    else if (command[0] === "C") {
      content.curveTo(command[1], command[2], command[3], command[4], command[5], command[6]);
    } else content.closePath();
  }
}

function strokeStyle(content: ContentStream, stroke: StrokeStyle): void {
  content.lineWidth(stroke.width);
  if (stroke.dash) content.dash(stroke.dash);
  if (stroke.cap) content.lineCap(stroke.cap);
  if (stroke.join) content.lineJoin(stroke.join);
  if (stroke.miterLimit !== undefined) content.miterLimit(Math.max(1, stroke.miterLimit));
}

/** Most periods a repeated or mirrored gradient is written out for. */
const MAX_PERIODS = 256;

/**
 * Where along a gradient (0 at the first stop, 1 at the last) the corners of `bounds` lie:
 * how much of a repeated gradient has to be written out to cover them.
 */
function reach(gradient: Gradient, bounds: Bounds): [number, number] | undefined {
  const inverse = invert(gradient.matrix);
  if (!inverse) return undefined;
  const corners = [
    apply(inverse, bounds[0], bounds[1]),
    apply(inverse, bounds[2], bounds[1]),
    apply(inverse, bounds[0], bounds[3]),
    apply(inverse, bounds[2], bounds[3]),
  ];
  const c = gradient.coords as number[];
  const ts: number[] = [];
  if (gradient.kind === "linear") {
    const [x1, y1, x2, y2] = c as [number, number, number, number];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = dx * dx + dy * dy;
    for (const [x, y] of corners) ts.push(((x - x1) * dx + (y - y1) * dy) / length);
  } else {
    // The circle through a point: |p - f - t·Δc| = fr + t·Δr, solved for the largest t.
    const [fx, fy, fr, cx, cy, r] = c as [number, number, number, number, number, number];
    const dcx = cx - fx;
    const dcy = cy - fy;
    const dr = r - fr;
    const a = dcx * dcx + dcy * dcy - dr * dr;
    ts.push(0);
    for (const [x, y] of corners) {
      const qx = x - fx;
      const qy = y - fy;
      const b = -2 * (qx * dcx + qy * dcy + fr * dr);
      const k = qx * qx + qy * qy - fr * fr;
      const roots =
        Math.abs(a) < 1e-9
          ? Math.abs(b) > 1e-12
            ? [-k / b]
            : []
          : b * b - 4 * a * k >= 0
            ? [
                (-b + Math.sqrt(b * b - 4 * a * k)) / (2 * a),
                (-b - Math.sqrt(b * b - 4 * a * k)) / (2 * a),
              ]
            : [];
      const valid = roots.filter((t) => fr + t * dr >= 0);
      if (valid.length > 0) ts.push(Math.max(...valid));
    }
  }
  if (!ts.every(Number.isFinite)) return undefined;
  return [Math.min(...ts), Math.max(...ts)];
}

/**
 * The shading of a gradient, in the gradient's own space: its colours, or with `alpha` its
 * opacities as grays. A repeated or mirrored gradient is written out over as many periods as
 * `bounds` (in the item's space) needs.
 */
function shadingFor(
  document: PdfDocument,
  gradient: Gradient,
  bounds: Bounds,
  alpha: boolean,
): PdfShading {
  const [c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0] = gradient.coords;
  const colorOf = (stop: Gradient["stops"][number]): Color =>
    alpha ? gray(stop.opacity) : stop.color;
  let from = 0;
  let to = 1;
  if (gradient.spread !== "pad") {
    const span = reach(gradient, bounds);
    if (span) {
      from = gradient.kind === "radial" ? 0 : Math.floor(span[0]);
      to = Math.max(from + 1, Math.ceil(span[1]));
      if (to - from > MAX_PERIODS) {
        const middle = Math.floor((from + to) / 2);
        from = gradient.kind === "radial" ? 0 : middle - MAX_PERIODS / 2;
        to = from + MAX_PERIODS;
      }
    }
  }
  const stops: { offset: number; color: Color }[] = [];
  for (let period = from; period < to; period++) {
    const mirrored = gradient.spread === "reflect" && Math.abs(period % 2) === 1;
    const run = mirrored ? [...gradient.stops].reverse() : gradient.stops;
    for (const stop of run) {
      stops.push({
        offset: period + (mirrored ? 1 - stop.offset : stop.offset),
        color: colorOf(stop),
      });
    }
  }
  const at = (t: number): number[] =>
    gradient.kind === "linear"
      ? [c0 + (c2 - c0) * t, c1 + (c3 - c1) * t]
      : [c0 + (c3 - c0) * t, c1 + (c4 - c1) * t, c2 + (c5 - c2) * t];
  return document.createShading({
    kind: gradient.kind === "linear" ? "axial" : "radial",
    coords: [...at(from), ...at(to)] as number[],
    stops,
    domain: [from, to],
  });
}

const sees = (gradient: Gradient): boolean => gradient.stops.some((stop) => stop.opacity < 1);

/**
 * Applies a soft mask that fades what follows by the gradient's opacities, over `bounds`
 * (in the current space).
 */
function fadeBy(
  document: PdfDocument,
  content: ContentStream,
  gradient: Gradient,
  bounds: Bounds,
): void {
  const mask = document.createForm([...bounds] as [number, number, number, number], {
    group: { colorSpace: "gray" },
  });
  const [a, b, c, d, e, f] = gradient.matrix;
  mask.content.transform(a, b, c, d, e, f).shading(shadingFor(document, gradient, bounds, true));
  mask.end();
  content.graphicsState(document.createSoftMask(mask, "luminosity"));
}

/** Room for a form around what it draws: a box of no size cannot be written. */
function roomFor(bounds: Bounds): [number, number, number, number] {
  const pad = 1;
  return [bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad];
}

function fillGradient(
  document: PdfDocument,
  content: ContentStream,
  commands: readonly PathCommand[],
  evenOdd: boolean,
  gradient: Gradient,
): void {
  const bounds = pathBounds(commands);
  if (!bounds) return;
  content.save();
  if (sees(gradient)) fadeBy(document, content, gradient, roomFor(bounds));
  tracePath(content, commands);
  content.clip(evenOdd ? "evenodd" : "nonzero");
  const [a, b, c, d, e, f] = gradient.matrix;
  content.transform(a, b, c, d, e, f).shading(shadingFor(document, gradient, bounds, false));
  content.restore();
}

/**
 * A stroke painted with a gradient. A shading pattern lies in the space of the page or form
 * that uses it, whatever the transformation where it is used; so the stroke is drawn in a form
 * of its own, whose space is the space here.
 */
function strokeGradient(
  document: PdfDocument,
  content: ContentStream,
  commands: readonly PathCommand[],
  stroke: StrokeStyle & { gradient: Gradient },
): void {
  const bounds = paintedBounds([{ type: "path", commands, stroke }]);
  if (!bounds) return;
  const room = roomFor(bounds);
  const form = document.createForm(room);
  const pattern = document.createPattern(
    shadingFor(document, stroke.gradient, room, false),
    stroke.gradient.matrix as [number, number, number, number, number, number],
  );
  form.content.strokePattern(pattern);
  strokeStyle(form.content, stroke);
  tracePath(form.content, commands);
  form.content.stroke();
  form.end();
  content.save();
  if (sees(stroke.gradient)) fadeBy(document, content, stroke.gradient, room);
  content.form(form).restore();
}

/**
 * Items drawn into a transparency group of their own, to be placed as one picture: with an
 * opacity, or through a mask. Undefined when they paint nothing.
 */
function groupForm(
  document: PdfDocument,
  items: readonly DisplayItem[],
  hooks: Hooks,
  limit?: Bounds,
): PdfForm | undefined {
  let bounds = paintedBounds(items);
  if (bounds && limit) {
    bounds = [
      Math.max(bounds[0], limit[0]),
      Math.max(bounds[1], limit[1]),
      Math.min(bounds[2], limit[2]),
      Math.min(bounds[3], limit[3]),
    ];
    if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return undefined;
  }
  if (!bounds) return undefined;
  const form = document.createForm(roomFor(bounds), { group: {} });
  drawItems(document, form.content, items, hooks, undefined);
  form.end();
  return form;
}

/**
 * Whether items fade differently together than one by one: more than one thing is painted,
 * so one may lie over another. A single shape with only a fill or only a stroke does not.
 */
function overlaps(items: readonly DisplayItem[]): boolean {
  if (items.length !== 1) return items.length > 1;
  const only = items[0] as DisplayItem;
  if (only.type === "path")
    return (only.fill !== undefined || only.gradient !== undefined) && only.stroke !== undefined;
  if (only.type === "group" && !only.rotate) return overlaps(only.items);
  return only.type !== "text" && only.type !== "image";
}

function drawItems(
  document: PdfDocument,
  content: ContentStream,
  items: readonly DisplayItem[],
  hooks: Hooks,
  tagging: Tagging | undefined,
): void {
  // Rules, backgrounds and underlines are decoration, except inside a figure, where the
  // shapes are the picture. Text and images are always content.
  const shapes =
    tagging?.artifact ?? (tagging?.element.role === "Figure" ? tagging.element : PLAIN_ARTIFACT);
  const marks = tagging?.artifact ?? tagging?.element;
  for (const item of items) {
    switch (item.type) {
      case "path": {
        tagging?.marker.enter(shapes);
        const stroke = item.stroke;
        if (item.gradient || stroke?.gradient) {
          if (item.gradient) {
            fillGradient(document, content, item.commands, item.evenOdd === true, item.gradient);
          } else if (item.fill) {
            tracePath(content, item.commands);
            content.fillColor(item.fill).fill(item.evenOdd ? "evenodd" : "nonzero");
          }
          if (stroke?.gradient) {
            strokeGradient(document, content, item.commands, {
              ...stroke,
              gradient: stroke.gradient,
            });
          } else if (stroke) {
            content.save().strokeColor(stroke.color);
            strokeStyle(content, stroke);
            tracePath(content, item.commands);
            content.stroke().restore();
          }
          break;
        }
        if (stroke) {
          content.save().strokeColor(stroke.color);
          strokeStyle(content, stroke);
        }
        if (item.fill) content.fillColor(item.fill);
        tracePath(content, item.commands);
        const rule = item.evenOdd ? "evenodd" : "nonzero";
        if (item.fill && stroke) content.fillAndStroke(rule);
        else if (stroke) content.stroke();
        else if (item.fill) content.fill(rule);
        else content.endPath();
        if (stroke) content.restore();
        break;
      }
      case "text": {
        if (marks) tagging?.marker.enter(marks);
        // The page is drawn with y pointing down; flipping the text matrix stands the glyphs
        // back upright.
        // Letter-spaced text would be copied with a space inside every word: the gaps are
        // as wide as some readers take a word space to be. So the spacing is written as
        // character spacing (`Tc`), which readers know is not a gap, and ActualText gives the
        // words to those that go by the gaps all the same. Glyphs that share a cluster keep
        // their own advances: `Tc` would push a mark off its letter.
        const tracking = item.letterSpacing;
        const single =
          tracking !== undefined &&
          item.glyphs.every((glyph, i) => glyph.cluster !== item.glyphs[i + 1]?.cluster);
        if (tracking !== undefined) {
          content.beginMarkedContent(
            "Span",
            new PdfDict({ ActualText: PdfString.text(item.text) }),
          );
        }
        content
          .fillColor(item.color)
          .font(item.font as AnyFont, item.size)
          .beginText()
          .textMatrix(1, 0, 0, -1, item.x, item.y);
        if (single) {
          const units = (tracking * item.font.unitsPerEm) / item.size;
          content
            .characterSpacing(tracking)
            .showGlyphs(
              item.glyphs.map((glyph) => ({ ...glyph, xAdvance: glyph.xAdvance - units })),
              item.text,
            )
            .characterSpacing(0);
        } else content.showGlyphs(item.glyphs, item.text);
        content.endText();
        if (tracking !== undefined) content.endMarkedContent();
        break;
      }
      case "image":
        if (marks) tagging?.marker.enter(marks);
        if (item.clip) {
          content.save().rect(item.clip.x, item.clip.y, item.clip.width, item.clip.height).clip();
        }
        content.image(item.image, item.x, item.y + item.height, item.width, -item.height);
        if (item.clip) content.restore();
        break;
      case "link": {
        if (!tagging) {
          hooks.link(item, {});
          break;
        }
        // A link's clickable area belongs to a Link element; one outside any (in a running
        // foot, say) gets an element of its own.
        const element =
          tagging.element.role === "Link" && !tagging.artifact
            ? tagging.element
            : (document.structure as PdfStructElement).add("Link");
        hooks.link(item, { element, description: item.url ?? `Go to ${item.target}` });
        break;
      }
      case "field": {
        if (!tagging) {
          hooks.field(item, undefined);
          break;
        }
        // Like a link: a field belongs to its Form element; one outside any gets its own.
        const element =
          tagging.element.role === "Form" && !tagging.artifact
            ? tagging.element
            : (document.structure as PdfStructElement).add("Form");
        hooks.field(item, element);
        break;
      }
      case "anchor":
        hooks.anchor(item);
        break;
      case "heading":
        hooks.heading(item);
        break;
      case "clip": {
        tagging?.marker.close();
        content.save();
        tracePath(content, item.commands);
        content.clip(item.evenOdd ? "evenodd" : "nonzero");
        drawItems(document, content, item.items, hooks, tagging);
        tagging?.marker.close();
        content.restore();
        break;
      }
      case "mask": {
        const region = item.region;
        if (!(region[2] > region[0] && region[3] > region[1])) break;
        const painted = groupForm(document, item.items, hooks, region);
        if (!painted) break;
        const mask = document.createForm([...region] as [number, number, number, number], {
          group: item.mode === "luminance" ? { colorSpace: "rgb" } : {},
        });
        drawItems(document, mask.content, item.mask, NO_HOOKS, undefined);
        mask.end();
        tagging?.marker.enter(shapes);
        content
          .save()
          .graphicsState(
            document.createSoftMask(mask, item.mode === "luminance" ? "luminosity" : "alpha"),
          )
          .form(painted)
          .restore();
        break;
      }
      case "group":
        if (
          item.isolated &&
          item.opacity !== undefined &&
          item.opacity < 1 &&
          !item.rotate &&
          overlaps(item.items)
        ) {
          // Put together first, then faded as one picture.
          const painted = groupForm(document, item.items, hooks);
          if (!painted) break;
          tagging?.marker.enter(shapes);
          content.save().opacity(item.opacity).form(painted).restore();
          break;
        }
        // A run of marked content may not straddle a change of graphics state.
        tagging?.marker.close();
        content.save();
        if (item.rotate) content.rotate(item.rotate.degrees, item.rotate.cx, item.rotate.cy);
        if (item.opacity !== undefined) content.opacity(item.opacity);
        drawItems(
          document,
          content,
          item.items,
          // A field's clickable area is an upright rectangle of the page.
          item.rotate
            ? {
                ...hooks,
                field: (field) => {
                  throw new Error(`Form field "${field.field.name}" cannot be rotated`);
                },
              }
            : hooks,
          tagging,
        );
        tagging?.marker.close();
        content.restore();
        break;
      case "tagged": {
        if (!tagging || tagging.artifact) {
          drawItems(document, content, item.items, hooks, tagging);
          break;
        }
        const inner: Tagging =
          item.tag.role === "Artifact"
            ? { ...tagging, artifact: item.tag }
            : { ...tagging, element: elementFor(tagging.element, item.tag) };
        drawItems(document, content, item.items, hooks, inner);
        break;
      }
      case "shared":
        if (marks) tagging?.marker.enter(marks);
        // Stored once in the file; here it is only placed. The form's origin is its bottom-left
        // corner, which sits `height × scale` below the item's top-left corner.
        content.save();
        if (item.clip) {
          content.rect(item.clip.x, item.clip.y, item.clip.width, item.clip.height).clip();
        }
        content
          .transform(item.scale, 0, 0, -item.scale, item.x, item.y + item.height * item.scale)
          .form(formFor(document, item))
          .restore();
        break;
    }
  }
}

/**
 * A drawing of a field at its size, from display items in page coordinates. Text a viewer
 * replaces when the value changes is marked as the field's variable text.
 */
function appearance(
  document: PdfDocument,
  item: FieldItem,
  items: readonly DisplayItem[],
  variable: boolean,
): PdfForm {
  const form = document.createForm([0, 0, item.width, item.height]);
  const content = form.content;
  if (variable) content.beginMarkedContent("Tx");
  if (items.length > 0) {
    // Display items measure down from the page's top; the form measures up from its corner.
    content.save().transform(1, 0, 0, -1, -item.x, item.y + item.height);
    drawItems(document, content, items, NO_HOOKS, undefined);
    content.restore();
  }
  if (variable) content.endMarkedContent();
  form.end();
  return form;
}

/** Makes a display list's field an interactive field of the page. */
function addField(
  document: PdfDocument,
  page: PdfPage,
  item: FieldItem,
  x: number,
  y: number,
  element: PdfStructElement | undefined,
): void {
  const info = item.field;
  if (!(item.width > 0 && item.height > 0)) {
    throw new Error(
      `Form field "${info.name}" has no room: it is ${item.width} × ${item.height} points`,
    );
  }
  const common = {
    name: info.name,
    x,
    y,
    width: item.width,
    height: item.height,
    ...(info.label !== undefined ? { tooltip: info.label } : {}),
    ...(info.readOnly ? { readOnly: true } : {}),
    ...(info.required ? { required: true } : {}),
    ...(element ? { element } : {}),
  };
  switch (info.kind) {
    case "text":
      page.addField({
        ...common,
        type: "text",
        value: info.value,
        multiline: info.multiline,
        ...(info.maxLength !== undefined ? { maxLength: info.maxLength } : {}),
        ...(info.comb ? { comb: true } : {}),
        font: info.font as AnyFont,
        size: info.size,
        color: info.color,
        align: info.align,
        appearance: appearance(document, item, item.items, true),
      });
      break;
    case "select":
      page.addField({
        ...common,
        type: "choice",
        options: info.options,
        ...(info.value !== undefined ? { value: info.value } : {}),
        editable: info.editable,
        font: info.font as AnyFont,
        size: info.size,
        color: info.color,
        align: info.align,
        appearance: appearance(document, item, item.items, true),
      });
      break;
    case "checkbox":
    case "radio": {
      const on = appearance(document, item, item.items, false);
      const off = appearance(document, item, [], false);
      if (info.kind === "checkbox") {
        page.addField({
          ...common,
          type: "checkbox",
          checked: info.checked,
          ...(info.exportValue !== undefined ? { exportValue: info.exportValue } : {}),
          on,
          off,
        });
      } else {
        page.addField({
          ...common,
          type: "radio",
          option: info.option,
          selected: info.checked,
          on,
          off,
        });
      }
      break;
    }
    case "signature":
      page.addField({
        ...common,
        type: "signature",
        appearance: appearance(document, item, [], false),
      });
      break;
  }
}

const MM = 72 / 25.4;
/** Room left outside the bleed when printer's marks are drawn. */
const MARKS_MARGIN = 10 * MM;

/** Adds a page to the document and draws the display list on it. */
export function writeDisplayPage(
  document: PdfDocument,
  page: DisplayPage,
  options: { boxes?: boolean; bookmarks?: boolean } = {},
): void {
  const bleed = page.bleed ?? 0;
  const margin = page.marks ? MARKS_MARGIN : 0;
  // The sheet is the finished page plus bleed plus room for marks on every side.
  const offset = bleed + margin;
  const sheetWidth = page.width + offset * 2;
  const sheetHeight = page.height + offset * 2;
  // Print standards want the trim size stated even when it is the whole sheet.
  const printed = bleed > 0 || page.marks !== undefined || options.boxes === true;
  const pdfPage = document.addPage({
    size: [sheetWidth, sheetHeight],
    ...(printed
      ? {
          trimBox: [offset, offset, offset + page.width, offset + page.height],
          bleedBox: [margin, margin, sheetWidth - margin, sheetHeight - margin],
        }
      : {}),
  });
  const content = pdfPage.content;
  const marker = document.tagged ? new Marker(pdfPage) : undefined;
  const tagging: Tagging | undefined = marker ? { marker, element: document.structure } : undefined;
  // The display list measures from the top-left corner of the finished page; PDF measures
  // from the bottom-left corner of the sheet.
  content.transform(1, 0, 0, -1, offset, offset + page.height);
  if (printed) {
    // Nothing may spill past the bleed into the marks.
    content
      .save()
      .rect(-bleed, -bleed, page.width + bleed * 2, page.height + bleed * 2)
      .clip();
  }
  // Display coordinates measure down from the top of the finished page; these turn them into
  // the sheet's own, which measure up from its bottom-left corner.
  const sheetX = (x: number): number => x + offset;
  const sheetY = (y: number): number => offset + page.height - y;
  const hooks: Hooks = {
    link: (item, options) => {
      const bottom = sheetY(item.y + item.height);
      if (item.url !== undefined)
        pdfPage.addLink(sheetX(item.x), bottom, item.width, item.height, item.url, options);
      else if (item.target !== undefined) {
        pdfPage.addInternalLink(
          sheetX(item.x),
          bottom,
          item.width,
          item.height,
          item.target,
          options,
        );
      }
    },
    field: (item, element) =>
      addField(document, pdfPage, item, sheetX(item.x), sheetY(item.y + item.height), element),
    anchor: (item) => document.addDestination(item.id, pdfPage, sheetX(item.x), sheetY(item.y)),
    heading: (item) => {
      if (options.bookmarks !== false)
        document.addBookmark(item.title, item.level, pdfPage, sheetY(item.y));
    },
  };
  drawItems(document, content, page.items, hooks, tagging);
  marker?.close();
  if (printed) content.restore();

  if (page.marks) {
    // Marks print on every plate: registration colour is all four process inks at full.
    const gap = bleed + 2 * MM;
    const length = 5 * MM;
    marker?.enter(PLAIN_ARTIFACT);
    content
      .save()
      .strokeColor(cmyk(1, 1, 1, 1))
      .lineWidth(0.25);
    if (page.marks.crop) {
      for (const x of [0, page.width]) {
        for (const y of [0, page.height]) {
          const outwardX = x === 0 ? -1 : 1;
          const outwardY = y === 0 ? -1 : 1;
          content.moveTo(x + outwardX * gap, y).lineTo(x + outwardX * (gap + length), y);
          content.moveTo(x, y + outwardY * gap).lineTo(x, y + outwardY * (gap + length));
        }
      }
      content.stroke();
    }
    if (page.marks.registration) {
      const radius = 1.5 * MM;
      const arm = 2.5 * MM;
      const distance = bleed + margin / 2;
      const targets: [number, number][] = [
        [page.width / 2, -distance],
        [page.width / 2, page.height + distance],
        [-distance, page.height / 2],
        [page.width + distance, page.height / 2],
      ];
      for (const [x, y] of targets) {
        content.circle(x, y, radius).stroke();
        content
          .moveTo(x - arm, y)
          .lineTo(x + arm, y)
          .moveTo(x, y - arm)
          .lineTo(x, y + arm)
          .stroke();
      }
    }
    content.restore();
    marker?.close();
  }
  pdfPage.end();
}
