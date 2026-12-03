/**
 * Element functions. Each returns plain data describing one piece of a document; `render`
 * does the work. Properties are optional everywhere, so `Text("Hello")` and
 * `Stack([a, b])` are valid.
 */
import type {
  AbsoluteProps,
  CanvasProps,
  CellProps,
  CheckboxProps,
  Child,
  ColumnsProps,
  DocumentProps,
  GridProps,
  HeadingProps,
  ImageProps,
  LayoutNode,
  ListProps,
  NodeType,
  PageProps,
  QrCodeProps,
  RadioProps,
  RowProps,
  SelectProps,
  SignatureFieldProps,
  SpacerProps,
  SpanProps,
  StackProps,
  SvgProps,
  TableOfContentsProps,
  TableProps,
  TableRowProps,
  TextElementProps,
  TextFieldProps,
} from "./types.ts";

function isProps(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    // An element is not a property bag.
    !("type" in value && "props" in value && "children" in value)
  );
}

/** Builds an element from `(props, ...children)` or just `(...children)`. */
function element<T extends NodeType>(type: T, args: readonly unknown[]): LayoutNode<T> {
  const [first, ...rest] = args;
  if (!isProps(first))
    return { type, props: {} as LayoutNode<T>["props"], children: args as Child[] };
  // Children may also arrive as a property, which is how JSX passes them.
  const { children, ...given } = first as { children?: Child } & Record<string, unknown>;
  // A property given as `undefined` is the same as one not given at all.
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    if (value !== undefined) props[key] = value;
  }
  return {
    type,
    props: props as LayoutNode<T>["props"],
    children: children === undefined ? (rest as Child[]) : [children, ...(rest as Child[])],
  };
}

/**
 * Properties as callers may write them: any of them may be `undefined`, which is convenient
 * for `{ break: first ? undefined : "before" }` and is ignored.
 */
type Loose<P> = { [K in keyof P]: P[K] | undefined };

type Args<P> = [props: Loose<P> & { children?: Child }, ...children: Child[]] | Child[];

/** The whole document. Text properties set here are the defaults for everything inside. */
export function Document(...args: Args<DocumentProps>): LayoutNode<"Document"> {
  return element("Document", args);
}

/**
 * A run of pages with one size, margin, header and footer. Its children flow down the page
 * and onto as many further pages as they need.
 */
export function Page(...args: Args<PageProps>): LayoutNode<"Page"> {
  return element("Page", args);
}

/** Children one below another. */
export function Stack(...args: Args<StackProps>): LayoutNode<"Stack"> {
  return element("Stack", args);
}

/** A stack by another name, for when the point is the box (padding, border, background). */
export function Box(...args: Args<StackProps>): LayoutNode<"Stack"> {
  return element("Stack", args);
}

/** Children side by side, sharing the width as in CSS flexbox. */
export function Row(...args: Args<RowProps>): LayoutNode<"Row"> {
  return element("Row", args);
}

/** A paragraph. Children are strings and `Span`s; line feeds in a string start a new line. */
export function Text(...args: Args<TextElementProps>): LayoutNode<"Text"> {
  return element("Text", args);
}

/** A stretch of text inside a `Text` with its own style. */
export function Span(...args: Args<SpanProps>): LayoutNode<"Span"> {
  return element("Span", args);
}

/**
 * A stretch of text that links to a web address (`href`) or to an element of this document
 * (`to`, the element's `id`).
 */
export function Link(
  props: Loose<SpanProps> & ({ href: string } | { to: string }) & { children?: Child },
  ...children: Child[]
): LayoutNode<"Span"> {
  return element("Span", [props, ...children]);
}

/**
 * A heading. It is larger than body text, stays with the paragraph after it, and appears in
 * the PDF's bookmarks and in a `TableOfContents`.
 */
export function Heading(...args: Args<HeadingProps>): LayoutNode<"Heading"> {
  return element("Heading", args);
}

/** A list of the document's headings with their page numbers, each a link to its heading. */
export function TableOfContents(
  props: Loose<TableOfContentsProps> = {},
): LayoutNode<"TableOfContents"> {
  return element("TableOfContents", [props]);
}

/** Children flowing down one column and continuing at the top of the next, as in a newspaper. */
export function Columns(...args: Args<ColumnsProps>): LayoutNode<"Columns"> {
  return element("Columns", args);
}

