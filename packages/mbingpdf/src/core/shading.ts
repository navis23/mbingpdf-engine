/**
 * Smooth shadings (ISO 32000-1, 8.7.4.5): axial and radial gradients, drawn by the viewer as
 * vectors at any resolution. A shading is painted directly inside a clip (`sh`), or used as a
 * colour through a shading pattern.
 */
import type { Color } from "./color.ts";
import { PdfDict, PdfName, type PdfObject, type PdfRef } from "./objects.ts";
import type { PdfWriter } from "./writer.ts";

/** One colour of a shading, at its place along it. */
export interface ShadingStop {
  /** Where the colour sits, in the shading's domain (0 to 1 unless `domain` says otherwise). */
  readonly offset: number;
  readonly color: Color;
}

export interface ShadingOptions {
  /** Axial: along a line. Radial: between two circles. */
  readonly kind: "axial" | "radial";
  /** Axial: `[x0, y0, x1, y1]`. Radial: `[x0, y0, r0, x1, y1, r1]`. */
  readonly coords: readonly number[];
  /**
   * The colours, in order of their offsets. Their colour spaces are brought together: gray
   * (and RGB white, black and grays) joins RGB or CMYK; one spot ink stays a spot ink; a spot
   * ink beside other colours is drawn by its process alternate; RGB beside CMYK is turned into
   * CMYK by the plain formula, as no profile is at hand.
   */
  readonly stops: readonly ShadingStop[];
  /** The values the start and end of `coords` stand for. Default `[0, 1]`. */
  readonly domain?: readonly [number, number];
  /** Carry the end colours on past each end. Default `[true, true]`. */
  readonly extend?: readonly [boolean, boolean];
}

/** A shading as written to the file. */
export interface PdfShading {
  /** The name content streams use for it. */
  readonly name: string;
  readonly ref: PdfRef;
  /** The colour space it is painted in. */
  readonly space: "gray" | "rgb" | "cmyk" | "spot";
}

/** A shading used as a colour: it lies on the page as `matrix` places it. */
export interface PdfPattern {
  readonly name: string;
  readonly ref: PdfRef;
  readonly shading: PdfShading;
}

/** A named graphics state, such as a soft mask. */
export interface PdfGraphicsState {
  readonly name: string;
  readonly ref: PdfRef;
}

type Space = PdfShading["space"];

const processOf = (color: Extract<Color, { space: "spot" }>): number[] => {
  const { c, m, y, k } = color.alternate;
  return [c * color.tint, m * color.tint, y * color.tint, k * color.tint];
};

/** The one colour space the stops can share, and each stop's components in it. */
function unify(stops: readonly ShadingStop[]): {
  space: Space;
  values: number[][];
  spot?: Extract<Color, { space: "spot" }>;
} {
  const spaces = new Set(stops.map((stop) => stop.color.space));
  const spots = new Set(
    stops.flatMap((stop) => (stop.color.space === "spot" ? [stop.color.name] : [])),
  );
  if (spaces.size === 1 && spaces.has("spot") && spots.size === 1) {
    return {
      space: "spot",
      values: stops.map((stop) => [(stop.color as Extract<Color, { space: "spot" }>).tint]),
      spot: stops[0]?.color as Extract<Color, { space: "spot" }>,
    };
  }
  // White, black and the grays between are the same in every space.
  const neutral = (color: Color): boolean =>
    color.space === "rgb" && color.r === color.g && color.g === color.b;
  const hasRgb = stops.some((stop) => stop.color.space === "rgb" && !neutral(stop.color));
  const hasCmyk = spaces.has("cmyk") || spaces.has("spot");
  const space: Space = hasCmyk ? "cmyk" : hasRgb ? "rgb" : "gray";
  const values = stops.map(({ color }): number[] => {
    switch (color.space) {
      case "gray":
        return space === "rgb"
          ? [color.gray, color.gray, color.gray]
          : space === "cmyk"
            ? [0, 0, 0, 1 - color.gray]
            : [color.gray];
      case "rgb": {
        if (space === "rgb") return [color.r, color.g, color.b];
        if (space === "gray") return [color.r];
        // Beside CMYK: the plain conversion, the same a screen preview makes the other way.
        const k = 1 - Math.max(color.r, color.g, color.b);
        if (k >= 1) return [0, 0, 0, 1];
        return [
          (1 - color.r - k) / (1 - k),
          (1 - color.g - k) / (1 - k),
          (1 - color.b - k) / (1 - k),
          k,
        ];
      }
      case "cmyk":
        return [color.c, color.m, color.y, color.k];
      default:
        return processOf(color);
    }
  });
  return { space, values };
}

