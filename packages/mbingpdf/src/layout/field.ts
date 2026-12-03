/**
 * Layout of form fields: a text box, a check box, a radio button, a drop-down list or a
 * signature place. A field is a box like any other; it also carries what the reader fills in,
 * which the PDF backend turns into an interactive field.
 */
import type { TextFont } from "../text/index.ts";
import { roundedRectPath } from "./canvas.ts";
import type { DisplayItem, FieldInfo } from "./display.ts";
import {
  type Area,
  type Box,
  decorate,
  decorationOf,
  LayoutError,
  type LayoutResult,
  paragraphOf,
  RETRY,
  widthIn,
} from "./engine.ts";
import { inherit, type TextContext, toPoints } from "./style.ts";
import type {
  CheckboxProps,
  FieldProps,
  LayoutNode,
  RadioProps,
  SelectProps,
  TextFieldProps,
} from "./types.ts";

export type FieldNodeType = "TextField" | "Checkbox" | "Radio" | "Select" | "SignatureField";

const FIELD_TYPES: ReadonlySet<string> = new Set([
  "TextField",
  "Checkbox",
  "Radio",
  "Select",
  "SignatureField",
]);

export const isField = (type: string): type is FieldNodeType => FIELD_TYPES.has(type);

const firstFont = (font: TextFont | readonly TextFont[]): TextFont =>
  Array.isArray(font) ? (font[0] as TextFont) : (font as TextFont);

/** A paragraph of plain text in the field's style. */
function textNode(props: FieldProps, text: string, align: TextFieldProps["align"]) {
  return {
    type: "Text",
    props: { ...props, ...(align ? { align } : {}) },
    children: [text],
  } as LayoutNode<"Text">;
}

/** The height of one line of text in the field's style. */
function lineHeight(props: FieldProps, context: TextContext): number {
  const probe = paragraphOf(textNode(props, "X", undefined), context, undefined);
  return probe?.lines[0]?.height ?? inherit(context, props).size * 1.2;
}

/** The labels a list shows, by value. */
function optionsOf(props: SelectProps): { value: string; label?: string }[] {
  return props.options.map((option) =>
    typeof option === "string"
      ? { value: option }
      : { value: option.value, ...(option.label !== undefined ? { label: option.label } : {}) },
  );
}

/** How wide a field would like to be, with nothing else to go by (inside its border). */
export function measureField(node: LayoutNode, context: TextContext): number {
  const props = node.props as FieldProps;
  const size = inherit(context, props).size;
  switch (node.type as FieldNodeType) {
    case "TextField": {
      const { maxLength, comb } = props as TextFieldProps;
      if (comb && maxLength) return maxLength * size * 1.4;
      return Math.min(maxLength ?? 24, 24) * size * 0.6;
    }
    case "Select": {
      let widest = 0;
      for (const option of optionsOf(props as SelectProps)) {
        const paragraph = paragraphOf(
          textNode(props, option.label ?? option.value, undefined),
          context,
          undefined,
        );
        widest = Math.max(widest, paragraph?.width ?? 0);
      }
      // Room for the arrow a viewer draws.
      return widest + size * 1.5;
    }
    case "SignatureField":
      return size * 18;
    default:
      return 0;
  }
}

/** A tick, drawn in a box of the given size: no font needed, so any standard accepts it. */
function tick(x: number, y: number, size: number, color: TextContext["color"]): DisplayItem {
  return {
    type: "path",
    commands: [
      ["M", x + size * 0.2, y + size * 0.52],
      ["L", x + size * 0.42, y + size * 0.74],
      ["L", x + size * 0.8, y + size * 0.27],
    ],
    stroke: { color, width: Math.max(size * 0.13, 0.5), cap: "round", join: "round" },
  };
}

function dot(x: number, y: number, size: number, color: TextContext["color"]): DisplayItem {
  const radius = size * 0.27;
  return {
    type: "path",
    commands: roundedRectPath(
      x + size / 2 - radius,
      y + size / 2 - radius,
      radius * 2,
      radius * 2,
      radius,
    ),
    fill: color,
  };
}

