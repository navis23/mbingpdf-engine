/** Interactive form fields: what the file says, and what viewers read and write back. */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, test } from "vitest";
import { PdfDocument, StandardFonts } from "../src/core/index.ts";
import {
  Absolute,
  Checkbox,
  Document,
  Font,
  inspect,
  LayoutError,
  Page,
  Radio,
  Row,
  render,
  Select,
  SignatureField,
  Stack,
  Text,
  TextField,
} from "../src/index.ts";
import { renderSvg } from "../src/svg/index.ts";
import { readFont } from "./harness/env.ts";
import { validate, veraPdf } from "./harness/verapdf.ts";

const inter = new Font(readFont("Inter-Variable"));
const latin1 = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);

/** A small rental form with every kind of field. */
const form = (font?: Font) =>
  Document(
    { title: "Formulir sewa", lang: "id", ...(font ? { font } : {}) },
    Page(
      { size: "A5", margin: 36 },
      Stack(
        { gap: 8 },
        Text("Nama"),
        TextField({ name: "renter.name", value: "Budi Santoso", label: "Nama penyewa" }),
        TextField({
          name: "renter.nik",
          value: "3171234567890001",
          maxLength: 16,
          comb: true,
          width: 260,
          label: "NIK",
          required: true,
        }),
        TextField({ name: "notes", lines: 3, label: "Catatan" }),
        Row(
          { gap: 4, align: "center" },
          Checkbox({ name: "ac", checked: true, value: "Ya", label: "AC berfungsi" }),
          Text("AC berfungsi"),
        ),
        Row(
          { gap: 4, align: "center" },
          Radio({ name: "pay", value: "cash", label: "Tunai" }),
          Text("Tunai"),
          Radio({ name: "pay", value: "transfer", checked: true, label: "Transfer" }),
          Text("Transfer"),
        ),
        Select({
          name: "car",
          options: ["Avanza", { value: "innova", label: "Innova Reborn" }],
          value: "innova",
          width: 160,
          label: "Mobil",
        }),
        SignatureField({ name: "signature", width: 200, label: "Tanda tangan penyewa" }),
        TextField({ name: "office", value: "Kantor pusat", readOnly: true, label: "Kantor" }),
      ),
    ),
  );

type Fields = Record<string, Record<string, unknown>[]>;

async function fieldsOf(pdf: Uint8Array): Promise<{ fields: Fields; widgets: number[] }> {
  const task = getDocument({ data: Uint8Array.from(pdf), verbosity: 0 });
  try {
    const doc = await task.promise;
    const fields = Object.fromEntries((await doc.getFieldObjects()) ?? []) as Fields;
    const widgets: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const annotations = await (await doc.getPage(n)).getAnnotations();
      widgets.push(annotations.filter((a) => a.subtype === "Widget").length);
    }
    return { fields, widgets };
  } finally {
    await task.destroy();
  }
}