/** The function from the domain to colours: straight lines from each stop to the next. */
function colorFunction(
  offsets: readonly number[],
  values: readonly number[][],
  domain: readonly [number, number],
): PdfDict {
  const segment = (from: number[], to: number[]): PdfDict =>
    new PdfDict({ FunctionType: 2, Domain: [0, 1], C0: from, C1: to, N: 1 });
  // Before the first stop and after the last, the end colours carry on.
  const at: number[] = [];
  const colors: number[][] = [];
  const first = values[0] as number[];
  const last = values.at(-1) as number[];
  if ((offsets[0] as number) > domain[0]) {
    at.push(domain[0]);
    colors.push(first);
  }
  offsets.forEach((offset, index) => {
    at.push(Math.min(domain[1], Math.max(domain[0], offset)));
    colors.push(values[index] as number[]);
  });
  if ((offsets.at(-1) as number) < domain[1]) {
    at.push(domain[1]);
    colors.push(last);
  }
  // A sudden change (two stops at one place) is a segment of no length: left out.
  const functions: PdfDict[] = [];
  const starts: number[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    if ((at[i + 1] as number) > (at[i] as number)) {
      functions.push(segment(colors[i] as number[], colors[i + 1] as number[]));
      starts.push(at[i] as number);
    }
  }
  if (functions.length === 0) {
    return new PdfDict({ FunctionType: 2, Domain: [...domain], C0: last, C1: last, N: 1 });
  }
  // The ends are padded to the domain, so a single segment spans all of it. A type 2
  // function reads its input as it is, so it stands alone only on the domain [0, 1].
  if (functions.length === 1 && domain[0] === 0 && domain[1] === 1) return functions[0] as PdfDict;
  return new PdfDict({
    FunctionType: 3,
    Domain: [...domain],
    Functions: functions,
    Bounds: starts.slice(1),
    Encode: functions.flatMap(() => [0, 1]),
  });
}

/**
 * Writes a shading dictionary. `spotSpace` gives the object of a spot ink's colour space,
 * which the document keeps one of per ink; `profiled` the profile-based space plain RGB or
 * CMYK must be read through, when the document's standard asks for one.
 */
export function writeShading(
  writer: PdfWriter,
  options: ShadingOptions,
  spotSpace: (color: Extract<Color, { space: "spot" }>) => PdfRef,
  profiled: (space: "rgb" | "cmyk") => PdfRef | undefined = () => undefined,
): { ref: PdfRef; space: Space } {
  const expected = options.kind === "axial" ? 4 : 6;
  if (options.coords.length !== expected || !options.coords.every(Number.isFinite)) {
    throw new RangeError(`A ${options.kind} shading needs ${expected} coordinates`);
  }
  if (
    options.kind === "radial" &&
    ((options.coords[2] as number) < 0 || (options.coords[5] as number) < 0)
  ) {
    throw new RangeError("A radial shading's radii cannot be negative");
  }
  if (options.stops.length === 0) throw new RangeError("A shading needs at least one colour");
  const domain = options.domain ?? [0, 1];
  if (!(domain[1] > domain[0])) throw new RangeError("A shading's domain must run upward");
  const offsets: number[] = [];
  for (const stop of options.stops) {
    if (!Number.isFinite(stop.offset)) throw new RangeError("A shading stop needs an offset");
    offsets.push(Math.max(stop.offset, offsets.at(-1) ?? Number.NEGATIVE_INFINITY));
  }
  const { space, values, spot } = unify(options.stops);
  // A shading may sit in a pattern, which has no resources to find a default colour space
  // in: where a standard wants a profile behind the colour, the profile is named here.
  const colorSpace: PdfObject =
    space === "spot"
      ? spotSpace(spot as Extract<Color, { space: "spot" }>)
      : space === "gray"
        ? new PdfName("DeviceGray")
        : (profiled(space) ?? new PdfName(space === "rgb" ? "DeviceRGB" : "DeviceCMYK"));
  const extend = options.extend ?? [true, true];
  const ref = writer.add(
    new PdfDict({
      ShadingType: options.kind === "axial" ? 2 : 3,
      ColorSpace: colorSpace,
      Coords: [...options.coords],
      Domain: [...domain],
      Function: colorFunction(offsets, values, domain),
      Extend: [...extend],
    }),
  );
  return { ref, space };
}
