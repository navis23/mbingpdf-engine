/**
 * DER, the binary encoding of ASN.1 (ITU-T X.690): just enough to write a CMS signature and to
 * read the parts of a certificate that a signature refers to.
 */

export const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

function lengthBytes(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

/** A tag, its length and its content. */
export function tlv(tag: number, ...content: readonly Uint8Array[]): Uint8Array {
  const body = concat(...content);
  return concat(Uint8Array.of(tag), lengthBytes(body.length), body);
}

export const sequence = (...items: readonly Uint8Array[]): Uint8Array => tlv(0x30, ...items);

/** A SET OF, its items in the order DER asks for: by their encodings. */
export function setOf(...items: readonly Uint8Array[]): Uint8Array {
  const sorted = [...items].sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
    }
    return a.length - b.length;
  });
  return tlv(0x31, ...sorted);
}

export const octetString = (bytes: Uint8Array): Uint8Array => tlv(0x04, bytes);
export const NULL: Uint8Array = Uint8Array.of(0x05, 0x00);

/** `[n]`, constructed: an explicit tag, or an implicit one over a constructed type. */
export const context = (n: number, ...content: readonly Uint8Array[]): Uint8Array =>
  tlv(0xa0 | n, ...content);

export function integer(value: number | Uint8Array): Uint8Array {
  let bytes: number[];
  if (typeof value === "number") {
    bytes = [];
    for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
    if (bytes.length === 0) bytes = [0];
  } else {
    // Unsigned magnitude: drop leading zeros, keep one if the top bit would read as a sign.
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) start++;
    bytes = [...value.subarray(start)];
  }
  if ((bytes[0] as number) & 0x80) bytes.unshift(0);
  return tlv(0x02, Uint8Array.from(bytes));
}

export function oid(dotted: string): Uint8Array {
  const parts = dotted.split(".").map(Number);
  const bytes: number[] = [40 * (parts[0] as number) + (parts[1] as number)];
  for (const part of parts.slice(2)) {
    const chunk: number[] = [part & 0x7f];
    for (let rest = Math.floor(part / 128); rest > 0; rest = Math.floor(rest / 128)) {
      chunk.unshift(0x80 | (rest & 0x7f));
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Uint8Array.from(bytes));
}

export function oidText(content: Uint8Array): string {
  const parts = [Math.floor((content[0] as number) / 40), (content[0] as number) % 40];
  let value = 0;
  for (const byte of content.subarray(1)) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

/** One element read from DER: its tag, and where its whole encoding and its content lie. */
export interface Node {
  readonly tag: number;
  /** The whole element, tag and length included. */
  readonly bytes: Uint8Array;
  readonly content: Uint8Array;
}

/** Reads the element that starts at `at`. */
export function read(data: Uint8Array, at = 0): Node {
  const tag = data[at];
  let length = data[at + 1];
  if (tag === undefined || length === undefined) throw new Error("DER data ends too soon");
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4) throw new Error("Unsupported DER length");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + (data[at + 2 + i] as number);
    header += count;
  }
  if (at + header + length > data.length) throw new Error("DER data ends too soon");
  return {
    tag,
    bytes: data.subarray(at, at + header + length),
    content: data.subarray(at + header, at + header + length),
  };
}

/** The elements inside a constructed element. */
export function children(node: Node): Node[] {
  const out: Node[] = [];
  for (let at = 0; at < node.content.length; ) {
    const child = read(node.content, at);
    out.push(child);
    at += child.bytes.length;
  }
  return out;
}
