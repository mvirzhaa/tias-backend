const asyncHandler = require("express-async-handler");
const DB = require("../../database");

// Helper: Normalisasi nama (menghapus gelar akademik, tanda baca, huruf besar-kecil, spasi ganda)
function normalizeName(name) {
  if (!name || typeof name !== "string") return "";

  let normalized = name.toLowerCase();

  // Pola gelar akademik umum (Indonesia & Internasional)
  const titlePatterns = [
    /\bprof(?:esor)?\.?/gi,
    /\bdrg?\.?/gi,
    /\bdra?s?\.?/gi,
    /\bir\.?/gi,
    /\bhj?\.?/gi,
    /\bs\.\s*kom\.?/gi, /\bskom\b/gi,
    /\bm\.\s*kom\.?/gi, /\bmkom\b/gi,
    /\bs\.\s*t\.?/gi,   /\bst\b/gi,
    /\bm\.\s*t\.?/gi,   /\bmt\b/gi,
    /\bs\.\s*si\.?/gi,  /\bssi\b/gi,
    /\bm\.\s*si\.?/gi,  /\bmsi\b/gi,
    /\bs\.\s*e\.?/gi,   /\bse\b/gi,
    /\bm\.\s*e\.?/gi,   /\bme\b/gi,
    /\bm\.\s*m\.?/gi,   /\bmm\b/gi,
    /\bs\.\s*pd\.?/gi,  /\bspd\b/gi,
    /\bm\.\s*pd\.?/gi,  /\bmpd\b/gi,
    /\bs\.\s*ked\.?/gi, /\bsked\b/gi,
    /\bm\.\s*kes\.?/gi, /\bmkes\b/gi,
    /\bs\.\s*h\.?/gi,   /\bsh\b/gi,
    /\bm\.\s*h\.?/gi,   /\bmh\b/gi,
    /\bs\.\s*sos\.?/gi, /\bssos\b/gi,
    /\bm\.\s*sos\.?/gi, /\bmsos\b/gi,
    /\bs\.\s*psi\.?/gi, /\bspsi\b/gi,
    /\bm\.\s*psi\.?/gi, /\bmpsi\b/gi,
    /\bph\.\s*d\.?/gi,  /\bphd\b/gi,
    /\bm\.\s*sc\.?/gi,  /\bmsc\b/gi,
    /\bb\.\s*sc\.?/gi,  /\bbsc\b/gi,
    /\bm\.\s*ba\.?/gi,  /\bmba\b/gi,
    /\bm\.\s*eng\.?/gi, /\bmeng\b/gi,
    /\bb\.\s*eng\.?/gi, /\bbeng\b/gi,
    /\ba\.\s*md\.?/gi,  /\bamd\b/gi,
    /\bapt\.?/gi,
  ];

  for (const pattern of titlePatterns) {
    normalized = normalized.replace(pattern, " ");
  }

  // Hapus semua tanda baca
  normalized = normalized.replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, " ");

  // Hapus spasi berlebih
  normalized = normalized.replace(/\s+/g, " ").trim();

  return normalized;
}

// Helper: Menghitung kemiripan string dengan Levenshtein Distance (0.0 - 1.0)
function calculateSimilarity(str1, str2) {
  if (str1 === str2) return 1.0;
  if (!str1 || !str2) return 0.0;

  const len1 = str1.length;
  const len2 = str2.length;
  const maxLen = Math.max(len1, len2);
  if (maxLen === 0) return 1.0;

  const matrix = Array(len2 + 1)
    .fill(null)
    .map(() => Array(len1 + 1).fill(null));

  for (let i = 0; i <= len1; i++) matrix[0][i] = i;
  for (let j = 0; j <= len2; j++) matrix[j][0] = j;

  for (let j = 1; j <= len2; j++) {
    for (let i = 1; i <= len1; i++) {
      const indicator = str1[i - 1] === str2[j - 1] ? 0 : 1;
      matrix[j][i] = Math.min(
        matrix[j][i - 1] + 1,
        matrix[j - 1][i] + 1,
        matrix[j - 1][i - 1] + indicator
      );
    }
  }

  const distance = matrix[len2][len1];
  return 1 - distance / maxLen;
}

