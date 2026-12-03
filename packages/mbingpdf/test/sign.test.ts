/**
 * Digital signatures: a file rendered with room for one, signed with `signPdf`, and checked by
 * tools that are not ours (poppler's pdfsig, OpenSSL's CMS verifier, veraPDF).
 *
 * Keys and certificates are made with OpenSSL when the tests run, so none is kept in the
 * repository.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Document, Font, Page, render, SignatureField, Stack, Text } from "../src/index.ts";
import { createSigner, type PdfSigner, signPdf, timestampFrom } from "../src/sign/index.ts";
import { readFont } from "./harness/env.ts";
import { validate, veraPdf } from "./harness/verapdf.ts";

const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
const hasPdfsig = spawnSync("pdfsig", ["-v"]).status === 0;
const inter = new Font(readFont("Inter-Variable"));
const latin1 = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);

let dir = "";
const file = (name: string): string => readFileSync(join(dir, name), "utf8");
const openssl = (...args: string[]): void => {
  const result = spawnSync("openssl", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
};

/** A contract with a place to sign. */
const contract = (props: object = {}) =>
  Document(
    { font: inter, title: "Perjanjian sewa", lang: "id", ...props },
    Page(
      Stack(
        { gap: 12 },
        Text("Penyewa setuju dengan syarat dan ketentuan."),
        SignatureField({ name: "approval", label: "Tanda tangan penyewa", width: 200, height: 60 }),
      ),
    ),
  );

/** The signature's byte ranges and its CMS, from a signed file. */
function parts(pdf: Uint8Array): { ranges: number[]; covered: Uint8Array; cms: Uint8Array } {
  const text = latin1(pdf);
  const match = /\/ByteRange\[0 (\d+) (\d+) (\d+)\]/.exec(text);
  if (!match) throw new Error("no byte ranges");
  const [a, b, c] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const hex = text.slice(a + 1, b - 1).replace(/(00)+$/, "");
  return {
    ranges: [0, a, b, c],
    covered: new Uint8Array([...pdf.subarray(0, a), ...pdf.subarray(b, b + c)]),
    cms: Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)),
  };
}

/** OpenSSL's verdict on the CMS: does it sign exactly the covered bytes? */
function opensslVerify(pdf: Uint8Array): string {
  const { covered, cms } = parts(pdf);
  writeFileSync(join(dir, "covered.bin"), covered);
  writeFileSync(join(dir, "sig.der"), cms);
  const result = spawnSync(
    "openssl",
    [
      "cms",
      "-verify",
      "-binary",
      "-inform",
      "DER",
      "-in",
      "sig.der",
      "-content",
      "covered.bin",
      "-noverify",
      "-out",
      "/dev/null",
    ],
    { cwd: dir, encoding: "utf8" },
  );
  return (result.stdout + result.stderr).trim();
}

function pdfsig(pdf: Uint8Array): string {
  writeFileSync(join(dir, "signed.pdf"), pdf);
  return spawnSync("pdfsig", [join(dir, "signed.pdf")], { encoding: "utf8" }).stdout;
}

