/**
 * The display list: what to draw on each page, with nothing left to decide. Coordinates are in
 * points from the top-left corner of the page, y growing downward. A backend (PDF, SVG) turns
 * it into output without knowing anything about layout.
 */
import type { Color, PdfImage, PositionedGlyph, StructureRole } from "../core/index.ts";
import type { TextFont } from "../text/index.ts";
import type { Matrix } from "./bounds.ts";

export type PathCommand =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  /** A closed rectangle: x, y, width, height. One command instead of five. */
  | readonly ["R", number, number, number, number]
  | readonly ["Z"];

/** One colour of a gradient, at its place along it (0 to 1). */
export interface GradientStop {
  readonly offset: number;
  readonly color: Color;
  /** 0 (clear) to 1 (solid). */
  readonly opacity: number;
}

/**
 * A smooth change of colour, as SVG and CSS draw it. Coordinates are in the gradient's own
 * space, which `matrix` places in the item's.
 */
export interface Gradient {
  readonly kind: "linear" | "radial";
  /**
   * Linear: `[x1, y1, x2, y2]`, from the first stop to the last. Radial: `[fx, fy, fr, cx, cy, r]`,
   * from the focal circle (the first stop) to the outer circle (the last).
   */
  readonly coords: readonly number[];
  readonly matrix: Matrix;
  /** At least two, in order of their offsets. */
  readonly stops: readonly GradientStop[];
  /** What lies past the ends: the end colours carried on, the gradient mirrored, or repeated. */
  readonly spread: "pad" | "reflect" | "repeat";
}

export interface StrokeStyle {
  /** The stroke's colour; with a gradient, what to show where gradients are not drawn. */
  readonly color: Color;
  /** Paint the stroke with a gradient instead of its colour. */
  readonly gradient?: Gradient;
  readonly width: number;
  readonly dash?: readonly number[];
  readonly cap?: "butt" | "round" | "square";
  readonly join?: "miter" | "round" | "bevel";
  /** How far a mitred corner may stick out, as a multiple of the width. PDF's default is 10. */
  readonly miterLimit?: number;
}