// Helper: Normalisasi nama instansi
function normalizeInstitution(inst) {
  if (!inst || typeof inst !== "string") return "";
  return inst
    .toLowerCase()
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ===================== KOLABORATOR EXTERNAL ====================

/**
 * Menambahkan kolaborator external baru dengan aturan pengecekan:
 * 1. NIK sama persis -> Blokir, kembalikan data yang ada.
 * 2. Nama mirip dan negara sama (serta instansi sama/kosong) -> Warning ("Apakah orang yang sama?"),
 *    kecuali jika dikirim flag `force: true`.
 * 3. Nama sama tapi negara atau instansi beda -> Biarkan dan simpan.
 */
exports.addKolaborator = asyncHandler(async (req, res) => {
  const data = req.body;

  if (!data.nama || data.nama.trim() === "") {
    res.status(400);
    throw new Error("Nama kolaborator wajib diisi.");
  }

  const inputNama = data.nama.trim();
  const inputNik = data.nik && typeof data.nik === "string" ? data.nik.trim() : "";
  const inputNegara = data.negara && data.negara.trim() !== "" ? data.negara.trim() : "Indonesia";
  const inputInstansi = data.instansi && typeof data.instansi === "string" ? data.instansi.trim() : "";
  const isForce = data.force === true || data.tetap_simpan === true;

  // 1. Pengecekan NIK sama persis (jika NIK diisi)
  if (inputNik !== "") {
    const existingNik = await DB.query(
      `SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
       FROM kolab_external 
       WHERE TRIM(nik) = $1 LIMIT 1`,
      [inputNik]
    );

    if (existingNik.rows.length > 0) {
      return res.status(409).json({
        status: "blocked",
        code: "NIK_DUPLICATE",
        message: `Kolaborator dengan NIK ${inputNik} sudah terdaftar di sistem.`,
        data: existingNik.rows[0],
      });
    }
  }

  // 2. Pengecekan Kemiripan Nama & Negara & Instansi
  const normNewName = normalizeName(inputNama);
  const normNewNegara = inputNegara.toLowerCase();
  const normNewInstansi = normalizeInstitution(inputInstansi);

  const existingAll = await DB.query(
    `SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
     FROM kolab_external`
  );

  let similarCandidate = null;

  for (const cand of existingAll.rows) {
    const normCandName = normalizeName(cand.nama);
    const isSimilarName =
      normNewName === normCandName ||
      calculateSimilarity(normNewName, normCandName) >= 0.85;

    if (isSimilarName) {
      const normCandNegara = (cand.negara || "Indonesia").trim().toLowerCase();
      // Aturan: Jika negara berbeda -> Biarkan (bukan orang yang sama)
      if (normNewNegara !== normCandNegara) {
        continue;
      }

      // Aturan: Jika negara sama, cek instansi
      const normCandInstansi = normalizeInstitution(cand.instansi);
      // Jika kedua pihak mengisi instansi dan instansinya BERBEDA -> Biarkan (kemungkinan orang lain)
      if (normNewInstansi !== "" && normCandInstansi !== "" && normNewInstansi !== normCandInstansi) {
        continue;
      }

      // Nama mirip, negara sama, dan instansi sama (atau salah satu kosong)
      // Ini memenuhi kriteria peringatan
      similarCandidate = cand;
      break;
    }
  }

  // Jika terdeteksi mirip dan belum ada persetujuan `force: true`
  if (similarCandidate && !isForce) {
    return res.status(409).json({
      status: "warning",
      code: "SIMILAR_FOUND",
      message: `Ditemukan kolaborator dengan nama mirip (${similarCandidate.nama}) dari ${similarCandidate.instansi || "instansi sama"} (${similarCandidate.negara}). Apakah ini orang yang sama?`,
      existing: similarCandidate,
    });
  }

  // 3. Simpan data baru
  const allowedCols = [
    "nama",
    "negara",
    "instansi",
    "jenkel",
    "nik",
    "tanggal_lahir",
    "tempat_lahir",
    "jalan",
    "rt",
    "rw",
    "desa_kelurahan",
    "kota_kabupaten",
    "provinsi",
    "kode_pos",
    "no_hp",
    "email",
    "status",
  ];

  const insertObj = {};
  for (const col of allowedCols) {
    if (data[col] !== undefined && data[col] !== null && data[col] !== "") {
      insertObj[col] = typeof data[col] === "string" ? data[col].trim() : data[col];
    }
  }

  insertObj.nama = inputNama;
  insertObj.negara = inputNegara;
  if (inputInstansi) insertObj.instansi = inputInstansi;
  if (inputNik) insertObj.nik = inputNik;

  const keys = Object.keys(insertObj);
  const values = Object.values(insertObj);
  const placeholders = keys.map((_, index) => `$${index + 1}`);

  const saveData = await DB.query(
    `INSERT INTO kolab_external(${keys.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
    values
  );

  if (saveData.rows && saveData.rows.length > 0) {
    res.status(201).json({
      status: "success",
      message: "Kolaborator eksternal berhasil ditambahkan.",
      data: saveData.rows[0],
    });
  } else {
    res.status(400);
    throw new Error("Gagal menyimpan data kolaborator eksternal.");
  }
});

/**
 * Mengambil daftar kolaborator eksternal.
 * - Mode pencarian (dosen autocomplete): Jika keyword `search` atau `q` diisi, mengembalikan MAKSIMAL 10 HASIL.
 * - Jika keyword kosong dan tanpa pagination: Mengembalikan `[]` (daftar penuh tidak dimuat agar dropdown ringan).
 * - Mode tabel admin: Jika `page` dan `limit` diberikan, mengembalikan data terpaginasi.
 */
exports.getKolaborator = asyncHandler(async (req, res) => {
  const { page, limit, search, q, all } = req.query;
  const keyword = (search || q || "").trim();

  // Mode tabel master data admin (Pagination)
  if (page && limit) {
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;
    const offset = (pageNum - 1) * limitNum;

    let queryWhere = "";
    const values = [];

    if (keyword !== "") {
      queryWhere = `WHERE UPPER(nama) LIKE UPPER($1) 
                    OR UPPER(negara) LIKE UPPER($1) 
                    OR UPPER(instansi) LIKE UPPER($1) 
                    OR UPPER(email) LIKE UPPER($1) 
                    OR nik LIKE $1`;
      values.push(`%${keyword}%`);
    }

    const countQuery = `SELECT COUNT(*) FROM kolab_external ${queryWhere}`;
    const totalResult = await DB.query(countQuery, values);
    const totalData = parseInt(totalResult.rows[0].count, 10);

    const dataQuery = `
      SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp, tempat_lahir, tanggal_lahir, status 
      FROM kolab_external ${queryWhere} 
      ORDER BY nama ASC 
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `;
    const result = await DB.query(dataQuery, [...values, limitNum, offset]);

    return res.status(200).json({
      status: "success",
      data: result.rows,
      totalData,
      currentPage: pageNum,
      totalPages: Math.ceil(totalData / limitNum),
    });
  }

  // Mode ambil semua data (hanya jika eksplisit parameter all=true)
  if (all === "true") {
    const result = await DB.query(
      `SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
       FROM kolab_external ORDER BY nama ASC`
    );
    return res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }

  // Mode autocomplete dosen:
  // Jika kata kunci kosong, muat maksimal 10 data pertama agar muncul pilihan awal (bisa scroll)
  if (keyword === "") {
    const result = await DB.query(
      `SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
       FROM kolab_external 
       ORDER BY nama ASC 
       LIMIT 10`
    );
    return res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }

  // Cari berdasarkan nama, NIK, atau instansi dengan batas maksimal 10 hasil
  const dataQuery = `
    SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
    FROM kolab_external 
    WHERE UPPER(nama) LIKE UPPER($1) 
       OR nik LIKE $1 
       OR UPPER(instansi) LIKE UPPER($1) 
    ORDER BY nama ASC 
    LIMIT 10
  `;
  const result = await DB.query(dataQuery, [`%${keyword}%`]);

  return res.status(200).json({
    status: "success",
    data: result.rows,
    totalData: result.rows.length,
  });
});

exports.detailKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data kolaborator eksternal tidak ditemukan.");
  }

  res.status(200).json({
    status: "success",
    data: findData.rows[0],
  });
});

exports.editKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data kolaborator eksternal tidak ditemukan.");
  }

  const data = req.body;
  const allowedCols = [
    "nama",
    "negara",
    "instansi",
    "jenkel",
    "nik",
    "tanggal_lahir",
    "tempat_lahir",
    "jalan",
    "rt",
    "rw",
    "desa_kelurahan",
    "kota_kabupaten",
    "provinsi",
    "kode_pos",
    "no_hp",
    "email",
    "status",
  ];

  const updateObj = {};
  for (const col of allowedCols) {
    if (data[col] !== undefined) {
      updateObj[col] = typeof data[col] === "string" ? data[col].trim() : data[col];
    }
  }

  const entries = Object.entries(updateObj);
  if (entries.length === 0) {
    return res.status(200).json({
      status: "success",
      message: "Tidak ada field yang diperbarui.",
      data: findData.rows[0],
    });
  }

  const setQuery = entries
    .map(([key, _], index) => `${key} = $${index + 1}`)
    .join(", ");

  const saveData = await DB.query(
    `UPDATE kolab_external SET ${setQuery} WHERE ext_id = $${entries.length + 1} RETURNING *`,
    [...entries.map(([_, value]) => value), extId]
  );

  res.status(200).json({
    status: "success",
    message: "Data kolaborator eksternal berhasil diperbarui.",
    data: saveData.rows[0],
  });
});

exports.deleteKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data kolaborator eksternal tidak ditemukan.");
  }

  await DB.query("DELETE FROM kolab_external WHERE ext_id = $1", [extId]);

  res.status(200).json({
    status: "success",
    message: "Data kolaborator eksternal berhasil dihapus.",
  });
});
