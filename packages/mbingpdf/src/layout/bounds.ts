/**
 * Bounding boxes of display items: the shape of a path, or everything a list of items paints.
 * Used for the boxes of transparency groups and soft masks, and for SVG's
 * `objectBoundingBox` units.
 */
import type { DisplayItem, PathCommand } from "./display.ts";

/** `[x1, y1, x2, y2]` with x1 ≤ x2 and y1 ≤ y2. */
export type Bounds = readonly [number, number, number, number];

/** `[a, b, c, d, e, f]`: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** The matrix that undoes `m`, or undefined when it flattens everything to a line. */
export function invert(m: Matrix): Matrix | undefined {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return undefined;
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

export const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

export function union(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function intersect(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!a || !b) return undefined;
  const out: Bounds = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return out[0] <= out[2] && out[1] <= out[3] ? out : undefined;
}

/** The box around a box's four corners after a transformation. */
export function transformBounds(bounds: Bounds, m: Matrix): Bounds {
  const corners = [
    apply(m, bounds[0], bounds[1]),
    apply(m, bounds[2], bounds[1]),
    apply(m, bounds[0], bounds[3]),
    apply(m, bounds[2], bounds[3]),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Where a cubic Bézier's coordinate turns: the values of t in (0, 1) where its slope is 0. */
function extrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      roots.push((-b + root) / (2 * a), (-b - root) / (2 * a));
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
}

const bezier = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/** The exact box around a path's outline. */
export function pathBounds(commands: readonly PathCommand[]): Bounds | undefined {
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  const add = (x: number, y: number): void => {
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x);
    y2 = Math.max(y2, y);
  };
  let cx = 0;
  let cy = 0;
  for (const command of commands) {
    switch (command[0]) {
      case "M":
      case "L":
        add(command[1], command[2]);
        cx = command[1];
        cy = command[2];
        break;
      case "R":
        add(command[1], command[2]);
        add(command[1] + command[3], command[2] + command[4]);
        cx = command[1];
        cy = command[2];
        break;
      case "C": {
        const [, ax, ay, bx, by, x, y] = command;
        add(x, y);
        for (const t of extrema(cx, ax, bx, x))
          add(bezier(cx, ax, bx, x, t), bezier(cy, ay, by, y, t));
        for (const t of extrema(cy, ay, by, y))
          add(bezier(cx, ax, bx, x, t), bezier(cy, ay, by, y, t));
        cx = x;
        cy = y;
        break;
      }
      default:
        break;
    }
  }
  return x1 <= x2 ? [x1, y1, x2, y2] : undefined;
}

const rotation = (degrees: number, cx: number, cy: number): Matrix => {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
};

/**
 * The box around everything the items paint, strokes and their corners included. Generous
 * rather than tight: it is the room a group is given, and too little would cut it off.
 */
export function paintedBounds(items: readonly DisplayItem[]): Bounds | undefined {
  let out: Bounds | undefined;
  for (const item of items) {
    let box: Bounds | undefined;
    switch (item.type) {
      case "path": {
        box = pathBounds(item.commands);
        if (box && item.stroke) {
          const stroke = item.stroke;
          const corner =
            (stroke.join ?? "miter") === "miter" ? Math.max(1, stroke.miterLimit ?? 10) : 1;
          const grow = (stroke.width / 2) * corner;
          box = [box[0] - grow, box[1] - grow, box[2] + grow, box[3] + grow];
        }
        break;
      }
      case "text": {
        let advance = 0;
        for (const glyph of item.glyphs) advance += glyph.xAdvance;
        const width = (advance * item.size) / item.font.unitsPerEm;
        box = [
          item.x - item.size,
          item.y - item.size * 1.5,
          item.x + width + item.size,
          item.y + item.size,
        ];
        break;
      }
      case "image":
        box = [item.x, item.y, item.x + item.width, item.y + item.height];
        if (item.clip)
          box = intersect(box, [
            item.clip.x,
            item.clip.y,
            item.clip.x + item.clip.width,
            item.clip.y + item.clip.height,
          ]);
        break;
      case "shared":
        box = [item.x, item.y, item.x + item.width * item.scale, item.y + item.height * item.scale];
        if (item.clip)
          box = intersect(box, [
            item.clip.x,
            item.clip.y,
            item.clip.x + item.clip.width,
            item.clip.y + item.clip.height,
          ]);
        break;
      case "group": {
        box = paintedBounds(item.items);
        if (box && item.rotate)
          box = transformBounds(box, rotation(item.rotate.degrees, item.rotate.cx, item.rotate.cy));
        break;
      }
      case "tagged":
        box = paintedBounds(item.items);
        break;
      case "clip":
        box = intersect(paintedBounds(item.items), pathBounds(item.commands));
        break;
      case "mask":
        box = intersect(paintedBounds(item.items), item.region);
        break;
      default:
        break;
    }
    out = union(out, box);
  }
  return out;
}
