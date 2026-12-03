/**
 * Interactive form fields (AcroForm): text boxes, check boxes, radio buttons, drop-down lists
 * and signature places that a reader fills in on screen.
 *
 * Each field is drawn by the caller: the appearance of every state is a {@link PdfForm}. The
 * file says `NeedAppearances` is false, so viewers show those drawings as they are until the
 * field is changed, and archival standards accept the file.
 */
import type { Color } from "./color.ts";
import type { AnyFont } from "./content.ts";
import { PdfDict, PdfName, type PdfObject, type PdfRef, PdfString } from "./objects.ts";
import type { PdfForm } from "./page.ts";
import { formatNumber } from "./serialize.ts";
import type { PdfStructElement } from "./structure.ts";
import type { PdfWriter } from "./writer.ts";

export type FieldAlign = "left" | "center" | "right";

/** A choice in a drop-down list: what the field's value becomes, and what the reader sees. */
export interface FieldOption {
  readonly value: string;
  readonly label?: string;
}

/** What every kind of field has. */
interface FieldBase {
  /**
   * The field's name, which is how the filled-in value is read back. Dots make a hierarchy:
   * `renter.name` and `renter.phone` are two fields under `renter`. Fields that share a name
   * share a value: a name repeated on every page shows the same text everywhere.
   */
  readonly name: string;
  /** Lower-left corner of the field on the page, in the page's own coordinates. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** What the field asks for, in words: shown as a tooltip and read out by screen readers. */
  readonly tooltip?: string;
  /** The value can be seen but not changed. */
  readonly readOnly?: boolean;
  /** The form cannot be submitted without it. */
  readonly required?: boolean;
  /** In a tagged document: the `Form` element the field belongs to. */
  readonly element?: PdfStructElement;
}

/** What a field that shows text needs: the font and size a viewer types with. */
interface VariableText {
  readonly font: AnyFont;
  readonly size: number;
  /** Default black. */
  readonly color?: Color;
  /** Default `"left"`. */
  readonly align?: FieldAlign;
  /** The field showing its value. */
  readonly appearance: PdfForm;
}

export type PdfFieldOptions = FieldBase &
  (
    | (VariableText & {
        readonly type: "text";
        readonly value?: string;
        /** Lines wrap, and Enter starts a new one. */
        readonly multiline?: boolean;
        /** The most characters the field takes. */
        readonly maxLength?: number;
        /**
         * The field is divided into `maxLength` equal boxes, one character in each, as forms
         * do for identity and account numbers.
         */
        readonly comb?: boolean;
      })
    | {
        readonly type: "checkbox";
        readonly checked?: boolean;
        /** The value of the field when it is ticked. Default `"Yes"`. */
        readonly exportValue?: string;
        /** The box ticked. */
        readonly on: PdfForm;
        /** The box empty. */
        readonly off: PdfForm;
      }
    | {
        /** One button of a group: the buttons with the same name form the group. */
        readonly type: "radio";
        /** The group's value when this button is chosen. */
        readonly option: string;
        readonly selected?: boolean;
        readonly on: PdfForm;
        readonly off: PdfForm;
      }
    | (VariableText & {
        /** A drop-down list. */
        readonly type: "choice";
        readonly options: readonly (string | FieldOption)[];
        readonly value?: string;
        /** The reader may also type a value of their own. */
        readonly editable?: boolean;
      })
    | {
        /** An empty place for a digital signature, which the reader signs in their viewer. */
        readonly type: "signature";
        readonly appearance: PdfForm;
      }
  );

export type FieldType = PdfFieldOptions["type"];

// Field flags (ISO 32000-1, tables 221, 226, 228 and 230), counted from bit 1.
const READ_ONLY = 1 << 0;
const REQUIRED = 1 << 1;
const NO_TOGGLE_TO_OFF = 1 << 14;
const RADIO = 1 << 15;
const MULTILINE = 1 << 12;
const COMB = 1 << 24;
const COMBO = 1 << 17;
const EDIT = 1 << 18;

const FIELD_TYPES: Record<FieldType, string> = {
  text: "Tx",
  checkbox: "Btn",
  radio: "Btn",
  choice: "Ch",
  signature: "Sig",
};