describe("form fields", () => {
  test("every kind of field is read back with its value", async () => {
    const { fields, widgets } = await fieldsOf(await render(form()));
    expect(widgets).toEqual([9]);
    const one = (name: string) => fields[name]?.[0] as Record<string, unknown>;
    expect(one("renter.name")).toMatchObject({ type: "text", value: "Budi Santoso" });
    expect(one("renter.nik")).toMatchObject({ type: "text", value: "3171234567890001" });
    expect(one("notes")).toMatchObject({ type: "text", value: "", multiline: true });
    expect(one("ac")).toMatchObject({ type: "checkbox", value: "Ya", exportValues: "Ya" });
    expect(one("car")).toMatchObject({ type: "combobox", value: "innova" });
    expect(one("signature")).toMatchObject({ type: "signature" });
    expect(one("office")).toMatchObject({ value: "Kantor pusat", editable: false });
    // A radio group is one field over its buttons; the chosen one carries the value.
    const pay = fields.pay?.filter((f) => f.type === "radiobutton") ?? [];
    expect(pay.map((f) => [f.exportValues, f.value])).toEqual([
      ["cash", "transfer"],
      ["transfer", "transfer"],
    ]);
    // A dotted name is a field inside a group.
    expect(fields.renter?.[0]).toMatchObject({ name: "renter" });
  });

  test("the file says what each field is", async () => {
    const pdf = latin1(await render(form(), { compress: false }));
    expect(pdf).toContain("/NeedAppearances false");
    expect(pdf).toContain("/FT/Tx/T(nik)/TU(NIK)/V(3171234567890001)/MaxLen 16");
    // Comb (bit 25) and Required (bit 2); Multiline (bit 13); Radio and NoToggleToOff.
    expect(pdf).toContain(`/Ff ${(1 << 24) | 2}`);
    expect(pdf).toContain(`/Ff ${1 << 12}`);
    expect(pdf).toContain(`/Ff ${(1 << 15) | (1 << 14)}`);
    expect(pdf).toContain("/Opt[(Avanza)[(innova)(Innova Reborn)]]");
    expect(pdf).toContain("/SigFlags 1");
    // A viewer types with the field's font, which the form's resources must name.
    expect(pdf).toContain("/DA(/F1 10 Tf 0 g)");
    expect(pdf).toMatch(/\/DR<<\/Font<<\/F1 \d+ 0 R>>>>/);
    // The value is drawn as variable text, which a viewer replaces when it changes.
    expect(pdf).toContain("/Tx BMC");
  });

  test("a field's font keeps the characters a reader may type", async () => {
    const pdf = latin1(await render(form(inter), { compress: false }));
    // ñ and ü appear nowhere in the document, but someone may type them.
    expect(pdf).toMatch(/<[0-9A-F]{4}> <00F1>/);
    expect(pdf).toMatch(/<[0-9A-F]{4}> <00FC>/);
  });

  test("a viewer fills the form in and saves it", async () => {
    const task = getDocument({ data: await render(form(inter)), verbosity: 0 });
    let saved: Uint8Array;
    try {
      const doc = await task.promise;
      const fields = Object.fromEntries((await doc.getFieldObjects()) ?? []) as Fields;
      const id = (name: string, at = 0) => fields[name]?.[at]?.id as string;
      doc.annotationStorage.setValue(id("renter.name"), { value: "Siti Añez" });
      doc.annotationStorage.setValue(id("ac"), { value: false });
      doc.annotationStorage.setValue(id("car"), { value: "Avanza" });
      saved = await doc.saveDocument();
    } finally {
      await task.destroy();
    }
    const { fields } = await fieldsOf(saved);
    expect(fields["renter.name"]?.[0]?.value).toBe("Siti Añez");
    expect(fields.ac?.[0]?.value).toBe("Off");
    expect(fields.car?.[0]?.value).toBe("Avanza");
  });

  test("a field repeated on every page is one field with a place on each", async () => {
    const doc = Document(
      Page(
        {
          size: "A6",
          header: () =>
            Row(Text("No. "), TextField({ name: "number", value: "R-0042", width: 80 })),
        },
        ...Array.from({ length: 40 }, (_, i) => Text(`Baris ${i + 1}`)),
      ),
    );
    const { fields, widgets } = await fieldsOf(await render(doc));
    expect(widgets.length).toBeGreaterThan(1);
    expect(widgets.every((count) => count === 1)).toBe(true);
    const number = fields.number ?? [];
    // pdf.js lists the field itself, then one entry per page.
    expect(number.filter((entry) => entry.type === "text")).toHaveLength(widgets.length);
    expect(new Set(number.map((entry) => entry.value))).toEqual(new Set(["R-0042", undefined]));
  });

  test("a radio group in a running head is one group on every page", async () => {
    const doc = Document(
      Page(
        {
          size: "A6",
          header: Row(
            { gap: 4 },
            Radio({ name: "copy", value: "original", checked: true }),
            Text("Asli"),
            Radio({ name: "copy", value: "copy" }),
            Text("Salinan"),
          ),
        },
        ...Array.from({ length: 40 }, (_, i) => Text(`Baris ${i + 1}`)),
      ),
    );
    const { fields, widgets } = await fieldsOf(await render(doc));
    expect(widgets.length).toBeGreaterThan(1);
    const buttons = fields.copy?.filter((entry) => entry.type === "radiobutton") ?? [];
    expect(buttons).toHaveLength(widgets.length * 2);
    expect(new Set(buttons.map((button) => button.value))).toEqual(new Set(["original"]));
  });

  test("fields that cannot agree are refused", async () => {
    const twice = (a: object, b: object) => render(Document(Page(Stack(a as never, b as never))));
    await expect(
      twice(TextField({ name: "x", value: "a" }), TextField({ name: "x", value: "b" })),
    ).rejects.toThrow(/share one value/);
    await expect(
      twice(
        Radio({ name: "r", value: "a", checked: true }),
        Radio({ name: "r", value: "b", checked: true }),
      ),
    ).rejects.toThrow(/more than one button selected/);
    await expect(twice(TextField({ name: "x" }), Checkbox({ name: "x" }))).rejects.toThrow(
      /used as a text and as a checkbox/,
    );
    await expect(twice(TextField({ name: "a" }), TextField({ name: "a.b" }))).rejects.toThrow(
      /one would contain the other/,
    );
    await expect(
      render(Document(Page(Select({ name: "s", options: ["a"], value: "z" })))),
    ).rejects.toThrow(LayoutError);
    await expect(render(Document(Page(TextField({ name: "" }))))).rejects.toThrow(/needs a name/);
    await expect(
      render(Document(Page(Absolute({ top: 0, left: 0, rotate: 90 }, TextField({ name: "t" }))))),
    ).rejects.toThrow(/cannot be rotated/);
  });

  test("a file for print has no fields; an accessible one names each of them", async () => {
    const profile = new Uint8Array(200);
    profile.set([0x61, 0x63, 0x73, 0x70], 36);
    await expect(
      render(form(inter), { conformance: "PDF/X-4", outputIntent: { profile, identifier: "x" } }),
    ).rejects.toThrow(/PDF\/X-4 does not allow form fields/);
    const unnamed = Document(
      { title: "T", lang: "id", font: inter },
      Page(TextField({ name: "nameless" })),
    );
    await expect(render(unnamed, { conformance: "PDF/UA-1" })).rejects.toThrow(/tooltip/);
  });

  test("an encrypted form opens and fills in with its password", async () => {
    const pdf = await render(form(inter), {
      encryption: { userPassword: "rahasia", permissions: { modify: false } },
    });
    const task = getDocument({ data: pdf, password: "rahasia", verbosity: 0 });
    try {
      const doc = await task.promise;
      const fields = Object.fromEntries((await doc.getFieldObjects()) ?? []) as Fields;
      expect(fields["renter.name"]?.[0]?.value).toBe("Budi Santoso");
      expect(fields.car?.[0]?.value).toBe("innova");
    } finally {
      await task.destroy();
    }
  });

  test("in a tagged file each field is a Form element", async () => {
    const pdf = latin1(await render(form(inter), { tagged: true, compress: false }));
    expect(pdf.match(/\/S\/Form/g)).toHaveLength(9);
    expect(pdf.match(/\/Type\/OBJR/g)).toHaveLength(9);
  });

  test.skipIf(!veraPdf)(
    "forms meet PDF/A-2 and PDF/UA-1",
    async () => {
      const files = {
        a2b: await render(form(inter), { conformance: "PDF/A-2b" }),
        a3u: await render(form(inter), { conformance: "PDF/A-3u" }),
      };
      expect(await validate(files, "auto")).toEqual({ a2b: "2b: ok", a3u: "3u: ok" });
      const ua = await render(form(inter), { conformance: "PDF/UA-1" });
      expect(await validate({ ua }, "ua1")).toEqual({ ua: "ua1: ok" });
    },
    120_000,
  );

  test("the core writes fields drawn by the caller", async () => {
    const doc = new PdfDocument();
    const page = doc.addPage({ size: [200, 100] });
    const look = doc.createForm([0, 0, 80, 20]);
    look.content.font(StandardFonts.Helvetica, 10).beginText().textMatrix(1, 0, 0, 1, 2, 6);
    look.content.showText("Hello").endText();
    page.addField({
      type: "text",
      name: "greeting",
      x: 10,
      y: 70,
      width: 80,
      height: 20,
      value: "Hello",
      font: StandardFonts.Helvetica,
      size: 10,
      appearance: look,
    });
    const box = doc.createForm([0, 0, 12, 12]);
    page.addField({
      type: "checkbox",
      name: "ok",
      x: 10,
      y: 40,
      width: 12,
      height: 12,
      on: box,
      off: box,
    });
    const { fields } = await fieldsOf(doc.finish());
    expect(fields.greeting?.[0]).toMatchObject({ type: "text", value: "Hello" });
    expect(fields.ok?.[0]).toMatchObject({ type: "checkbox", value: "Off" });
  });
});

