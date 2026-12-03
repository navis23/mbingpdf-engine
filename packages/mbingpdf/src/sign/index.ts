/**
 * `mbingpdf/sign` — digital signatures. A file rendered with room for a signature
 * (`render(document, { signature: { … } })`) is signed here, as a PAdES baseline signature
 * (ETSI EN 319 142-1, a CAdES detached CMS over the whole file but the signature itself).
 *
 * Uses the platform's Web Crypto, so it runs wherever the library does. The private key never
 * has to be in the same place: a signer is anything that can sign bytes, such as a signing
 * service or a hardware token.
 */
import { SIGNATURE_RANGE_PLACEHOLDER } from "../core/signature.ts";
import {
  children,
  concat,
  context,
  integer,
  type Node,
  NULL,
  octetString,
  oid,
  oidText,
  read,
  sequence,
  setOf,
  tlv,
} from "./der.ts";

export type SignatureHash = "SHA-256" | "SHA-384" | "SHA-512";

/** What signs a file: its certificates, and a way to sign with the key that goes with them. */
export interface PdfSigner {
  /** DER certificates: the signer's own first, then those that issued it, if any. */
  readonly certificates: readonly Uint8Array[];
  /**
   * Signs `data` (the signature's signed attributes) with the private key, hashing it with
   * `hash` first, as Web Crypto's `sign` does: RSA PKCS #1 v1.5, or ECDSA. An ECDSA signature
   * may be given raw (r ‖ s, as Web Crypto gives it) or as DER.
   */
  sign(data: Uint8Array, hash: SignatureHash): Promise<Uint8Array>;
  /** Default `"SHA-256"`. */
  readonly hash?: SignatureHash;
  /**
   * A trusted time for the signature (PAdES B-T): given the signature's value, returns an
   * RFC 3161 timestamp token for it, as `timestampFrom(url)` does.
   */
  timestamp?(signature: Uint8Array): Promise<Uint8Array>;
}

const OID = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  timestampToken: "1.2.840.113549.1.9.16.2.14",
  rsa: "1.2.840.113549.1.1.1",
  ec: "1.2.840.10045.2.1",
} as const;

const DIGEST_OID: Record<SignatureHash, string> = {
  "SHA-256": "2.16.840.1.101.3.4.2.1",
  "SHA-384": "2.16.840.1.101.3.4.2.2",
  "SHA-512": "2.16.840.1.101.3.4.2.3",
};
const RSA_OID: Record<SignatureHash, string> = {
  "SHA-256": "1.2.840.113549.1.1.11",
  "SHA-384": "1.2.840.113549.1.1.12",
  "SHA-512": "1.2.840.113549.1.1.13",
};
const ECDSA_OID: Record<SignatureHash, string> = {
  "SHA-256": "1.2.840.10045.4.3.2",
  "SHA-384": "1.2.840.10045.4.3.3",
  "SHA-512": "1.2.840.10045.4.3.4",
};
const CURVES: Record<string, { name: string; size: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", size: 48 },
  "1.3.132.0.35": { name: "P-521", size: 66 },
};

/** What a signature needs to know of a certificate. */
interface CertificateFacts {
  readonly issuer: Uint8Array;
  readonly serial: Uint8Array;
  readonly key: { kind: "rsa" } | { kind: "ec"; curve: string; size: number };
}

function certificateFacts(der: Uint8Array): CertificateFacts {
  try {
    const [tbs] = children(read(der));
    const fields = children(tbs as Node);
    // The version is an explicit [0] at the start, when it is there.
    const at = fields[0]?.tag === 0xa0 ? 1 : 0;
    const serial = fields[at] as Node;
    const issuer = fields[at + 2] as Node;
    const spki = fields[at + 5] as Node;
    const [algorithm] = children(spki);
    const [keyOid, parameters] = children(algorithm as Node);
    const kind = oidText((keyOid as Node).content);
    if (kind === OID.rsa)
      return { issuer: issuer.bytes, serial: serial.bytes, key: { kind: "rsa" } };
    if (kind === OID.ec) {
      const curve = CURVES[oidText((parameters as Node).content)];
      if (!curve) throw new Error("its elliptic curve is not P-256, P-384 or P-521");
      return {
        issuer: issuer.bytes,
        serial: serial.bytes,
        key: { kind: "ec", curve: curve.name, size: curve.size },
      };
    }
    throw new Error("its key is neither RSA nor elliptic-curve");
  } catch (error) {
    throw new Error(`The signing certificate cannot be used: ${(error as Error).message}`);
  }
}

const digest = async (hash: SignatureHash, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest(hash, data as BufferSource));

/** An ECDSA signature as DER, from the raw r ‖ s that Web Crypto gives. */
function ecdsaDer(signature: Uint8Array, size: number): Uint8Array {
  if (signature.length !== size * 2) return signature;
  return sequence(integer(signature.subarray(0, size)), integer(signature.subarray(size)));
}