describe.skipIf(!hasOpenssl)("digital signatures", () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "mbingpdf-sign-"));
    const subject = (cn: string) => ["-subj", `/CN=${cn}/O=PT Contoh Sejahtera`];
    openssl(
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "rsa.key",
      "-out",
      "rsa.crt",
      "-days",
      "30",
      ...subject("Rina Rahayu"),
    );
    // A traditional RSA key file (PKCS #1), as older tools write it.
    openssl("rsa", "-in", "rsa.key", "-traditional", "-out", "rsa-pkcs1.key");
    openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      "ec.key",
      "-out",
      "ec.crt",
      "-days",
      "30",
      ...subject("Budi"),
    );
    openssl("ec", "-in", "ec.key", "-out", "ec-sec1.key");
    openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-384",
      "-nodes",
      "-keyout",
      "p384.key",
      "-out",
      "p384.crt",
      "-days",
      "30",
      ...subject("Sari"),
    );
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const rsaSigner = (): Promise<PdfSigner> =>
    createSigner({ key: file("rsa.key"), certificates: file("rsa.crt") });

  test("a signature field signed with RSA: valid in pdfsig and OpenSSL, the whole file covered", async () => {
    const pdf = await render(contract(), {
      compress: false,
      signature: {
        field: "approval",
        reason: "Disetujui",
        location: "Bandung",
        name: "Rina Rahayu",
      },
    });
    const signed = await signPdf(pdf, await rsaSigner());
    expect(signed.length).toBe(pdf.length);
    const { ranges } = parts(signed);
    // From the first byte to the last, but for the signature itself.
    expect((ranges[2] as number) + (ranges[3] as number)).toBe(signed.length);
    expect(opensslVerify(signed)).toContain("Verification successful");
    const text = latin1(signed);
    expect(text).toContain("/SubFilter/ETSI.CAdES.detached");
    expect(text).toContain("/SigFlags 3");
    if (hasPdfsig) {
      const report = pdfsig(signed);
      expect(report).toContain("Signature Field Name: approval");
      expect(report).toContain("Signer Certificate Common Name: Rina Rahayu");
      expect(report).toContain("Signature Type: ETSI.CAdES.detached");
      expect(report).toContain("Total document signed");
      expect(report).toContain("Signature Validation: Signature is Valid.");
    }
    // Signing again gives the same bytes: RSA PKCS #1 v1.5 has no randomness.
    expect(await signPdf(pdf, await rsaSigner())).toEqual(signed);
  });

  test("invisible signatures with elliptic-curve keys, and keys in older formats", async () => {
    const cases = [
      { key: "ec-sec1.key", cert: "ec.crt", hash: undefined },
      { key: "ec.key", cert: "ec.crt", hash: "SHA-512" as const },
      { key: "p384.key", cert: "p384.crt", hash: "SHA-384" as const },
      { key: "rsa-pkcs1.key", cert: "rsa.crt", hash: "SHA-384" as const },
    ];
    for (const { key, cert, hash } of cases) {
      const pdf = await render(contract(), { signature: { reason: "Arsip" } });
      const signer = await createSigner({
        key: file(key),
        certificates: file(cert),
        ...(hash ? { hash } : {}),
      });
      const signed = await signPdf(pdf, signer);
      expect(opensslVerify(signed), `${key} ${hash}`).toContain("Verification successful");
      if (hasPdfsig) {
        const report = pdfsig(signed);
        expect(report).toContain("Signature Field Name: Signature");
        expect(report).toContain("Signature Validation: Signature is Valid.");
      }
    }
  });

  test("a signer of one's own: a signing service gets the bytes to sign", async () => {
    const der = Uint8Array.from(atob(file("rsa.key").replace(/-----[^-]+-----|\s/g, "")), (c) =>
      c.charCodeAt(0),
    );
    const key = await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const certificate = Uint8Array.from(
      atob(file("rsa.crt").replace(/-----[^-]+-----|\s/g, "")),
      (c) => c.charCodeAt(0),
    );
    const asked: number[] = [];
    const service: PdfSigner = {
      certificates: [certificate],
      async sign(data, hash) {
        asked.push(data.length);
        expect(hash).toBe("SHA-256");
        return new Uint8Array(
          await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, data as BufferSource),
        );
      },
    };
    const signed = await signPdf(await render(contract(), { signature: {} }), service);
    expect(asked).toHaveLength(1);
    expect(opensslVerify(signed)).toContain("Verification successful");
    // A Web Crypto key works through createSigner too.
    const again = await signPdf(
      await render(contract(), { signature: {} }),
      await createSigner({ key, certificates: [certificate] }),
    );
    expect(opensslVerify(again)).toContain("Verification successful");
  });

  test("a trusted time from a time-stamping authority (RFC 3161)", async () => {
    // A small authority of our own: OpenSSL answers the queries the library sends.
    writeFileSync(
      join(dir, "tsa.cnf"),
      [
        "[ req ]",
        "distinguished_name = dn",
        "[ dn ]",
        "[ ext ]",
        "extendedKeyUsage = critical, timeStamping",
        "[ tsa ]",
        "default_tsa = tsa_config",
        "[ tsa_config ]",
        "serial = ./serial",
        "signer_cert = ./tsa.crt",
        "signer_key = ./tsa.key",
        "signer_digest = sha256",
        "default_policy = 1.2.3.4.1",
        "digests = sha256, sha384, sha512",
        "ess_cert_id_alg = sha256",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "serial"), "01\n");
    openssl(
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "tsa.key",
      "-out",
      "tsa.crt",
      "-days",
      "30",
      "-subj",
      "/CN=Test TSA",
      "-config",
      "tsa.cnf",
      "-extensions",
      "ext",
    );
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        writeFileSync(join(dir, "query.tsq"), Buffer.concat(chunks));
        openssl(
          "ts",
          "-reply",
          "-config",
          "tsa.cnf",
          "-queryfile",
          "query.tsq",
          "-out",
          "reply.tsr",
        );
        response.writeHead(200, { "Content-Type": "application/timestamp-reply" });
        response.end(readFileSync(join(dir, "reply.tsr")));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const signer = await createSigner({
        key: file("rsa.key"),
        certificates: file("rsa.crt"),
        timestamp: timestampFrom(`http://127.0.0.1:${port}/`),
      });
      const signed = await signPdf(
        await render(contract(), { signature: { field: "approval", size: 24000 } }),
        signer,
      );
      expect(opensslVerify(signed)).toContain("Verification successful");
      writeFileSync(join(dir, "sig.der"), parts(signed).cms);
      const printed = spawnSync(
        "openssl",
        ["cms", "-cmsout", "-print", "-inform", "DER", "-in", "sig.der"],
        {
          cwd: dir,
          encoding: "utf8",
        },
      ).stdout;
      expect(printed).toContain("id-smime-aa-timeStampToken");
    } finally {
      server.close();
    }
  });

  test("what cannot be signed is said", async () => {
    const signer = await rsaSigner();
    await expect(signPdf(await render(contract()), signer)).rejects.toThrow(
      /no room for a signature/,
    );
    const pdf = await render(contract(), { signature: { field: "approval" } });
    // Signed once, the placeholder is gone.
    await expect(signPdf(await signPdf(pdf, signer), signer)).rejects.toThrow(/signed already/);
    await expect(
      signPdf(await render(contract(), { signature: { size: 1024 } }), signer),
    ).rejects.toThrow(/larger signature.size/);
    await expect(render(contract(), { signature: { field: "nowhere" } })).rejects.toThrow(
      'There is no signature field "nowhere" to sign',
    );
    await expect(
      render(contract(), { signature: {}, encryption: { userPassword: "x" } }),
    ).rejects.toThrow(/cannot be encrypted/);
    await expect(createSigner({ key: file("rsa.key"), certificates: "" })).rejects.toThrow(
      /No certificate/,
    );
  });

  test.skipIf(!veraPdf)(
    "a signed file is still PDF/A-2b, PDF/A-2a and PDF/UA-1",
    async () => {
      const signer = await rsaSigner();
      const files = {
        a2b: await signPdf(
          await render(contract(), { conformance: "PDF/A-2b", signature: { field: "approval" } }),
          signer,
        ),
        a2a: await signPdf(
          await render(contract(), { conformance: "PDF/A-2a", signature: { reason: "Arsip" } }),
          signer,
        ),
      };
      expect(await validate(files, "auto")).toEqual({ a2b: "2b: ok", a2a: "2a: ok" });
      const ua = await signPdf(
        await render(contract(), { conformance: "PDF/UA-1", signature: {} }),
        signer,
      );
      expect(await validate({ ua }, "ua1")).toEqual({ ua: "ua1: ok" });
    },
    180_000,
  );
});