export type DisplayItem =
  | {
      readonly type: "path";
      readonly commands: readonly PathCommand[];
      readonly fill?: Color;
      /** Fill with a gradient instead (`fill` is then left out). */
      readonly gradient?: Gradient;
      /** Fill by the even-odd rule instead of non-zero winding (holes in overlapping shapes). */
      readonly evenOdd?: boolean;
      readonly stroke?: StrokeStyle;
    }
  | {
      readonly type: "text";
      /** Start of the baseline. */
      readonly x: number;
      readonly y: number;
      readonly font: TextFont;
      readonly size: number;
      readonly color: Color;
      readonly glyphs: readonly PositionedGlyph[];
      /** What the glyphs stand for. */
      readonly text: string;
      /**
       * Extra space after each glyph, in points, already part of the glyphs' advances. A
       * reader that guesses words from the gaps would split spaced-out words, so a backend
       * that can says what the spacing and the text are.
       */
      readonly letterSpacing?: number;
    }
  | {
      readonly type: "image";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly image: PdfImage;
      /** Draw only the part inside this rectangle (for images that are cropped to fit). */
      readonly clip?: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | {
      readonly type: "link";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      /** A web address, or… */
      readonly url?: string;
      /** …the name of an anchor in this document. */
      readonly target?: string;
    }
  | FieldItem
  | {
      /** A named place that links within the document point to. */
      readonly type: "anchor";
      readonly id: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      /** A heading, for the document's bookmarks. */
      readonly type: "heading";
      readonly level: number;
      readonly title: string;
      /** The anchor that marks the heading's place. */
      readonly id: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      /** Items drawn together with an opacity, a rotation, or both. */
      readonly type: "group";
      readonly opacity?: number;
      /** Clockwise rotation in degrees about `(cx, cy)`. */
      readonly rotate?: { readonly degrees: number; readonly cx: number; readonly cy: number };
      /**
       * Composite the items into one picture first and fade that, as SVG and CSS opacity do:
       * where children overlap, the lower one does not show through. Without it, each item is
       * faded on its own.
       */
      readonly isolated?: boolean;
      readonly items: readonly DisplayItem[];
    }
  | SharedItem
  | {
      /** Items drawn only inside a shape. */
      readonly type: "clip";
      readonly commands: readonly PathCommand[];
      readonly evenOdd?: boolean;
      readonly items: readonly DisplayItem[];
    }
  | {
      /**
       * Items seen through a mask: where the mask is white (`luminance`) or solid (`alpha`) they
       * show, where it is black or clear they do not, and in between they are faded. Nothing
       * shows outside `region`, `[x1, y1, x2, y2]`.
       */
      readonly type: "mask";
      readonly mode: "luminance" | "alpha";
      readonly region: readonly [number, number, number, number];
      readonly mask: readonly DisplayItem[];
      readonly items: readonly DisplayItem[];
    }
  | {
      /** Items that make up (part of) one element of the document's logical structure. */
      readonly type: "tagged";
      readonly tag: StructureTag;
      readonly items: readonly DisplayItem[];
    };

/** A form field: what kind it is, and everything about it but its place. */
export type FieldInfo = {
  readonly name: string;
  /** What the field asks for, in words. */
  readonly label?: string;
  readonly readOnly?: boolean;
  readonly required?: boolean;
} & (
  | {
      readonly kind: "text";
      readonly value: string;
      readonly multiline: boolean;
      readonly maxLength?: number;
      readonly comb?: boolean;
      readonly font: TextFont;
      readonly size: number;
      readonly color: Color;
      readonly align: "left" | "center" | "right";
    }
  | { readonly kind: "checkbox"; readonly checked: boolean; readonly exportValue?: string }
  | { readonly kind: "radio"; readonly option: string; readonly checked: boolean }
  | {
      readonly kind: "select";
      readonly options: readonly { readonly value: string; readonly label?: string }[];
      readonly value?: string;
      readonly editable: boolean;
      readonly font: TextFont;
      readonly size: number;
      readonly color: Color;
      readonly align: "left" | "center" | "right";
    }
  | { readonly kind: "signature" }
);

/**
 * A form field the reader fills in. Its frame is drawn on the page like any box; `items` is
 * what the field itself shows: the value of a text field or list, or the mark of a check box
 * or radio button (shown only when it is ticked).
 */
export interface FieldItem {
  readonly type: "field";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly field: FieldInfo;
  readonly items: readonly DisplayItem[];
}

/**
 * What a piece of a tagged document is: a paragraph, a table cell, a figure. Or, with the
 * role `"Artifact"`, that it is page furniture and no part of the text.
 */
export interface StructureTag {
  readonly role: StructureRole | "Artifact";
  /**
   * Identifies the element. An element that runs over several pages yields several tagged
   * items with the same key, all but the first marked `continued`.
   */
  readonly key?: object;
  readonly continued?: boolean;
  /** A description, for figures. */
  readonly alt?: string;
  /** For header cells. */
  readonly scope?: "Column" | "Row";
  readonly colSpan?: number;
  /** For artifacts: a running head or foot. */
  readonly furniture?: "Header" | "Footer";
}

/**
 * Artwork that may appear many times in a document, such as a logo on every page. Its items
 * are in the artwork's own coordinates, within `width` × `height`; it is drawn with its
 * top-left corner at `(x, y)`, scaled by `scale`, and cut off at its edges.
 *
 * A backend may store the artwork once and refer to it at each place. Two shared items are
 * the same artwork when they have the very same `items` array.
 */
export interface SharedItem {
  readonly type: "shared";
  readonly items: readonly DisplayItem[];
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  /** Draw only the part inside this rectangle of the page (for artwork that covers a box). */
  readonly clip?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface DisplayPage {
  /** The finished (trimmed) size of the page. Coordinates are measured from its corner. */
  readonly width: number;
  readonly height: number;
  readonly items: readonly DisplayItem[];
  /** How far artwork may extend past each edge; items may have coordinates in that band. */
  readonly bleed?: number;
  readonly marks?: { readonly crop: boolean; readonly registration: boolean };
}
