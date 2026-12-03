const JENIS_BUKU = Object.freeze(["BUKU", "Buku referensi", "Buku lainnya"]);

const JENIS_ARTIKEL = Object.freeze([
  "JURNAL",
  "PROSIDING",
  "Jurnal internasional",
  "Jurnal internasional bereputasi",
  "Makalah ilmiah",
  "Tulisan ilmiah",
  "Prosiding seminar internasional",
  "Artikel ilmiah",
]);

function getKelompokJenis(jenis) {
  if (!jenis || typeof jenis !== "string") {
    return { kelompok: "ARTIKEL", isUnknown: true };
  }

  const trimmed = jenis.trim();
  const upper = trimmed.toUpperCase();

  if (upper === "BUKU" || JENIS_BUKU.includes(trimmed)) {
    return { kelompok: "BUKU", isUnknown: false };
  }

  if (upper === "JURNAL" || upper === "PROSIDING" || JENIS_ARTIKEL.includes(trimmed)) {
    return { kelompok: "ARTIKEL", isUnknown: false };
  }

  console.warn(`[jenisPublikasi] Jenis publikasi tidak dikenal: "${jenis}". Diperlakukan sebagai ARTIKEL.`);
  return { kelompok: "ARTIKEL", isUnknown: true };
}

function isBuku(jenis) {
  return getKelompokJenis(jenis).kelompok === "BUKU";
}

module.exports = {
  JENIS_BUKU,
  JENIS_ARTIKEL,
  getKelompokJenis,
  isBuku,
};
