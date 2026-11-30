"use strict";

const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");

const getLogoBase64 = () => {
  try {
    const logoPath = path.join(__dirname, "../public/logo-uika.png");
    if (fs.existsSync(logoPath)) {
      const buffer = fs.readFileSync(logoPath);
      return `data:image/png;base64,${buffer.toString("base64")}`;
    }
    return null;
  } catch {
    return null;
  }
};

const generateQrBase64 = async (suratId) => {
  try {
    const baseUrl = process.env.FRONTEND_REDIRECT_URL || "http://localhost:3000";
    const url = `${baseUrl}/validasi-surat/${suratId}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 90, margin: 1 });
    return dataUrl;
  } catch {
    return null;
  }
};

const _pdfmake = require("pdfmake");
const _vfs = require("pdfmake/build/vfs_fonts");

const _virtualfs = _pdfmake.sharedVirtualfs || _pdfmake.virtualfs;
if (_virtualfs && typeof _virtualfs.writeFileSync === "function") {
  Object.keys(_vfs).forEach((key) => {
    _virtualfs.writeFileSync(key, Buffer.from(_vfs[key], "base64"));
  });
}

_pdfmake.addFonts({
  Roboto: {
    normal: "Roboto-Regular.ttf",
    bold: "Roboto-Medium.ttf",
    italics: "Roboto-Italic.ttf",
    bolditalics: "Roboto-MediumItalic.ttf",
  },
  Times: {
    normal: "Times-Roman",
    bold: "Times-Bold",
    italics: "Times-Italic",
    bolditalics: "Times-BoldItalic",
  },
});

_pdfmake.setLocalAccessPolicy(() => true);
_pdfmake.setUrlAccessPolicy(() => false);

const writePdf = async (docDefinition, outputFilePath) => {
  const doc = _pdfmake.createPdf(docDefinition);
  await doc.write(outputFilePath);
};

const generateSuratPengunduranDiri = async (dataSurat, tanggalStr, ttdBase64, isApprovedByParent, namaOrtuDB, outputPath) => {
  const fd = dataSurat.form_data || {};
  const pengirim = dataSurat.Pengirim || {};
  const pd = pengirim.personal_data || {};

  const namaLengkap = fd.nama_lengkap || pd.nama_lengkap || "-";
  const npmStr = fd.npm || pengirim.npm || pengirim.nidn || "-";
  const alamatStr = fd.alamat || pd.alamat || "-";
  const noHpStr = fd.no_hp || pd.no_hp || "-";

  const logoBase64 = getLogoBase64();
  const qrBase64 = await generateQrBase64(dataSurat.id);

  const ttdSection = ttdBase64
    ? [{ image: ttdBase64, width: 110, alignment: "center", margin: [0, 0, 0, 2] }]
    : [{ text: "", margin: [0, 30, 0, 2] }];

  const ttdOrtuSection = isApprovedByParent
    ? [
        { text: "", margin: [0, 8, 0, 0] },
        {
          table: {
            widths: ["*"],
            body: [
              [
                {
                  stack: [
                    {
                      text: "DISETUJUI",
                      fontSize: 9,
                      bold: true,
                      color: "#14532d",
                      alignment: "center",
                      margin: [0, 5, 0, 1],
                    },
                    {
                      text: "Persetujuan Digital Orang Tua/Wali",
                      fontSize: 7.5,
                      italics: true,
                      color: "#166534",
                      alignment: "center",
                      margin: [0, 0, 0, 5],
                    },
                  ],
                  fillColor: "#dcfce7",
                  border: [true, true, true, true],
                },
              ],
            ],
          },
          layout: {
            hLineColor: () => "#166534",
            vLineColor: () => "#166534",
            hLineWidth: () => 0.8,
            vLineWidth: () => 0.8,
          },
          margin: [10, 0, 10, 6],
        },
      ]
    : [{ text: "", margin: [0, 30, 0, 2] }];

  const content = [];

  content.push(
    {
      text: "SURAT PERMOHONAN PENGUNDURAN DIRI SEBAGAI MAHASISWA",
      bold: true,
      decoration: "underline",
      fontSize: 12,
      alignment: "center",
      margin: [0, 0, 0, 10],
    },

    { text: "Yth. Dekan Fakultas Teknik dan Sains", bold: true },
    { text: "TU Prodi Teknik Informatika", bold: true },
    { text: "Universitas Ibn Khaldun Bogor", bold: true, margin: [0, 0, 0, 10] },
    { text: "Yang bertanda tangan dibawah ini,", margin: [0, 0, 0, 6] },

    {
      table: {
        widths: ["25%", "3%", "*"],
        body: [
          [
            { text: "Nama", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: namaLengkap, border: [false, false, false, false] },
          ],
          [
            { text: "NPM", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: String(npmStr), border: [false, false, false, false] },
          ],
          [
            { text: "Program Studi", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: "Teknik Informatika", border: [false, false, false, false] },
          ],
          [
            { text: "Semester", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: String(fd.semester || "-"), border: [false, false, false, false] },
          ],
          [
            { text: "Alamat", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: alamatStr, border: [false, false, false, false] },
          ],
          [
            { text: "No. Telepon/HP", border: [false, false, false, false] },
            { text: ":", border: [false, false, false, false] },
            { text: String(noHpStr), border: [false, false, false, false] },
          ],
        ],
      },
      margin: [12, 0, 0, 10],
    },

    {
      text: [
        "Mengajukan ",
        { text: "Permohonan Undur Diri", bold: true },
        ` sebagai mahasiswa Universitas Ibn Khaldun Bogor. Setelah mendapatkan pengarahan dan penjelasan terkait kuota Beasiswa KIP Kuliah yang dilaksanakan pada hari ${fd.tanggal_pengarahan || "-"}. Saya telah mempertimbangkan keputusan ini dengan matang bersama kedua Orang Tua dan penuh tanggung jawab.`,
      ],
      alignment: "justify",
      margin: [0, 0, 0, 8],
    },
    {
      text: "Sehubungan dengan hal tersebut, saya memutuskan untuk mengundurkan diri dari Penerima Program Beasiswa KIP Kuliah serta berhenti sebagai mahasiswa Fakultas Teknik dan Sains, Program Studi Teknik Informatika di Universitas Ibn Khaldun Bogor. Keputusan ini saya ambil sebagai langkah terbaik setelah memahami kondisi dan ketentuan yang berlaku.",
      alignment: "justify",
      margin: [0, 0, 0, 8],
    },
    {
      text: "Saya mengucapkan terima kasih yang sebesar-besarnya kepada Universitas Ibn Khaldun Bogor, Fakultas Teknik dan Sains, serta seluruh dosen dan staf akademik atas bimbingan, ilmu, dan pengalaman yang telah saya peroleh selama menjalani studi. Saya menyadari bahwa pengunduran diri ini dapat berdampak pada status akademik maupun administrasi saya, dan dengan ini saya menyatakan siap menerima segala konsekuensi yang berlaku sesuai dengan ketentuan universitas.",
      alignment: "justify",
      margin: [0, 0, 0, 8],
    },
    {
      text: "Demikian permohonan pengunduran diri ini saya sampaikan. Besar harapan saya agar proses pengunduran diri dapat berjalan dengan lancar. Atas perhatian dan pengertiannya, saya ucapkan terima kasih.",
      alignment: "justify",
      margin: [0, 0, 0, 10],
    },

    {
      unbreakable: true,
      table: {
        widths: ["50%", "50%"],
        body: [
          [
            { text: "", border: [false, false, false, false] },
            { text: `Bogor, ${tanggalStr}`, alignment: "center", border: [false, false, false, false], margin: [0, 0, 0, 8] }
          ],
          [
            { text: "Mengetahui,\nOrang Tua/Wali", alignment: "center", border: [false, false, false, false] },
            { text: "Hormat Saya,", alignment: "center", border: [false, false, false, false] }
          ],
          [
            { stack: ttdOrtuSection, alignment: "center", border: [false, false, false, false], margin: [0, 4, 0, 4] },
            { stack: ttdSection, alignment: "center", border: [false, false, false, false], margin: [0, 4, 0, 4] }
          ],
          [
            { text: namaOrtuDB, bold: true, alignment: "center", border: [false, false, false, false] },
            { stack: [
                { text: namaLengkap, bold: true, alignment: "center", decoration: "underline" },
                { text: `NPM: ${String(npmStr)}`, alignment: "center" },
                ...(qrBase64 ? [
                  { image: qrBase64, width: 55, alignment: "center", margin: [0, 4, 0, 1] },
                  { text: "Scan untuk verifikasi", fontSize: 7, alignment: "center", color: "#555555", margin: [0, 0, 0, 1] },
                  { text: dataSurat.id ? dataSurat.id.substring(0, 18) : "", fontSize: 7.5, alignment: "center", color: "#888888", margin: [0, 0, 0, 0] },
                  { text: dataSurat.id ? dataSurat.id.substring(18) : "", fontSize: 7.5, alignment: "center", color: "#888888", margin: [0, 0, 0, 0] }
                ] : [])
              ], border: [false, false, false, false] }
          ]
        ]
      }
    }
  );

  const docDefinition = {
    pageSize: "A4",
    pageMargins: [50, 36, 50, 36],
    defaultStyle: { font: "Times", fontSize: 12, lineHeight: 1.35 },
    content,
  };

  await writePdf(docDefinition, outputPath);
};

const generateSuratCutiAkademik = async (dataSurat, tanggalStr, ttdBase64, namaKaprodi, outputPath) => {
  const fd = dataSurat.form_data || {};
  const pengirim = dataSurat.Pengirim || {};
  const pd = pengirim.personal_data || {};

  const namaLengkap = fd.nama_lengkap || pd.nama_lengkap || "-";
  const npmStr = fd.npm || pengirim.npm || pengirim.nidn || "-";
  const alamatStr = fd.alamat || pd.alamat || "-";

  const logoBase64 = getLogoBase64();
  const qrBase64 = await generateQrBase64(dataSurat.id);

  const tglPermohonan = new Date(dataSurat.created_at).toLocaleDateString("id-ID", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const nomorSurat = dataSurat.nomor_surat || `......./FTS/UIKA/${new Date().getFullYear()}`;
  const namaDekan = namaKaprodi || "Dr. Feril Hariati, ST., M.Eng.";

  const ttdSection = ttdBase64
    ? [{ image: ttdBase64, width: 80, alignment: "center", margin: [0, 0, 0, 4] }]
    : [{ text: "", margin: [0, 40, 0, 4] }];

  const headerLeftStack = [];
  if (logoBase64) {
    headerLeftStack.push({ image: logoBase64, width: 55 });
  }

  const docDefinition = {
    pageSize: "A4",
    pageMargins: [45, 30, 45, 30],
    defaultStyle: { font: "Times", fontSize: 11, lineHeight: 1.35 },
    content: [
      {
        columns: [
          logoBase64
            ? { image: logoBase64, width: 65, margin: [0, 0, 0, 0] }
            : { text: "", width: 65 },
          {
            stack: [
              { text: "UNIVERSITAS IBN KHALDUN BOGOR", bold: true, fontSize: 13 },
              {
                text: "Jl. KH. Sholeh Iskandar Km. 2 Kedung Badak Bogor, Telp. (0251) 316452",
                fontSize: 8.5,
                margin: [0, 2, 0, 0],
              },
            ],
            width: "*",
            margin: [12, 6, 0, 0],
          },
          {
            table: {
              widths: [130],
              body: [
                [{ text: "Form : 04", bold: true, alignment: "center", fontSize: 7.5 }],
                [
                  {
                    text: "1. Putih Untuk Mahasiswa\n2. Hijau untuk Rektor\n3. Biru untuk Kepala BAAK\n4. Merah untuk Ketua Jurusan\n5. Kuning untuk PA",
                    fontSize: 7,
                  },
                ],
              ],
            },
            width: "auto",
          },
        ],
        margin: [0, 0, 0, 6],
      },

      { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 2.5 }], margin: [0, 2, 0, 10] },

      {
        columns: [
          {
            stack: [
              { text: "Kepada Yth :", margin: [0, 0, 0, 4] },
              {
                table: {
                  widths: [75, 8, "*"],
                  body: [
                    [
                      { text: "Saudara", border: [false, false, false, false] },
                      { text: ":", border: [false, false, false, false] },
                      { text: namaLengkap, bold: true, border: [false, false, false, false] },
                    ],
                    [
                      { text: "NPM", border: [false, false, false, false] },
                      { text: ":", border: [false, false, false, false] },
                      { text: String(npmStr), border: [false, false, false, false] },
                    ],
                    [
                      { text: "Fak./Jurusan", border: [false, false, false, false] },
                      { text: ":", border: [false, false, false, false] },
                      { text: "Teknik dan Sains", border: [false, false, false, false] },
                    ],
                    [
                      { text: "Program Studi", border: [false, false, false, false] },
                      { text: ":", border: [false, false, false, false] },
                      { text: "Teknik Informatika", border: [false, false, false, false] },
                    ],
                    [
                      { text: "Alamat", border: [false, false, false, false] },
                      { text: ":", border: [false, false, false, false] },
                      { text: alamatStr, border: [false, false, false, false] },
                    ],
                  ],
                },
              },
            ],
            width: "58%",
          },
          {
            table: {
              widths: ["*"],
              body: [
                [{ text: "Surat Izin\nCuti Akademik", bold: true, alignment: "center", fontSize: 10, margin: [4, 4, 4, 4] }],
                [{ text: `No: ${nomorSurat}`, alignment: "center", fontSize: 9, margin: [4, 4, 4, 4] }],
              ],
            },
            width: "42%",
            alignment: "right",
          },
        ],
        margin: [0, 0, 0, 10],
      },

      {
        text: [
          "Menunjuk surat permohonan Cuti Akademik Saudara tertanggal ",
          { text: tglPermohonan, bold: true },
          ", dengan ini diberitahukan bahwa Saudara diizinkan untuk cuti akademik pada :",
        ],
        alignment: "justify",
        margin: [0, 0, 0, 6],
      },

      {
        columns: [
          { text: "", width: "42%" },
          {
            table: {
              widths: ["*", "*"],
              body: [
                [
                  { text: "Semester", bold: true, fillColor: "#f5f5f5" },
                  { text: "Tahun Akademik", bold: true, fillColor: "#f5f5f5" },
                ],
                [
                  { text: String(fd.semester_cuti || "-") },
                  { text: String(fd.tahun_akademik_cuti || "-") },
                ],
              ],
            },
            width: "58%",
          },
        ],
        margin: [0, 0, 0, 8],
      },

      {
        text: "Selanjutnya, untuk mengikuti kegiatan akademik kembali, Saudara harus mengajukan permohonan untuk aktif kembali dan melakukan registrasi ulang pada masa registrasi yang telah ditetapkan dalam kalender akademik untuk :",
        alignment: "justify",
        margin: [0, 0, 0, 6],
      },

      {
        columns: [
          { text: "", width: "42%" },
          {
            table: {
              widths: ["*", "*"],
              body: [
                [
                  { text: "Semester", bold: true, fillColor: "#f5f5f5" },
                  { text: "Tahun Akademik", bold: true, fillColor: "#f5f5f5" },
                ],
                [
                  { text: String(fd.semester_aktif || "-") },
                  { text: String(fd.tahun_akademik_aktif || "-") },
                ],
              ],
            },
            width: "58%",
          },
        ],
        margin: [0, 0, 0, 8],
      },

      {
        text: "dan melaksanakan ketentuan-ketentuan yang telah ditetapkan, setelah dinyatakan aktif mengikuti perkuliahan kembali.",
        alignment: "justify",
        margin: [0, 0, 0, 8],
      },
      { text: "Demikian, harap saudara maklum adanya.", margin: [40, 0, 0, 16] },

      {
        unbreakable: true,
        stack: [
          {
            columns: [
              { text: "", width: "50%" },
              { text: `Bogor, ${tanggalStr}`, alignment: "center", width: "50%" },
            ],
          },
          {
            columns: [
              { text: "", width: "50%" },
              {
                text: "Ketua Program Studi Teknik Informatika",
                alignment: "center",
                width: "50%",
                margin: [0, 2, 0, 0],
              },
            ],
          },
          {
            columns: [
              {
                stack: [
                  ...(qrBase64 ? [
                    { image: qrBase64, width: 75, alignment: "center", margin: [0, 0, 0, 2] },
                    { text: "Scan untuk verifikasi", fontSize: 7, alignment: "center", color: "#555555", margin: [0, 0, 0, 1] },
                    { text: dataSurat.id ? dataSurat.id.substring(0, 18) : "", fontSize: 7.5, alignment: "center", color: "#888888", margin: [0, 0, 0, 0] },
                    { text: dataSurat.id ? dataSurat.id.substring(18) : "", fontSize: 7.5, alignment: "center", color: "#888888", margin: [0, 0, 0, 0] }
                  ] : [])
                ],
                width: "50%",
              },
              {
                stack: [
                  ...ttdSection,
                  { canvas: [{ type: "line", x1: 30, y1: 0, x2: 170, y2: 0, lineWidth: 0.8 }], margin: [0, 2, 0, 4] },
                  { text: `( ${namaDekan} )`, alignment: "center", bold: true },
                ],
                width: "50%",
                alignment: "center",
              },
            ],
            margin: [0, 0, 0, 16],
          }
        ]
      },

      {
        text: "Catatan Perhatian :",
        bold: true,
        italics: true,
        decoration: "underline",
        fontSize: 8.5,
        margin: [0, 0, 0, 2],
      },
      {
        ol: [
          {
            text: "Bilamana batas waktu cuti akademik telah habis dan mahasiswa yang bersangkutan tidak mengajukan permohonan untuk kembali aktif mengikuti perkuliahan, maka semester atau tahun akademik berikutnya diperhitungkan dalam perhitungan masa studi dan mahasiswa dikenakan kewajiban membayar SPP penuh. Untuk kasus ini pejabat yang berwenang akan memberikan peringatan tertulis kepada mahasiswa yang bersangkutan.",
            fontSize: 8,
            margin: [0, 0, 0, 4],
          },
          {
            text: "Setelah diberikan peringatan tertulis oleh pejabat yang berwenang, mahasiswa yang dimaksud pada butir (1) di atas masih juga tidak mengajukan permohonan untuk kembali aktif mengikuti perkuliahan sampai dengan dua semester berikutnya, maka mahasiswa tersebut dinyatakan mengundurkan diri dan hilang haknya sebagai mahasiswa UIKA. Sangsi ini harus disebutkan dalam surat peringatan yang dimaksud butir (1) diatas.",
            fontSize: 8,
          },
        ],
      },
    ],
  };

  await writePdf(docDefinition, outputPath);
};

module.exports = {
  generateSuratPengunduranDiri,
  generateSuratCutiAkademik,
};
