/**
 * Starter template: a vehicle rental form to fill in on screen.
 *
 * Text fields, a comb field for an identity number, check boxes for the vehicle's condition, a
 * radio group for payment, a drop-down list and two places to sign. The renter fills it in and
 * signs in their PDF viewer; the values are read back by the fields' names.
 */
import {
  Checkbox,
  type Child,
  Document,
  mm,
  Page,
  Radio,
  Row,
  Select,
  SignatureField,
  Stack,
  StandardFonts,
  Text,
  TextField,
} from "mbingpdf";

export interface RentalFormData {
  company: { name: string; address: string; contact: string };
  vehicles: string[];
  /** Values already known when the form is made: a booking's reference, its dates. */
  prefill?: { reference?: string; pickup?: string; return?: string; vehicle?: string };
}

export const sampleRentalForm: RentalFormData = {
  company: {
    name: "PT Contoh Sejahtera",
    address: "Jl. Merdeka No. 17, Bandung 40111",
    contact: "halo@contoh.id · (022) 555 0100",
  },
  vehicles: ["Avanza 1.3 G", "Xenia 1.3 R", "Innova Reborn 2.4 V", "Hiace Commuter"],
  prefill: { reference: "SW-2026-0142", pickup: "12/12/2026 09:00", return: "15/12/2026 09:00" },
};

const ACCENT = "#0F766E";
const MUTED = "#6B7280";
const bold = StandardFonts.HelveticaBold;

/** A section title: a small spaced-out label over a rule. */
function section(title: string, ...children: Child[]) {
  return Stack(
    { gap: 9, keepTogether: true },
    Text(
      {
        font: bold,
        size: 8,
        letterSpacing: 1.2,
        color: ACCENT,
        transform: "uppercase",
        border: { bottom: { width: 0.75, color: ACCENT } },
        padding: [0, 0, 3, 0],
      },
      title,
    ),
    ...children,
  );
}

/** A label over a field. */
function labelled(label: string, field: Child, width?: number) {
  return Stack(
    { gap: 2, ...(width === undefined ? { grow: 1, basis: 0 } : { width }) },
    Text({ size: 7.5, color: MUTED }, label),
    field,
  );
}

/** A check box or radio button with its words beside it. */
function choice(box: Child, words: string) {
  return Row({ gap: 5, align: "center" }, box, Text(words));
}