export function layoutField(node: LayoutNode, context: TextContext, area: Area): LayoutResult {
  const type = node.type as FieldNodeType;
  const props = node.props as FieldProps;
  if (typeof props.name !== "string" || props.name === "") {
    throw new LayoutError(`${type} needs a name: it is how the filled-in value is read back`);
  }
  const own = inherit(context, props);
  const decoration = decorationOf(node, context);
  const inset = decoration.inset;
  const common = {
    name: props.name,
    ...(props.label !== undefined ? { label: props.label } : {}),
    ...(props.readOnly ? { readOnly: true } : {}),
    ...(props.required ? { required: true } : {}),
  };
  const textStyle = {
    font: firstFont(own.font),
    size: own.size,
    color: own.color,
  };

  let width: number;
  let height: number;
  let info: FieldInfo;
  /** What the field shows, relative to its box. */
  const items: DisplayItem[] = [];
  /** Pieces of text the field shows, as boxes relative to its box. */
  const text: Box[] = [];
  /** Drawn on the page with the frame. */
  const frame: DisplayItem[] = [];

  /** Lays out one piece of text in a rectangle of the field, centred down it unless `top`. */
  const place = (
    value: string,
    align: TextFieldProps["align"],
    x: number,
    y: number,
    w: number,
    h: number,
    wrap: boolean,
  ): void => {
    if (value === "") return;
    let paragraph = paragraphOf(textNode(props, value, align), context, w);
    // A one-line field scrolls rather than wraps: show the start of the text.
    if (!wrap && paragraph && paragraph.lines.length > 1) {
      paragraph = paragraphOf(textNode(props, value, "left"), context, undefined);
    }
    const first = paragraph?.lines[0];
    if (!paragraph || !first) return;
    const top = wrap ? y : y + (h - first.height) / 2;
    text.push({
      x: 0,
      y: 0,
      width: w,
      height: h,
      children: [],
      text: { lines: wrap ? paragraph.lines : [first], x, y: top - first.top },
    });
  };

  switch (type) {
    case "Checkbox":
    case "Radio": {
      const box = props as CheckboxProps | RadioProps;
      width = height = box.size ?? own.size;
      const inner = Math.max(0, width - inset.left - inset.right);
      const checked = box.checked === true;
      if (type === "Checkbox") {
        const value = (box as CheckboxProps).value;
        info = { ...common, kind: "checkbox", checked, ...(value ? { exportValue: value } : {}) };
        items.push(tick(inset.left, inset.top, inner, own.color));
      } else {
        const option = (box as RadioProps).value;
        if (typeof option !== "string" || option === "") {
          throw new LayoutError(`Radio "${props.name}" needs a value: what choosing it means`);
        }
        info = { ...common, kind: "radio", option, checked };
        items.push(dot(inset.left, inset.top, inner, own.color));
      }
      break;
    }
    case "TextField": {
      const field = props as TextFieldProps;
      const value = field.value ?? "";
      const lines = Math.max(1, Math.floor(field.lines ?? 1));
      width = widthIn(node, context, area);
      height =
        toPoints(field.height, Number.isFinite(area.height) ? area.height : 0) ??
        lines * lineHeight(props, context) + inset.top + inset.bottom;
      const multiline = lines > 1;
      const align = field.align ?? "left";
      info = {
        ...common,
        kind: "text",
        value,
        multiline,
        ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
        ...(field.comb ? { comb: true } : {}),
        ...textStyle,
        align,
      };
      if (field.comb) {
        if (!field.maxLength)
          throw new LayoutError(`TextField "${props.name}": comb needs maxLength`);
        // Viewers divide the whole field into equal cells, whatever its padding.
        const cell = width / field.maxLength;
        const characters = [...value];
        characters.forEach((character, index) => {
          place(
            character,
            "center",
            index * cell,
            inset.top,
            cell,
            height - inset.top - inset.bottom,
            false,
          );
        });
        const side = decoration.border.left ?? decoration.border.top;
        if (side) {
          for (let index = 1; index < field.maxLength; index++) {
            const x = index * cell;
            frame.push({
              type: "path",
              commands: [
                ["M", x, 0],
                ["L", x, height],
              ],
              stroke: { color: side.color, width: side.width },
            });
          }
        }
      } else {
        place(
          value,
          align,
          inset.left,
          inset.top,
          Math.max(0, width - inset.left - inset.right),
          Math.max(0, height - inset.top - inset.bottom),
          multiline,
        );
      }
      break;
    }
    case "Select": {
      const field = props as SelectProps;
      const options = optionsOf(field);
      if (options.length === 0) throw new LayoutError(`Select "${props.name}" needs options`);
      const chosen = options.find((option) => option.value === field.value);
      if (field.value !== undefined && !chosen && !field.editable) {
        throw new LayoutError(`Select "${props.name}": "${field.value}" is not one of its options`);
      }
      width = widthIn(node, context, area);
      height =
        toPoints(field.height, Number.isFinite(area.height) ? area.height : 0) ??
        lineHeight(props, context) + inset.top + inset.bottom;
      const align = field.align ?? "left";
      info = {
        ...common,
        kind: "select",
        options,
        ...(field.value !== undefined ? { value: field.value } : {}),
        editable: field.editable === true,
        ...textStyle,
        align,
      };
      place(
        chosen ? (chosen.label ?? chosen.value) : (field.value ?? ""),
        align,
        inset.left,
        inset.top,
        Math.max(0, width - inset.left - inset.right),
        Math.max(0, height - inset.top - inset.bottom),
        false,
      );
      break;
    }
    case "SignatureField": {
      width = widthIn(node, context, area);
      height =
        toPoints(props.height, Number.isFinite(area.height) ? area.height : 0) ??
        own.size * 4 + inset.top + inset.bottom;
      info = { ...common, kind: "signature" };
      break;
    }
  }

  if (height > area.height + 1e-6 && !area.fresh) return { state: RETRY };
  const box: Box = {
    x: 0,
    y: 0,
    width,
    height,
    children: [],
    field: { info, items, text, frame },
  };
  decorate(box, node, decoration, { top: false, bottom: false });
  // A radio button is round unless told otherwise.
  if (type === "Radio" && props.radius === undefined) box.radius = width / 2;
  return { box };
}