describe("form fields in layout", () => {
  test("fields are boxes like any other", () => {
    type Inspected = ReturnType<typeof inspect>[number]["boxes"][number];
    const flat = (boxes: readonly Inspected[]): Inspected[] =>
      boxes.flatMap((box) => [box, ...flat(box.children ?? [])]);
    const boxes = flat(inspect(form()).flatMap((page) => page.boxes)).filter((box) => box.field);
    expect(boxes.map((box) => [box.type, box.field?.name, box.field?.value])).toEqual([
      ["TextField", "renter.name", "Budi Santoso"],
      ["TextField", "renter.nik", "3171234567890001"],
      ["TextField", "notes", ""],
      ["Checkbox", "ac", true],
      ["Radio", "pay", false],
      ["Radio", "pay", true],
      ["Select", "car", "innova"],
      ["SignatureField", "signature", undefined],
      ["TextField", "office", "Kantor pusat"],
    ]);
    // A check box and a radio button are as large as the text beside them.
    const tick = boxes.find((box) => box.type === "Checkbox");
    expect([tick?.width, tick?.height]).toEqual([10, 10]);
    // Three lines are three times one, inside padding (2 + 2) and border (0.75 + 0.75).
    const [name, , notes] = boxes;
    expect((notes?.height ?? 0) - 5.5).toBeCloseTo(((name?.height ?? 0) - 5.5) * 3, 5);
  });

  test("a preview shows values, and marks only where ticked", () => {
    const svg = renderSvg(form())[0] as string;
    expect(svg).toContain("Budi Santoso");
    expect(svg).toContain("Innova Reborn");
    // One tick for the ticked box, one dot for the chosen button: two marks.
    const marks = svg.match(/stroke-linecap="round"/g) ?? [];
    expect(marks.length).toBe(1);
  });
});