/** A picture. Give a width or a height and the other follows from its proportions. */
export function Image(props: Loose<ImageProps>): LayoutNode<"Image"> {
  return element("Image", [props]);
}

/** Empty space: a fixed gap, or in a `Row` whatever width is left over. */
export function Spacer(props: Loose<SpacerProps> | number = {}): LayoutNode<"Spacer"> {
  return element("Spacer", [typeof props === "number" ? { size: props } : props]);
}

/** Cells of a fixed size, filled row by row and continued on new pages: labels, bibs, cards. */
export function Grid(props: Loose<GridProps>, ...children: Child[]): LayoutNode<"Grid"> {
  return element("Grid", [props, ...children]);
}

/** Content placed at fixed distances from the edges of its container or the page. */
export function Absolute(
  props: Loose<AbsoluteProps>,
  ...children: Child[]
): LayoutNode<"Absolute"> {
  return element("Absolute", [props, ...children]);
}

/** A region you draw in yourself: charts, diagrams, decorations. */
export function Canvas(props: Loose<CanvasProps>): LayoutNode<"Canvas"> {
  return element("Canvas", [props]);
}

/** Ends the page; what follows starts on the next one. */
export function PageBreak(): LayoutNode<"PageBreak"> {
  return { type: "PageBreak", props: {}, children: [] };
}

/**
 * Rows and columns of data. A table runs over as many pages as it needs, never splits a row,
 * and repeats its header on each page.
 */
export function Table(props: Loose<TableProps>): LayoutNode<"Table"> {
  return element("Table", [props]);
}

/** A table row with properties of its own: a background, text style, or `keepWithNext`. */
export function TableRow(...args: Args<TableRowProps>): LayoutNode<"TableRow"> {
  return element("TableRow", args);
}

/** A table cell with properties of its own: a column span, padding, background, alignment. */
export function Cell(...args: Args<CellProps>): LayoutNode<"Cell"> {
  return element("Cell", args);
}

/**
 * A bulleted or numbered list. Each child is an item: a string, or any element (including
 * another `List`).
 */
export function List(...args: Args<ListProps>): LayoutNode<"List"> {
  return element("List", args);
}

/** A QR code, drawn as vector shapes so that it prints sharply at any size. */
export function QrCode(props: Loose<QrCodeProps>): LayoutNode<"QrCode"> {
  return element("QrCode", [props]);
}

/**
 * Vector artwork from an SVG file, drawn as shapes so that it stays sharp in print. It is
 * sized like an image: give a width or a height and the other follows.
 */
export function Svg(props: Loose<SvgProps>): LayoutNode<"Svg"> {
  return element("Svg", [props]);
}

/** The look a field has unless told otherwise: a thin grey box, with room around its text. */
function field<T extends "TextField" | "Checkbox" | "Radio" | "Select" | "SignatureField">(
  type: T,
  props: object,
  defaults: Record<string, unknown>,
): LayoutNode<T> {
  const node = element(type, [props]);
  return { ...node, props: { ...defaults, ...node.props } };
}

const FIELD_BORDER = { width: 0.75, color: "#999999" } as const;

/**
 * A box the reader types into, in their PDF viewer. The text given as `value` is filled in
 * already; the reader can change it, and the filled-in form can be saved and read back.
 */
export function TextField(props: Loose<TextFieldProps>): LayoutNode<"TextField"> {
  return field("TextField", props, { border: FIELD_BORDER, padding: [2, 3] });
}

/** A box the reader ticks. */
export function Checkbox(props: Loose<CheckboxProps>): LayoutNode<"Checkbox"> {
  return field("Checkbox", props, { border: FIELD_BORDER });
}

/**
 * One button of a group from which the reader chooses one: the buttons with the same `name`
 * are the group.
 */
export function Radio(props: Loose<RadioProps>): LayoutNode<"Radio"> {
  return field("Radio", props, { border: FIELD_BORDER });
}

/** A drop-down list the reader chooses from. */
export function Select(props: Loose<SelectProps>): LayoutNode<"Select"> {
  return field("Select", props, { border: FIELD_BORDER, padding: [2, 3] });
}

/** An empty place for a digital signature, which the reader signs in their viewer. */
export function SignatureField(props: Loose<SignatureFieldProps>): LayoutNode<"SignatureField"> {
  return field("SignatureField", props, { border: FIELD_BORDER });
}