/** A field's value as the file stores it: text for text and lists, a name for buttons. */
function storedValue(options: PdfFieldOptions): PdfObject | undefined {
  switch (options.type) {
    case "text":
    case "choice":
      return options.value === undefined || options.value === ""
        ? undefined
        : PdfString.text(options.value);
    case "checkbox":
      return new PdfName(options.checked ? (options.exportValue ?? "Yes") : "Off");
    case "radio":
      return options.selected ? new PdfName(options.option) : undefined;
    case "signature":
      return undefined;
  }
}

function colorOperator(color: Color | undefined): string {
  if (!color) return "0 g";
  const n = formatNumber;
  switch (color.space) {
    case "gray":
      return `${n(color.gray)} g`;
    case "rgb":
      return `${n(color.r)} ${n(color.g)} ${n(color.b)} rg`;
    case "cmyk":
      return `${n(color.c)} ${n(color.m)} ${n(color.y)} ${n(color.k)} k`;
    case "spot": {
      // A viewer types with a device colour; the ink's process equivalent is the nearest.
      const { c, m, y, k } = color.alternate;
      const t = color.tint;
      return `${n(c * t)} ${n(m * t)} ${n(y * t)} ${n(k * t)} k`;
    }
  }
}

const QUADDING: Record<FieldAlign, number> = { left: 0, center: 1, right: 2 };

/** One widget: where a field shows on a page. */
interface Widget {
  readonly ref: PdfRef;
  readonly page: PdfRef;
  readonly options: PdfFieldOptions;
  /** Its key in the parent tree, in a tagged document. */
  readonly structParent: number | undefined;
  /** The resource name of the font a viewer types with, for fields that show text. */
  readonly fontName: string | undefined;
}

/** A field with all its widgets. */
interface Field {
  readonly name: string;
  readonly type: FieldType;
  readonly widgets: Widget[];
  /** The field's own object, when it is not merged with its only widget. */
  ref: PdfRef | undefined;
  /** Its value, which every widget must agree on. */
  value: PdfObject | undefined;
}

/** An intermediate node of the field hierarchy: `renter` in `renter.name`. */
interface Node {
  readonly ref: PdfRef;
  readonly partial: string;
  readonly kids: (Node | Field)[];
}

function sameValue(a: PdfObject | undefined, b: PdfObject | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a instanceof PdfName && b instanceof PdfName) return a.value === b.value;
  if (a instanceof PdfString && b instanceof PdfString) {
    return a.bytes.length === b.bytes.length && a.bytes.every((byte, i) => byte === b.bytes[i]);
  }
  return false;
}

function check(options: PdfFieldOptions): void {
  const parts = options.name.split(".");
  if (parts.some((part) => part === "")) {
    throw new RangeError(
      `Field name "${options.name}" is not valid: dots separate parts, and no part may be empty`,
    );
  }
  // An invisible signature has no area; every other field must have some.
  const invisible = options.type === "signature" && options.width === 0 && options.height === 0;
  if (!invisible && !(options.width > 0 && options.height > 0)) {
    throw new RangeError(`Field "${options.name}" needs a width and a height above zero`);
  }
  if (options.type === "text") {
    if (options.maxLength !== undefined) {
      if (!(Number.isInteger(options.maxLength) && options.maxLength > 0)) {
        throw new RangeError(`Field "${options.name}": maxLength must be a whole number above 0`);
      }
      if (options.value !== undefined && [...options.value].length > options.maxLength) {
        throw new RangeError(
          `Field "${options.name}": the value is longer than maxLength (${options.maxLength})`,
        );
      }
    }
    if (options.comb) {
      if (options.maxLength === undefined) {
        throw new RangeError(`Field "${options.name}": a comb field needs maxLength`);
      }
      if (options.multiline) {
        throw new RangeError(`Field "${options.name}": a comb field has one line`);
      }
    }
  }
  if (options.type === "choice") {
    if (options.options.length === 0) {
      throw new RangeError(`Field "${options.name}" needs at least one option`);
    }
    const known = options.options.some(
      (option) => (typeof option === "string" ? option : option.value) === options.value,
    );
    if (options.value !== undefined && !known && !options.editable) {
      throw new RangeError(`Field "${options.name}": "${options.value}" is not one of its options`);
    }
  }
  if (options.type === "radio" && options.option === "") {
    throw new RangeError(`Radio button "${options.name}" needs an option`);
  }
  if (options.type === "checkbox" && options.exportValue === "Off") {
    throw new RangeError(`Field "${options.name}": "Off" means unticked; choose another value`);
  }
  if (options.type === "radio" && options.option === "Off") {
    throw new RangeError(`Radio button "${options.name}": "Off" means none is chosen`);
  }
}