export function rentalForm(data: RentalFormData = sampleRentalForm) {
  const prefill = data.prefill ?? {};
  const conditions: [string, string][] = [
    ["ac", "AC dingin"],
    ["lights", "Lampu lengkap"],
    ["spare", "Ban serep"],
    ["jack", "Dongkrak & kunci roda"],
    ["documents", "STNK asli"],
    ["clean", "Bersih"],
  ];
  return Document(
    { title: "Formulir sewa kendaraan", author: data.company.name, lang: "id", size: 9.5 },
    Page(
      {
        size: "A4",
        margin: [mm(16), mm(18), mm(16), mm(18)],
        gap: 22,
        header: Row(
          {
            align: "end",
            border: { bottom: { width: 1.5, color: ACCENT } },
            padding: [0, 0, 8, 0],
            margin: { bottom: 14 },
          },
          Stack(
            { grow: 1, gap: 2 },
            Text({ font: bold, size: 15, color: ACCENT }, data.company.name),
            Text({ size: 8, color: MUTED }, `${data.company.address} · ${data.company.contact}`),
          ),
          Stack(
            { gap: 2, width: 150 },
            Text({ size: 7.5, color: MUTED, align: "right" }, "No. pemesanan"),
            TextField({
              name: "reference",
              label: "Nomor pemesanan",
              value: prefill.reference,
              readOnly: prefill.reference !== undefined,
              align: "right",
              font: bold,
            }),
          ),
        ),
        footer: Text(
          { size: 7.5, color: MUTED },
          "Isi formulir ini di aplikasi PDF Anda, tanda tangani, lalu simpan dan kirim kembali.",
        ),
      },
      Text({ font: bold, size: 17 }, "Formulir Sewa Kendaraan"),
      section(
        "Penyewa",
        Row(
          { gap: 10 },
          labelled(
            "Nama lengkap (sesuai KTP)",
            TextField({ name: "renter.name", label: "Nama lengkap", required: true }),
          ),
          labelled(
            "No. telepon",
            TextField({ name: "renter.phone", label: "Nomor telepon", required: true }),
            140,
          ),
        ),
        labelled(
          "NIK",
          TextField({
            name: "renter.nik",
            label: "Nomor induk kependudukan, 16 angka",
            maxLength: 16,
            comb: true,
            width: 16 * 17,
            required: true,
          }),
          16 * 17,
        ),
        labelled("Alamat", TextField({ name: "renter.address", label: "Alamat", lines: 2 })),
      ),
      section(
        "Kendaraan dan waktu",
        Row(
          { gap: 10 },
          labelled(
            "Kendaraan",
            Select({
              name: "vehicle",
              label: "Kendaraan",
              options: data.vehicles,
              value: prefill.vehicle,
            }),
          ),
          labelled(
            "Diambil",
            TextField({ name: "pickup", label: "Waktu pengambilan", value: prefill.pickup }),
            120,
          ),
          labelled(
            "Dikembalikan",
            TextField({ name: "return", label: "Waktu pengembalian", value: prefill.return }),
            120,
          ),
        ),
        Row(
          { gap: 18, align: "center" },
          Text({ size: 7.5, color: MUTED }, "Dengan sopir"),
          choice(Radio({ name: "driver", value: "yes", label: "Dengan sopir" }), "Ya"),
          choice(
            Radio({ name: "driver", value: "no", label: "Tanpa sopir", checked: true }),
            "Tidak",
          ),
        ),
      ),
      section(
        "Kondisi saat serah terima",
        Row(
          { gap: 10 },
          ...[0, 1, 2].map((column) =>
            Stack(
              { grow: 1, basis: 0, gap: 6 },
              ...conditions
                .slice(column * 2, column * 2 + 2)
                .map(([name, words]) =>
                  choice(Checkbox({ name: `condition.${name}`, label: words }), words),
                ),
            ),
          ),
        ),
        Row(
          { gap: 10 },
          labelled(
            "Kilometer",
            TextField({ name: "odometer", label: "Kilometer saat diambil" }),
            120,
          ),
          labelled(
            "Catatan kerusakan",
            TextField({ name: "damage", label: "Catatan kerusakan", lines: 2 }),
          ),
        ),
      ),
      section(
        "Pembayaran",
        Row(
          { gap: 18, align: "center" },
          choice(Radio({ name: "payment", value: "cash", label: "Tunai" }), "Tunai"),
          choice(
            Radio({ name: "payment", value: "transfer", label: "Transfer bank" }),
            "Transfer bank",
          ),
          choice(Radio({ name: "payment", value: "qris", label: "QRIS" }), "QRIS"),
        ),
        Text(
          { size: 8, color: MUTED },
          "Penyewa bertanggung jawab atas kendaraan selama masa sewa dan mengembalikannya dalam keadaan seperti saat diambil. Keterlambatan dihitung per jam.",
        ),
      ),
      Row(
        { gap: 24, keepTogether: true },
        ...[
          ["signature.renter", "Penyewa"],
          ["signature.staff", "Petugas"],
        ].map(([name, who]) =>
          Stack(
            { grow: 1, basis: 0, gap: 3 },
            Text({ size: 7.5, color: MUTED }, `Tanda tangan ${(who as string).toLowerCase()}`),
            SignatureField({ name: name as string, label: `Tanda tangan ${who}`, height: 68 }),
            Text({ size: 8 }, who as string),
          ),
        ),
      ),
    ),
  );
}
