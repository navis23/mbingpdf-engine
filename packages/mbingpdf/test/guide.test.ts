/**
 * The code samples of docs/guide/quick-start.md, as running code. If one of these has to
 * change, the guide has to change with it.
 */

import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, test } from "vitest";
import {
  BarChart,
  Barcode,
  Box,
  Canvas,
  Cell,
  Checkbox,
  cmyk,
  Document,
  defineTheme,
  Font,
  Heading,
  hyphenateIndonesian,
  Image,
  inspect,
  LineChart,
  Link,
  List,
  loadFont,
  mm,
  Page,
  PageBreak,
  PieChart,
  QrCode,
  Radio,
  Row,
  render,
  Select,
  SignatureField,
  Spacer,
  Span,
  Stack,
  StandardFonts,
  Svg,
  Table,
  TableOfContents,
  Text,
  TextField,
} from "../src/index.ts";
import { renderSvg } from "../src/svg/index.ts";
import { env, readFont } from "./harness/env.ts";
import { extractText, structureOutline } from "./harness/render.ts";

const inter = new Font(readFont("Inter-Variable"));

describe("quick start guide", () => {
  test("a first document", async () => {
    const pdf = await render(
      Document(
        { title: "Hello" },
        Page({ size: "A4" }, Text({ size: 24 }, "Hello, world"), Text("This is a PDF.")),
      ),
    );
    expect(pdf).toBeInstanceOf(Uint8Array);
    expect(await extractText(pdf)).toEqual([["Hello, world", "This is a PDF."]]);
    const paid = false;
    const items = ["a", "b"];
    expect(
      (
        await extractText(
          await render(
            Document(
              Page(
                paid && Text("Paid"),
                items.map((item) => Text(item)),
              ),
            ),
          ),
        )
      )[0],
    ).toEqual(["a", "b"]);
  });

  test("laying things out", async () => {
    const document = Document(
      Page(
        Row(
          { gap: 12, align: "center" },
          Text({ size: 18 }, "PT Contoh Sejahtera"),
          Spacer(),
          Stack({ align: "end" }, Text("Invoice"), Text({ color: "#6B7280" }, "INV-0042")),
        ),
        Box(
          {
            background: "#EEF2FF",
            padding: 8,
            radius: 4,
            border: { width: 0.5, color: "#6366F1" },
          },
          Text("A note in a box."),
        ),
        Box({ width: "50%", margin: mm(20) }, Text("half")),
      ),
    );
    expect((await extractText(await render(document)))[0]).toContain("A note in a box.");
  });

  test("text", async () => {
    const runner = { name: "Bartholomew Maximilian Wolfeschlegelstein" };
    const longParagraph =
      "Dengan ini menerangkan bahwa pembayaran telah diterima sepenuhnya. ".repeat(6);
    const document = Document(
      Page(
        Text(
          "Plain, with ",
          Span({ color: "#B91C1C" }, "a red word"),
          " and ",
          Link({ href: "https://example.com" }, "a link"),
          ".",
        ),
        Text({ align: "justify", hyphenate: hyphenateIndonesian }, longParagraph),
        Text({ size: 60, fit: true }, runner.name),
        Text("first line\nsecond line"),
      ),
    );
    const text = (await extractText(await render(document)))[0] ?? [];
    expect(text).toContain(runner.name);
    expect(text).toContain("second line");
  });

  test("fonts", async () => {
    const woff2Bytes = new Uint8Array(
      readFileSync(new URL("./fonts/BarlowCondensed-Regular.woff2", import.meta.url)),
    );
    const brand = await loadFont(woff2Bytes);
    const document = Document(
      { font: inter, size: 10 },
      Page(
        Text({ font: inter.instance("Bold") }, "A style cut from a variable font"),
        Text({ font: brand }, "From a WOFF2 file"),
        Text({ font: [inter, StandardFonts.ZapfDingbats] }, "Paid ✔"),
      ),
    );
    const warnings: string[] = [];
    await render(document, { onWarning: (warning) => warnings.push(warning.message) });
    expect(warnings).toEqual([]);
  });

  test("images, vector art and QR codes; tables and lists", async () => {
    const items = [{ name: "Bus", quantity: 1, total: 3_500_000 }];
    const money = (value: number): string => `Rp ${value}`;
    const total = 3_500_000;
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const document = Document(
      Page(
        Image({ src: env.photo, width: mm(40) }),
        Svg({ src: svgMarkup, width: 120 }),
        QrCode({ value: "https://example.com/t/0421", size: mm(25) }),
        Table({
          columns: [{ width: "1fr" }, { width: 50, align: "end" }, { width: 90, align: "end" }],
          header: ["Description", "Qty", "Amount"],
          rows: items.map((item) => [item.name, item.quantity, money(item.total)]),
          footer: [[Cell({ colSpan: 2, align: "end" }, "Total"), money(total)]],
          headerStyle: { background: "#F3F4F6" },
        }),
        List({ marker: "decimal" }, "First", "Second", "Third"),
      ),
    );
    const text = (await extractText(await render(document)))[0] ?? [];
    expect(text).toEqual(
      expect.arrayContaining(["Description", "Bus", "Total", "Rp 3500000", "3. Third"]),
    );
  });

  test("barcodes and charts", async () => {
    const months = ["Jan", "Feb", "Mar"];
    const lastYear = [3, 4, 5];
    const thisYear = [4, 6, 9];
    const document = Document(
      { font: inter },
      Page(
        Barcode({ value: "BIB-0421" }),
        Barcode({ type: "ean13", value: "899123456789" }),
        BarChart({ labels: ["Jan", "Feb", "Mar"], values: [12, 19, 7], title: "Pesanan" }),
        LineChart({
          labels: months,
          series: [
            { name: "2025", values: lastYear },
            { name: "2026", values: thisYear },
          ],
          format: (value) => `Rp ${value} jt`,
        }),
        PieChart({
          data: [
            { label: "Bus", value: 45 },
            { label: "Minibus", value: 25 },
          ],
          donut: true,
        }),
        Canvas({
          width: 100,
          height: 20,
          draw: (g) => {
            g.text("label", 50, 10, { align: "center" });
            expect(g.measureText("label")).toBeGreaterThan(10);
          },
        }),
      ),
    );
    const text = (await extractText(await render(document)))[0] ?? [];
    expect(text).toEqual(
      expect.arrayContaining(["BIB-0421", "8991234567891", "Pesanan", "Rp 10 jt", "64%", "label"]),
    );
  });

  test("pages, breaks, headings and a table of contents", async () => {
    const content = [
      Heading({ level: 2 }, "Title"),
      Text("body"),
      PageBreak(),
      Text({ break: "before" }, "second page"),
    ];
    const document = Document(
      Page(
        {
          size: "A4",
          orientation: "landscape",
          margin: mm(20),
          gap: 10,
          header: Text("Annual report"),
          footer: ({ page, pages }) => Text({ align: "center" }, `Page ${page} of ${pages}`),
        },
        TableOfContents(),
        Stack({ keepTogether: true }, Text("kept")),
        Text({ keepWithNext: true, orphans: 3, widows: 3 }, "with next"),
        ...content,
      ),
    );
    const pages = await extractText(await render(document));
    // A page break followed by `break: "before"` is one break, not a blank page.
    expect(pages).toHaveLength(2);
    expect(pages[1]?.at(-1)).toBe("Page 2 of 2");
  });

  test("a theme", () => {
    const theme = defineTheme({
      fonts: { body: { variable: inter } },
      colors: { text: "#111827", muted: "#6B7280", brand: "#0F62FE" },
      text: {
        body: { font: "body", size: 10, leading: 14, color: "text" },
        h1: { font: "body", weight: 700, size: 22, leading: 28, color: "brand" },
        caption: { font: "body", size: 8, color: "muted" },
      },
    });
    const pages = inspect(
      Document(
        { theme },
        Page(Text({ style: "h1" }, "Invoice"), Text({ style: "caption" }, "INV-0042")),
      ),
    );
    expect(pages[0]?.boxes[0]?.children?.map((box) => box.height)).toEqual([28, 11.2]);
  });

  test("for an archive, and for screen readers", async () => {
    const photo = env.photo;
    const ornament = env.photo;
    const document = Document(
      { title: "Laporan tahunan", lang: "id", font: inter },
      Page(
        Image({ src: photo, width: mm(60), alt: "Bus pariwisata di depan kantor" }),
        Image({ src: ornament, width: mm(60), decorative: true }),
        Stack({ role: "Sect" }, Heading({ level: 2 }, "Ketentuan"), Text("…")),
      ),
    );
    const warnings: string[] = [];
    const onWarning = (warning: { message: string }): number => warnings.push(warning.message);
    const archived = await render(document, { conformance: "PDF/A-2b", onWarning });
    const both = await render(document, { conformance: ["PDF/A-2a", "PDF/UA-1"], onWarning });
    const tagged = await render(document, { tagged: true, onWarning });
    expect(warnings).toEqual([]);
    const text = (pdf: Uint8Array): string => new TextDecoder("latin1").decode(pdf);
    expect(text(archived)).toContain("<pdfaid:part>2</pdfaid:part>");
    expect(text(both)).toContain("<pdfuaid:part>1</pdfuaid:part>");
    expect((await structureOutline(tagged))[0]).toEqual([
      "Document",
      "  Figure [Bus pariwisata di depan kantor]",
      "  Sect",
      "    H2: Ketentuan",
      "    P: …",
    ]);
    expect(await structureOutline(archived)).toEqual([[]]);
  });

  test("a form to fill in", async () => {
    const form = Stack(
      { gap: 6 },
      Text("Nama penyewa"),
      TextField({ name: "renter.name", label: "Nama penyewa" }),
      TextField({ name: "renter.nik", label: "NIK", maxLength: 16, comb: true, width: 260 }),
      TextField({ name: "notes", label: "Catatan", lines: 3 }),
      Row(
        { gap: 4, align: "center" },
        Checkbox({ name: "insurance", label: "Asuransi" }),
        Text("Asuransi"),
      ),
      Row(
        { gap: 4, align: "center" },
        Radio({ name: "payment", value: "cash", label: "Tunai" }),
        Text("Tunai"),
        Radio({ name: "payment", value: "transfer", label: "Transfer", checked: true }),
        Text("Transfer"),
      ),
      Select({ name: "car", label: "Mobil", options: ["Avanza", "Xenia", "Innova"], width: 160 }),
      SignatureField({ name: "signature", label: "Tanda tangan penyewa", width: 200 }),
    );
    const document = Document({ title: "Sewa", lang: "id", font: inter }, Page(form));
    const pdf = await render(document, { conformance: "PDF/UA-1" });
    const task = getDocument({ data: pdf, verbosity: 0 });
    const doc = await task.promise;
    const names = [...((await doc.getFieldObjects()) ?? new Map()).keys()];
    await task.destroy();
    expect(names).toEqual([
      "renter",
      "renter.name",
      "renter.nik",
      "notes",
      "insurance",
      "payment",
      "car",
      "signature",
    ]);
  });

  test("a password", async () => {
    const document = Document({ font: inter }, Page(Text("rahasia perusahaan")));
    const pdf = await render(document, {
      encryption: {
        userPassword: "rahasia",
        permissions: { print: "low", copy: false },
      },
    });
    await expect(extractText(pdf)).rejects.toThrow(/password/i);
    expect(await extractText(pdf, "rahasia")).toEqual([["rahasia perusahaan"]]);
  });

  test("preview, print, and diagnostics", async () => {
    const document = Document(
      { font: inter },
      Page(
        { size: "A5", bleed: mm(3), marks: true, fill: cmyk(0.02, 0.02, 0.06, 0) },
        Text("siap cetak"),
      ),
    );
    expect(renderSvg(document)).toHaveLength(1);
    const pdf = await render(document, {
      conformance: "PDF/X-4",
      outputIntent: { profile: env.icc, identifier: "FOGRA39" },
      minImageDpi: 300,
      debug: true,
      strict: true,
      onWarning: (warning) => console.warn(warning.message, warning.path),
    });
    expect(pdf.length).toBeGreaterThan(1000);
    expect(inspect(document)[0]?.page).toBe(1);
  });
});