/**
 * The form of one document: collects the fields as pages add them and writes the field
 * hierarchy and the `AcroForm` dictionary when the document finishes.
 */
export class FormFields {
  readonly #writer: PdfWriter;
  readonly #fields: Map<string, Field> = new Map();
  /** Fonts a viewer may type with, by resource name. */
  readonly #fonts: Map<string, PdfRef> = new Map();

  constructor(writer: PdfWriter) {
    this.#writer = writer;
  }

  /**
   * Adds a widget of a field and returns the object to list in the page's annotations.
   * `font` is the resource the document uses for the field's font, when it shows text.
   */
  add(
    options: PdfFieldOptions,
    page: PdfRef,
    font: { name: string; ref: PdfRef } | undefined,
    structParent: number | undefined,
  ): PdfRef {
    check(options);
    const value = storedValue(options);
    let field = this.#fields.get(options.name);
    if (field) {
      if (field.type !== options.type) {
        throw new Error(
          `Field "${options.name}" is used as a ${field.type} and as a ${options.type}`,
        );
      }
      if (options.type === "radio") {
        if (value !== undefined && field.value !== undefined && !sameValue(value, field.value)) {
          throw new Error(`Radio group "${options.name}" has more than one button selected`);
        }
        // The same button in several places (a running head) is one button shown twice.
        const twin = field.widgets.find(
          (widget) => widget.options.type === "radio" && widget.options.option === options.option,
        );
        if (twin && (twin.options as { selected?: boolean }).selected !== options.selected) {
          throw new Error(
            `Radio group "${options.name}" shows "${options.option}" twice, chosen in one place only`,
          );
        }
        field.value ??= value;
      } else if (!sameValue(field.value, value)) {
        throw new Error(
          `Field "${options.name}" appears more than once with different values; ` +
            "fields with one name share one value",
        );
      }
      // A field with several widgets gets an object of its own, which they all point to.
      field.ref ??= this.#writer.allocate();
    } else {
      for (const other of this.#fields.keys()) {
        if (other.startsWith(`${options.name}.`) || options.name.startsWith(`${other}.`)) {
          throw new Error(
            `Field "${options.name}" and field "${other}" cannot both exist: one would contain the other`,
          );
        }
      }
      field = {
        name: options.name,
        type: options.type,
        widgets: [],
        // A radio group is always a field above its buttons.
        ref: options.type === "radio" ? this.#writer.allocate() : undefined,
        value,
      };
      this.#fields.set(options.name, field);
    }
    if (font) this.#fonts.set(font.name, font.ref);
    const ref = this.#writer.allocate();
    field.widgets.push({ ref, page, options, structParent, fontName: font?.name });
    return ref;
  }

