const JENIS_BUKU = Object.freeze(["Buku referensi", "Buku lainnya"]);

const JENIS_ARTIKEL = Object.freeze([
  "Jurnal internasional",
  "Jurnal internasional bereputasi",
  "Makalah ilmiah",
  "Tulisan ilmiah",
  "Prosiding seminar internasional",
  "Artikel ilmiah",
]);

/**
 * Menentukan kelompok jenis publikasi: 'BUKU' atau 'ARTIKEL'.
 * Jika jenis tidak dikenal, diperlakukan sebagai 'ARTIKEL' dan dilaporkan/dicatat.
 * 
 * @param {string} jenis
 * @returns {{ kelompok: 'BUKU' | 'ARTIKEL', isUnknown: boolean }}
 */
function getKelompokJenis(jenis) {
  if (!jenis || typeof jenis !== "string") {
    return { kelompok: "ARTIKEL", isUnknown: true };
  }

  const trimmed = jenis.trim();
  if (JENIS_BUKU.includes(trimmed)) {
    return { kelompok: "BUKU", isUnknown: false };
  }

  if (JENIS_ARTIKEL.includes(trimmed)) {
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