const algorithm = (dotted: string, parameters?: Uint8Array): Uint8Array =>
  parameters ? sequence(oid(dotted), parameters) : sequence(oid(dotted));
const attribute = (dotted: string, value: Uint8Array): Uint8Array =>
  sequence(oid(dotted), setOf(value));

/** The CMS SignedData of a PAdES baseline signature over a file's digest. */
async function signedData(signer: PdfSigner, fileDigest: Uint8Array): Promise<Uint8Array> {
  const hash = signer.hash ?? "SHA-256";
  const [own, ...chain] = signer.certificates;
  if (!own) throw new Error("A signer needs its certificate");
  const facts = certificateFacts(own);
  const digestAlgorithm = algorithm(DIGEST_OID[hash]);
  // PAdES asks that the certificate be named among what is signed (ESS signing-certificate-v2),
  // and that the time be the file's /M rather than a signing-time attribute.
  const certId = sequence(
    ...(hash === "SHA-256" ? [] : [digestAlgorithm]),
    octetString(await digest(hash, own)),
    sequence(sequence(tlv(0xa4, facts.issuer)), facts.serial),
  );
  const attributes = [
    attribute(OID.contentType, oid(OID.data)),
    attribute(OID.messageDigest, octetString(fileDigest)),
    attribute(OID.signingCertificateV2, sequence(sequence(certId))),
  ];
  // Signed as a SET; carried as [0].
  const signedSet = setOf(...attributes);
  let value = await signer.sign(signedSet, hash);
  if (facts.key.kind === "ec") value = ecdsaDer(value, facts.key.size);
  const signatureAlgorithm =
    facts.key.kind === "rsa" ? algorithm(RSA_OID[hash], NULL) : algorithm(ECDSA_OID[hash]);
  const unsigned = signer.timestamp
    ? [context(1, attribute(OID.timestampToken, await signer.timestamp(value)))]
    : [];
  const signerInfo = sequence(
    integer(1),
    sequence(facts.issuer, facts.serial),
    digestAlgorithm,
    tlv(0xa0, ...children(read(signedSet)).map((node) => node.bytes)),
    signatureAlgorithm,
    octetString(value),
    ...unsigned,
  );
  return sequence(
    oid(OID.signedData),
    context(
      0,
      sequence(
        integer(1),
        setOf(digestAlgorithm),
        sequence(oid(OID.data)),
        context(0, own, ...chain),
        setOf(signerInfo),
      ),
    ),
  );
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

function indexOf(data: Uint8Array, pattern: Uint8Array, from = 0): number {
  const first = pattern[0];
  outer: for (
    let i = data.indexOf(first as number, from);
    i !== -1;
    i = data.indexOf(first as number, i + 1)
  ) {
    if (i + pattern.length > data.length) return -1;
    for (let j = 1; j < pattern.length; j++) if (data[i + j] !== pattern[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Signs a file that was rendered with room for a signature. Returns the signed file; the
 * bytes passed in are left as they are.
 *
 * ```ts
 * const pdf = await render(document, { signature: { field: "approval", reason: "Disetujui" } });
 * const signed = await signPdf(pdf, await createSigner({ key, certificates }));
 * ```
 */
export async function signPdf(pdf: Uint8Array, signer: PdfSigner): Promise<Uint8Array> {
  const placeholder = ascii(`${SIGNATURE_RANGE_PLACEHOLDER}/Contents<`);
  const at = indexOf(pdf, placeholder);
  if (at === -1) {
    throw new Error(
      "This file has no room for a signature, or is signed already: render it with the `signature` option",
    );
  }
  if (indexOf(pdf, placeholder, at + 1) !== -1)
    throw new Error("This file has room for two signatures");
  const open = at + placeholder.length - 1;
  const close = pdf.indexOf(0x3e, open);
  if (close === -1) throw new Error("The signature's placeholder is cut short");
  const end = close + 1;
  const room = (close - open - 1) / 2;

  const out = pdf.slice();
  const ranges = `/ByteRange[0 ${open} ${end} ${pdf.length - end}]`;
  out.set(ascii(ranges.padEnd(SIGNATURE_RANGE_PLACEHOLDER.length, " ")), at);
  const covered = concat(out.subarray(0, open), out.subarray(end));
  const cms = await signedData(signer, await digest(signer.hash ?? "SHA-256", covered));
  if (cms.length > room) {
    throw new Error(
      `The signature takes ${cms.length} bytes and the file keeps room for ${room}: render it with a larger signature.size`,
    );
  }
  const hex = ascii(Array.from(cms, (byte) => byte.toString(16).padStart(2, "0")).join(""));
  out.set(hex, open + 1);
  return out;
}

/** The DER blocks of a PEM text, by their labels. */
function pemBlocks(text: string): { label: string; der: Uint8Array }[] {
  const blocks: { label: string; der: Uint8Array }[] = [];
  const pattern = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const binary = atob((match[2] as string).replace(/\s+/g, ""));
    blocks.push({
      label: match[1] as string,
      der: Uint8Array.from(binary, (c) => c.charCodeAt(0)),
    });
  }
  return blocks;
}

export interface SignerOptions {
  /**
   * The private key: a Web Crypto key made for signing, or PEM text (`PRIVATE KEY`, `RSA PRIVATE
   * KEY` or `EC PRIVATE KEY`, not encrypted), or PKCS #8 DER bytes.
   */
  key: CryptoKey | string | Uint8Array;
  /** The certificates, signer's first: PEM text with one or more, or DER bytes. */
  certificates: string | readonly Uint8Array[];
  /** Default `"SHA-256"`. */
  hash?: SignatureHash;
  /** A trusted time for the signature: see `timestampFrom`. */
  timestamp?: PdfSigner["timestamp"];
}

/** A signer from a key and certificate held here. */
export async function createSigner(options: SignerOptions): Promise<PdfSigner> {
  const certificates =
    typeof options.certificates === "string"
      ? pemBlocks(options.certificates)
          .filter((block) => block.label === "CERTIFICATE")
          .map((block) => block.der)
      : [...options.certificates];
  const own = certificates[0];
  if (!own) throw new Error("No certificate found: give the signer's certificate");
  const facts = certificateFacts(own);
  const hash = options.hash ?? "SHA-256";
  const params =
    facts.key.kind === "rsa"
      ? { name: "RSASSA-PKCS1-v1_5", hash }
      : { name: "ECDSA", namedCurve: facts.key.curve };
  let key: CryptoKey;
  if (typeof options.key === "string" || options.key instanceof Uint8Array) {
    let der: Uint8Array;
    if (typeof options.key === "string") {
      const block = pemBlocks(options.key).find((b) => b.label.endsWith("PRIVATE KEY"));
      if (!block) throw new Error("No private key found in the PEM text");
      if (block.label === "ENCRYPTED PRIVATE KEY") {
        throw new Error("The private key is encrypted: decrypt it first (openssl pkcs8 -nocrypt)");
      }
      der =
        block.label === "RSA PRIVATE KEY"
          ? sequence(integer(0), algorithm(OID.rsa, NULL), octetString(block.der))
          : block.label === "EC PRIVATE KEY"
            ? ecPkcs8(block.der)
            : block.der;
    } else der = options.key;
    key = await crypto.subtle.importKey("pkcs8", der as BufferSource, params, false, ["sign"]);
  } else {
    key = options.key;
    // An RSA key is made for one hash; a signature with another would not verify.
    const made = (key.algorithm as { hash?: { name: string } }).hash?.name;
    if (made !== undefined && made !== hash) {
      throw new Error(`The key was imported for ${made}, not ${hash}: pass hash: "${made}"`);
    }
  }
  const signParams =
    facts.key.kind === "rsa" ? { name: "RSASSA-PKCS1-v1_5" } : { name: "ECDSA", hash };
  return {
    certificates,
    hash,
    sign: async (data) =>
      new Uint8Array(await crypto.subtle.sign(signParams, key, data as BufferSource)),
    ...(options.timestamp ? { timestamp: options.timestamp } : {}),
  };
}

/** A SEC 1 EC key as PKCS #8, which Web Crypto reads; its curve is named inside it. */
function ecPkcs8(sec1: Uint8Array): Uint8Array {
  const parts = children(read(sec1));
  const named = parts.find((part) => part.tag === 0xa0);
  if (!named) throw new Error("The EC private key does not name its curve");
  const curve = read(named.content).bytes;
  return sequence(integer(0), sequence(oid(OID.ec), curve), octetString(sec1));
}

/**
 * Timestamps from a time-stamping authority over HTTP (RFC 3161), for `timestamp`: the
 * signature then carries a time the authority vouches for (PAdES B-T).
 */
export function timestampFrom(
  url: string,
  options: { hash?: SignatureHash; headers?: Record<string, string> } = {},
): (signature: Uint8Array) => Promise<Uint8Array> {
  const hash = options.hash ?? "SHA-256";
  return async (signature) => {
    const request = sequence(
      integer(1),
      sequence(algorithm(DIGEST_OID[hash]), octetString(await digest(hash, signature))),
      // certReq: ask for the authority's certificate in the token.
      Uint8Array.of(0x01, 0x01, 0xff),
    );
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/timestamp-query", ...options.headers },
      body: request as BufferSource,
    });
    if (!response.ok) throw new Error(`The time-stamping authority answered ${response.status}`);
    return timestampToken(new Uint8Array(await response.arrayBuffer()));
  };
}

/** The token in a time-stamping authority's answer, or the reason it refused. */
export function timestampToken(answer: Uint8Array): Uint8Array {
  const [status, token] = children(read(answer));
  const [code] = children(status as Node);
  const value = (code as Node).content[0];
  // 0: granted; 1: granted with changes.
  if ((value !== 0 && value !== 1) || !token) {
    throw new Error(`The time-stamping authority refused the request (status ${value})`);
  }
  return token.bytes;
}