  /** Writes every field and returns the `AcroForm` dictionary, or nothing without fields. */
  write(signed?: { name: string; ref: PdfRef }): PdfDict | undefined {
    if (signed) {
      const field = this.#fields.get(signed.name);
      if (!field) throw new Error(`There is no signature field "${signed.name}" to sign`);
      if (field.type !== "signature") {
        throw new Error(`"${signed.name}" is a ${field.type} field, not a signature field`);
      }
      field.value = signed.ref;
    }
    if (this.#fields.size === 0) return undefined;
    const writer = this.#writer;

    // Build the hierarchy from the dotted names, in the order fields first appeared.
    const roots: (Node | Field)[] = [];
    const nodes: Map<string, Node> = new Map();
    const parentOf: Map<Node | Field, Node> = new Map();
    for (const field of this.#fields.values()) {
      const parts = field.name.split(".");
      let siblings = roots;
      let parent: Node | undefined;
      for (let i = 0; i < parts.length - 1; i++) {
        const path = parts.slice(0, i + 1).join(".");
        let node = nodes.get(path);
        if (!node) {
          node = { ref: writer.allocate(), partial: parts[i] as string, kids: [] };
          nodes.set(path, node);
          siblings.push(node);
          if (parent) parentOf.set(node, parent);
        }
        parent = node;
        siblings = node.kids;
      }
      siblings.push(field);
      if (parent) parentOf.set(field, parent);
    }

    const refOf = (item: Node | Field): PdfRef =>
      "partial" in item ? item.ref : (item.ref ?? (item.widgets[0] as Widget).ref);

    for (const node of nodes.values()) {
      writer.set(
        node.ref,
        new PdfDict({
          T: PdfString.text(node.partial),
          Parent: parentOf.has(node) ? (parentOf.get(node) as Node).ref : undefined,
          Kids: node.kids.map(refOf),
        }),
      );
    }

    let signatures = false;
    for (const field of this.#fields.values()) {
      if (field.type === "signature") signatures = true;
      const entries = this.#fieldEntries(field, field.widgets[0] as Widget);
      const parent = parentOf.get(field)?.ref;
      if (field.ref === undefined) {
        // One widget: the field and its widget are one object.
        const widget = field.widgets[0] as Widget;
        writer.set(
          widget.ref,
          new PdfDict({ ...entries, Parent: parent, ...widgetEntries(widget) }),
        );
        continue;
      }
      writer.set(
        field.ref,
        new PdfDict({ ...entries, Parent: parent, Kids: field.widgets.map((w) => w.ref) }),
      );
      for (const widget of field.widgets) {
        writer.set(widget.ref, new PdfDict({ Parent: field.ref, ...widgetEntries(widget) }));
      }
    }

    return new PdfDict({
      Fields: roots.map(refOf),
      // The fields carry their own drawings; a viewer must not replace them on opening.
      NeedAppearances: false,
      // A signed file is only added to from now on, never rewritten (bit 2).
      SigFlags: signed ? 3 : signatures ? 1 : undefined,
      DR:
        this.#fonts.size > 0
          ? new PdfDict({ Font: new PdfDict(Object.fromEntries(this.#fonts)) })
          : undefined,
    });
  }

  /** The entries that belong to the field rather than to where it shows. */
  #fieldEntries(field: Field, widget: Widget): Record<string, PdfObject | undefined> {
    const { options } = widget;
    const partial = field.name.split(".").at(-1) as string;
    let flags = (options.readOnly ? READ_ONLY : 0) | (options.required ? REQUIRED : 0);
    const entries: Record<string, PdfObject | undefined> = {
      FT: new PdfName(FIELD_TYPES[field.type]),
      T: PdfString.text(partial),
      TU: options.tooltip === undefined ? undefined : PdfString.text(options.tooltip),
      V: field.type === "radio" ? (field.value ?? new PdfName("Off")) : field.value,
    };
    switch (options.type) {
      case "text":
        if (options.multiline) flags |= MULTILINE;
        if (options.comb) flags |= COMB;
        entries.MaxLen = options.maxLength;
        break;
      case "radio":
        flags |= RADIO | NO_TOGGLE_TO_OFF;
        break;
      case "choice":
        flags |= COMBO | (options.editable ? EDIT : 0);
        entries.Opt = options.options.map((option) => {
          const { value, label } =
            typeof option === "string" ? { value: option, label: option } : option;
          return label === undefined || label === value
            ? PdfString.text(value)
            : [PdfString.text(value), PdfString.text(label)];
        });
        break;
      default:
        break;
    }
    if (options.type === "text" || options.type === "choice") {
      entries.DA = PdfString.text(
        `/${widget.fontName} ${formatNumber(options.size)} Tf ${colorOperator(options.color)}`,
      );
      entries.Q = QUADDING[options.align ?? "left"];
    }
    if (flags !== 0) entries.Ff = flags;
    return entries;
  }
}

/** The entries that say where and how one widget shows. */
function widgetEntries(widget: Widget): Record<string, PdfObject | undefined> {
  const { options } = widget;
  const rect = [options.x, options.y, options.x + options.width, options.y + options.height];
  let appearance: PdfObject;
  let state: PdfName | undefined;
  switch (options.type) {
    case "checkbox": {
      const on = options.exportValue ?? "Yes";
      appearance = new PdfDict({ [on]: options.on.ref, Off: options.off.ref });
      state = new PdfName(options.checked ? on : "Off");
      break;
    }
    case "radio":
      appearance = new PdfDict({ [options.option]: options.on.ref, Off: options.off.ref });
      state = new PdfName(options.selected ? options.option : "Off");
      break;
    default:
      appearance = options.appearance.ref;
  }
  return {
    Type: new PdfName("Annot"),
    Subtype: new PdfName("Widget"),
    Rect: rect,
    P: widget.page,
    // Printed with the page, which archival standards ask for.
    F: 4,
    AP: new PdfDict({ N: appearance }),
    AS: state,
    StructParent: widget.structParent,
  };
}
