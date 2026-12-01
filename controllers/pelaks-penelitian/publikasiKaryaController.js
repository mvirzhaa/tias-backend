const asyncHandler = require("express-async-handler");
const DB = require("../../database");
const path = require("path");
const fs = require("fs-extra");
const { unixTimestamp, convertDate } = require("../../utils");
const { isBuku } = require("../../utils/jenisPublikasi");

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUUID(id) {
  return typeof id === "string" && UUID_REGEX.test(id.trim());
}

/**
 * Helper eksekusi transaksi database PostgreSQL yang aman
 */
async function withTransaction(fn) {
  const client = await DB.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Whitelist kolom yang diizinkan untuk insert & update pada tb_publikasi_karya
 */
const WHITELIST_PUBLIKASI_COLUMNS = [
  "kategori_id",
  "judul_artikel",
  "jenis",
  "kategori_capain",
  "nama_jurnal",
  "tautan_jurnal",
  "tgl_terbit",
  "penerbit",
  "tautan_eksternal",
  "keterangan",
  "penelitian_id",
  "volume",
  "nomor",
  "halaman",
  "doi",
  "issn",
  "e_issn",
  "isbn",
  "jumlah_halaman",
];

/**
 * Helper validasi dan parsing struktur data array penulis
 */
async function validateAndParsePenulis(penulisRaw, client, res) {
  let parsed;
  if (typeof penulisRaw === "string") {
    try {
      parsed = JSON.parse(penulisRaw);
    } catch (e) {
      if (res) res.status(400);
      throw new Error("Format JSON penulis tidak valid.");
    }
  } else if (Array.isArray(penulisRaw)) {
    parsed = penulisRaw;
  } else {
    if (res) res.status(400);
    throw new Error("Data penulis wajib diisi.");
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    if (res) res.status(400);
    throw new Error("Minimal harus ada 1 penulis.");
  }

  const seenUsers = new Set();
  const seenExts = new Set();
  const seenUrutan = new Set();
  const internalUserIds = [];
  const externalExtIds = [];
  let correspondCount = 0;

  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    const hasUser =
      p.user_id !== undefined &&
      p.user_id !== null &&
      String(p.user_id).trim() !== "";
    const hasExt =
      p.ext_id !== undefined &&
      p.ext_id !== null &&
      String(p.ext_id).trim() !== "";

    if ((hasUser && hasExt) || (!hasUser && !hasExt)) {
      if (res) res.status(400);
      throw new Error(
        `Penulis ke-${i + 1} harus memiliki tepat satu dari user_id (internal) atau ext_id (eksternal).`
      );
    }

    if (hasUser) {
      const uid = String(p.user_id).trim();
      if (!isValidUUID(uid)) {
        if (res) res.status(400);
        throw new Error(`user_id penulis '${uid}' bukan UUID yang valid.`);
      }
      if (seenUsers.has(uid)) {
        if (res) res.status(400);
        throw new Error(`Penulis internal ganda terdeteksi (user_id: ${uid}).`);
      }
      seenUsers.add(uid);
      internalUserIds.push(uid);
    } else {
      const eid = String(p.ext_id).trim();
      if (!isValidUUID(eid)) {
        if (res) res.status(400);
        throw new Error(`ext_id kolaborator '${eid}' bukan UUID yang valid.`);
      }
      if (seenExts.has(eid)) {
        if (res) res.status(400);
        throw new Error(`Penulis eksternal ganda terdeteksi (ext_id: ${eid}).`);
      }
      seenExts.add(eid);
      externalExtIds.push(eid);
    }

    const urutan = parseInt(p.urutan, 10);
    if (isNaN(urutan)) {
      if (res) res.status(400);
      throw new Error(`Urutan penulis ke-${i + 1} harus berupa angka bulat.`);
    }
    if (seenUrutan.has(urutan)) {
      if (res) res.status(400);
      throw new Error(`Urutan penulis '${urutan}' tidak boleh duplikat.`);
    }
    seenUrutan.add(urutan);

    const isCorrespond = p.correspond === true || p.correspond === "true";
    if (isCorrespond) {
      correspondCount++;
    }
  }

  if (correspondCount > 1) {
    if (res) res.status(400);
    throw new Error(
      "Paling banyak hanya satu penulis yang dapat menjadi corresponding author."
    );
  }

  // Verifikasi user internal di tb_users
  if (internalUserIds.length > 0) {
    const checkUsers = await client.query(
      `SELECT user_id, role FROM tb_users WHERE user_id = ANY($1::uuid[])`,
      [internalUserIds]
    );
    if (checkUsers.rows.length !== internalUserIds.length) {
      if (res) res.status(400);
      throw new Error(
        "Satu atau lebih user_id penulis internal tidak ditemukan di sistem."
      );
    }
    for (const u of checkUsers.rows) {
      const role = String(u.role).toLowerCase();
      if (role !== "dosen" && role !== "dosen_ext" && role !== "mahasiswa") {
        if (res) res.status(400);
        throw new Error(
          `User '${u.user_id}' memiliki role '${u.role}'. Penulis internal hanya boleh berrole Dosen atau Mahasiswa.`
        );
      }
    }
  }

  // Verifikasi penulis eksternal di kolab_external
  if (externalExtIds.length > 0) {
    const checkExt = await client.query(
      `SELECT ext_id FROM kolab_external WHERE ext_id = ANY($1::uuid[])`,
      [externalExtIds]
    );
    if (checkExt.rows.length !== externalExtIds.length) {
      if (res) res.status(400);
      throw new Error(
        "Satu atau lebih ext_id kolaborator eksternal tidak ditemukan di sistem."
      );
    }
  }

  return parsed;
}

/**
 * Mengambil daftar user_id dosen (pembuat + penulis internal) yang berhak atas poin publikasi
 */
async function getDosenPointRecipients(client, publikasiId, creatorUserId) {
  const query = `
    SELECT DISTINCT u.user_id
    FROM tb_users u
    WHERE u.role IN ('Dosen', 'Dosen_Ext')
      AND (
        u.user_id = $1
        OR u.user_id IN (
          SELECT pp.user_id
          FROM penulis_publikasi pp
          WHERE pp.publikasi_id = $2 AND pp.user_id IS NOT NULL
        )
      )
  `;
  const result = await client.query(query, [creatorUserId, publikasiId]);
  return result.rows.map((r) => r.user_id);
}

// ================================================================
// 1. GET DATA PUBLIKASI (Daftar & Filter Publikasi)
// ================================================================
exports.getDataPublikasi = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const params = { ...req.query, ...req.body };

  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(params.limit, 10) || 10));
  const offset = (page - 1) * limit;

  // Whitelist sort
  const ALLOWED_SORT = {
    publikasi_id: "p.publikasi_id",
    status: "p.status",
    judul_artikel: "p.judul_artikel",
    nama_jurnal: "p.nama_jurnal",
    tgl_terbit: "p.tgl_terbit",
    created_at: "p.created_at",
  };
  const sortCol = ALLOWED_SORT[params.sortByName] || "p.created_at";
  const sortDir =
    String(params.sorting).toUpperCase() === "ASC" ? "ASC" : "DESC";

  // Kepemilikan bersama: pembuat atau penulis internal
  const conditions = [
    "p.is_deleted = false",
    "(p.user_id = $1 OR EXISTS (SELECT 1 FROM penulis_publikasi pp WHERE pp.publikasi_id = p.publikasi_id AND pp.user_id = $1))",
  ];
  const values = [userLoginId];

  // Filter judul_artikel (ILIKE)
  if (params.judul_artikel && String(params.judul_artikel).trim() !== "") {
    values.push(`%${String(params.judul_artikel).trim()}%`);
    conditions.push(`p.judul_artikel ILIKE $${values.length}`);
  }

  // Filter jenis (=)
  if (params.jenis && String(params.jenis).trim() !== "") {
    values.push(String(params.jenis).trim());
    conditions.push(`p.jenis = $${values.length}`);
  }

  // Filter status (=)
  if (
    params.status !== undefined &&
    params.status !== null &&
    String(params.status).trim() !== ""
  ) {
    const statusNum = parseInt(params.status, 10);
    if (!isNaN(statusNum)) {
      values.push(statusNum);
      conditions.push(`p.status = $${values.length}`);
    }
  }

  // Filter tgl_terbit atau rentang tgl_terbit_start / tgl_terbit_end
  if (params.tgl_terbit && String(params.tgl_terbit).trim() !== "") {
    values.push(String(params.tgl_terbit).trim());
    conditions.push(`p.tgl_terbit = $${values.length}`);
  } else {
    if (
      params.tgl_terbit_start &&
      String(params.tgl_terbit_start).trim() !== ""
    ) {
      values.push(String(params.tgl_terbit_start).trim());
      conditions.push(`p.tgl_terbit >= $${values.length}`);
    }
    if (params.tgl_terbit_end && String(params.tgl_terbit_end).trim() !== "") {
      values.push(String(params.tgl_terbit_end).trim());
      conditions.push(`p.tgl_terbit <= $${values.length}`);
    }
  }

  const whereClause = conditions.join(" AND ");

  const queryValues = [...values, limit, offset];
  const limitIdx = queryValues.length - 1;
  const offsetIdx = queryValues.length;

  const selectSql = `
    SELECT 
      p.*, 
      kp.nama_kategori, 
      kp.tingkatan, 
      kp.point,
      (p.user_id = $1) AS is_creator,
      EXISTS (
        SELECT 1 FROM penulis_publikasi pp 
        WHERE pp.publikasi_id = p.publikasi_id AND pp.user_id = $1 AND pp.correspond = true
      ) AS is_corresponding,
      (
        p.user_id = $1 OR EXISTS (
          SELECT 1 FROM penulis_publikasi pp 
          WHERE pp.publikasi_id = p.publikasi_id AND pp.user_id = $1 AND pp.correspond = true
        )
      ) AS is_owner
    FROM tb_publikasi_karya p
    LEFT JOIN kategori_publikasi kp ON kp.id = p.kategori_id
    WHERE ${whereClause}
    ORDER BY ${sortCol} ${sortDir}
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const countTotalSql = `
    SELECT COUNT(*)::int AS count 
    FROM tb_publikasi_karya p 
    WHERE ${whereClause}
  `;

  const countAccSql = `
    SELECT COUNT(*)::int AS count 
    FROM tb_publikasi_karya p 
    WHERE ${whereClause} AND p.status = 1
  `;

  const [dataPublikasi, jumlahData, jumlahDataAcc] = await Promise.all([
    DB.query(selectSql, queryValues),
    DB.query(countTotalSql, values),
    DB.query(countAccSql, values),
  ]);

  res.status(200).json({
    data: dataPublikasi.rows,
    totalData: jumlahData.rows[0].count,
    totalDataAcc: jumlahDataAcc.rows[0].count,
  });
});

// Alias endpoint filter lama menggunakan handler yang sama
exports.filterDataPublikasi = exports.getDataPublikasi;

// ================================================================
// 2. DETAIL DATA PUBLIKASI
// ================================================================
exports.detailDataPublikasi = asyncHandler(async (req, res) => {
  const { publikasiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";

  if (!isValidUUID(publikasiId)) {
    res.status(400);
    throw new Error("publikasiId tidak valid.");
  }

  const findPublikasi = await DB.query(
    `SELECT 
       p.*, 
       kp.nama_kategori, 
       kp.tingkatan, 
       kp.point,
       tp.judul_kegiatan AS judul_penelitian,
       (p.user_id = $2) AS is_creator,
       EXISTS (
         SELECT 1 FROM penulis_publikasi pp 
         WHERE pp.publikasi_id = p.publikasi_id AND pp.user_id = $2 AND pp.correspond = true
       ) AS is_corresponding,
       (
         p.user_id = $2 OR EXISTS (
           SELECT 1 FROM penulis_publikasi pp 
           WHERE pp.publikasi_id = p.publikasi_id AND pp.user_id = $2 AND pp.correspond = true
         )
       ) AS is_owner
     FROM tb_publikasi_karya p
     LEFT JOIN kategori_publikasi kp ON kp.id = p.kategori_id
     LEFT JOIN tb_penelitian tp ON tp.penelitian_id = p.penelitian_id
     WHERE p.publikasi_id = $1 AND p.is_deleted = false`,
    [publikasiId, userLoginId]
  );

  if (!findPublikasi.rows.length) {
    res.status(404);
    throw new Error("Data publikasi tidak ditemukan.");
  }

  const publikasi = findPublikasi.rows[0];

  const penulis = await DB.query(
    `SELECT 
       pp.penulis_id,
       pp.publikasi_id,
       pp.user_id,
       pp.ext_id,
       pp.urutan,
       pp.afiliasi,
       pp.peran,
       pp.correspond,
       COALESCE(dp.nama_lengkap, ext.nama) AS nama_lengkap,
       CASE 
         WHEN pp.user_id IS NOT NULL THEN 'internal'
         ELSE 'eksternal'
       END AS jenis_penulis,
       u.role,
       ext.negara AS negara_external
     FROM penulis_publikasi pp
     LEFT JOIN tb_users u ON u.user_id = pp.user_id
     LEFT JOIN tb_data_pribadi dp ON dp.user_id = u.user_id
     LEFT JOIN kolab_external ext ON ext.ext_id = pp.ext_id
     WHERE pp.publikasi_id = $1
     ORDER BY pp.urutan ASC`,
    [publikasiId]
  );

  // Otorisasi: hanya pembuat, penulis internal, atau admin
  const isCreator = publikasi.user_id === userLoginId;
  const isInternalAuthor = penulis.rows.some((p) => p.user_id === userLoginId);

  if (!isCreator && !isInternalAuthor && !isAdmin) {
    res.status(403);
    throw new Error("Forbidden: Anda tidak memiliki akses ke detail publikasi ini.");
  }

  const findDokumen = await DB.query(
    `SELECT * FROM dokumen_publikasi 
     WHERE publikasi_id = $1 AND deleted_at IS NULL 
     ORDER BY created_at ASC`,
    [publikasiId]
  );

  res.status(200).json({
    data: {
      dataPublikasi: findPublikasi.rows,
      dataPenulis: penulis.rows,
      dataDokumen: findDokumen.rows,
    },
  });
});

// ================================================================
// 3. ADD DATA PUBLIKASI
// ================================================================
exports.addDataPublikasi = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";
  const data = req.body;
  const file = req.file;

  if (!file) {
    res.status(400);
    throw new Error("Please fill in one file.");
  }

  // Validasi field wajib publikasi & dokumen
  if (
    !data.kategori_id ||
    !data.judul_artikel ||
    !data.jenis ||
    !data.kategori_capain ||
    !data.tgl_terbit ||
    !data.nama_dok ||
    !data.keterangan_dok
  ) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("Mohon lengkapi semua field wajib (termasuk kategori capaian).");
  }

  // Validasi nama_jurnal: wajib kecuali jenis termasuk kelompok BUKU
  const kelompokBuku = isBuku(data.jenis);
  if (!kelompokBuku && (!data.nama_jurnal || String(data.nama_jurnal).trim() === "")) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("Nama jurnal wajib diisi untuk kelompok publikasi artikel/jurnal.");
  }

  // Parse dan validasi JSON penulis di awal sebelum transaksi query utama
  let parsedPenulis;
  try {
    const tempClient = await DB.connect();
    try {
      parsedPenulis = await validateAndParsePenulis(data.penulis, tempClient, res);
    } finally {
      tempClient.release();
    }
  } catch (err) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    if (!res.statusCode || res.statusCode === 200) res.status(400);
    throw err;
  }

  // Validasi penelitian_id jika disertakan
  if (data.penelitian_id && String(data.penelitian_id).trim() !== "") {
    const pid = String(data.penelitian_id).trim();
    if (!isValidUUID(pid)) {
      if (file && file.path && (await fs.pathExists(file.path))) {
        await fs.remove(file.path);
      }
      res.status(400);
      throw new Error("penelitian_id harus berupa UUID yang valid.");
    }

    const checkPenelitian = await DB.query(
      `SELECT p.penelitian_id 
       FROM tb_penelitian p 
       LEFT JOIN anggota_penelitian ap ON ap.penelitian_id = p.penelitian_id 
       WHERE p.penelitian_id = $1 
         AND p.is_deleted = false 
         AND ($2 = true OR p.user_id = $3 OR ap.user_id = $3)`,
      [pid, isAdmin, userLoginId]
    );

    if (!checkPenelitian.rows.length) {
      if (file && file.path && (await fs.pathExists(file.path))) {
        await fs.remove(file.path);
      }
      res.status(400);
      throw new Error(
        "Penelitian tidak ditemukan, sudah dihapus, atau Anda tidak memiliki akses ke penelitian tersebut."
      );
    }
  }

  // Bersihkan field DOI (trim, kosong menjadi NULL)
  let cleanDoi = null;
  if (data.doi && String(data.doi).trim() !== "") {
    cleanDoi = String(data.doi).trim();
  }

  // Eksekusi transaksi atomik
  try {
    const savedData = await withTransaction(async (client) => {
      // 1. Siapkan kolom publikasi dari whitelist
      const publikasiPayload = {
        user_id: userLoginId,
        kategori_id: data.kategori_id,
        judul_artikel: data.judul_artikel,
        jenis: data.jenis,
        kategori_capain: data.kategori_capain || null,
        nama_jurnal: data.nama_jurnal || "",
        tautan_jurnal: data.tautan_jurnal || null,
        tgl_terbit: data.tgl_terbit,
        penerbit: data.penerbit || null,
        tautan_eksternal: data.tautan_eksternal || null,
        keterangan: data.keterangan || null,
        penelitian_id:
          data.penelitian_id && String(data.penelitian_id).trim() !== ""
            ? String(data.penelitian_id).trim()
            : null,
        volume: data.volume || null,
        nomor: data.nomor || null,
        halaman: data.halaman || null,
        doi: cleanDoi,
        issn: data.issn || null,
        e_issn: data.e_issn || null,
        isbn: data.isbn || null,
        jumlah_halaman:
          data.jumlah_halaman !== undefined &&
          data.jumlah_halaman !== null &&
          data.jumlah_halaman !== ""
            ? parseInt(data.jumlah_halaman, 10) || null
            : null,
        status: 0,
        is_deleted: false,
        created_at: convertDate(unixTimestamp),
      };

      const keys = Object.keys(publikasiPayload);
      const values = Object.values(publikasiPayload);
      const placeholders = keys.map((_, idx) => `$${idx + 1}`);

      const savePublikasi = await client.query(
        `INSERT INTO tb_publikasi_karya (${keys.join(
          ", "
        )}) VALUES (${placeholders.join(", ")}) RETURNING *`,
        values
      );

      const publikasiId = savePublikasi.rows[0].publikasi_id;

      // 2. Insert Penulis menggunakan for...of + await
      for (const p of parsedPenulis) {
        const hasUser =
          p.user_id !== undefined &&
          p.user_id !== null &&
          String(p.user_id).trim() !== "";

        const authorPayload = {
          publikasi_id: publikasiId,
          user_id: hasUser ? String(p.user_id).trim() : null,
          ext_id: !hasUser ? String(p.ext_id).trim() : null,
          urutan: parseInt(p.urutan, 10),
          afiliasi: p.afiliasi || null,
          peran: p.peran || null,
          correspond: p.correspond === true || p.correspond === "true",
        };

        const authorKeys = Object.keys(authorPayload);
        const authorValues = Object.values(authorPayload);
        const authorPlaceholders = authorKeys.map((_, idx) => `$${idx + 1}`);

        await client.query(
          `INSERT INTO penulis_publikasi (${authorKeys.join(
            ", "
          )}) VALUES (${authorPlaceholders.join(", ")})`,
          authorValues
        );
      }

      // 3. Insert Dokumen Publikasi
      const dokumenPayload = {
        publikasi_id: publikasiId,
        nama_dok: data.nama_dok,
        keterangan_dok: data.keterangan_dok || null,
        tautan_dok: data.tautan_dok || null,
        file: file.filename,
        created_at: convertDate(unixTimestamp),
      };

      const docKeys = Object.keys(dokumenPayload);
      const docValues = Object.values(dokumenPayload);
      const docPlaceholders = docKeys.map((_, idx) => `$${idx + 1}`);

      await client.query(
        `INSERT INTO dokumen_publikasi (${docKeys.join(
          ", "
        )}) VALUES (${docPlaceholders.join(", ")})`,
        docValues
      );

      return savePublikasi.rows[0];
    });

    res.status(201).json({
      message: "Successfull created data.",
      data: savedData,
    });
  } catch (error) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    if (error.code === "23505" && error.constraint?.includes("doi")) {
      res.status(409);
      throw new Error("DOI sudah terdaftar pada publikasi karya lain.");
    }
    throw error;
  }
});

// ================================================================
// 4. EDIT DATA PUBLIKASI
// ================================================================
exports.editDataPublikasi = asyncHandler(async (req, res) => {
  const { publikasiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";
  const data = req.body;
  const file = req.file;

  if (!isValidUUID(publikasiId)) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("publikasiId tidak valid.");
  }

  // Tolak SETIAP request yang mencoba mengubah status
  if (data && "status" in data) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error(
      "Access Denied: Tidak diperkenankan mengubah status publikasi secara manual."
    );
  }

  // Cek data ada (404) SEBELUM membaca baris status
  const findPublikasi = await DB.query(
    "SELECT * FROM tb_publikasi_karya WHERE publikasi_id = $1 AND is_deleted = false",
    [publikasiId]
  );

  if (!findPublikasi.rows.length) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(404);
    throw new Error("Data publikasi tidak ditemukan.");
  }

  const existing = findPublikasi.rows[0];

  // Boleh diedit oleh: Admin, Pembuat (existing.user_id === userLoginId), ATAU Corresponding Author
  let canEdit = isAdmin || existing.user_id === userLoginId;
  if (!canEdit) {
    const corrCheck = await DB.query(
      `SELECT 1 FROM penulis_publikasi 
       WHERE publikasi_id = $1 AND user_id = $2 AND correspond = true 
       LIMIT 1`,
      [publikasiId, userLoginId]
    );
    canEdit = corrCheck.rows.length > 0;
  }

  if (!canEdit) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(403);
    throw new Error(
      "Forbidden: Hanya pembuat publikasi, corresponding author, atau admin yang dapat mengedit."
    );
  }

  // Status 1 (approved) tidak boleh diedit
  if (existing.status === 1) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("Your data already approved.");
  }

  // Status 2 (rejected) kembali menjadi 0 saat diedit
  const newStatus = existing.status === 2 ? 0 : existing.status;

  // Validasi penelitian_id jika diisi
  if (data.penelitian_id && String(data.penelitian_id).trim() !== "") {
    const pid = String(data.penelitian_id).trim();
    if (!isValidUUID(pid)) {
      if (file && file.path && (await fs.pathExists(file.path))) {
        await fs.remove(file.path);
      }
      res.status(400);
      throw new Error("penelitian_id harus berupa UUID yang valid.");
    }

    const checkPenelitian = await DB.query(
      `SELECT p.penelitian_id 
       FROM tb_penelitian p 
       LEFT JOIN anggota_penelitian ap ON ap.penelitian_id = p.penelitian_id 
       WHERE p.penelitian_id = $1 
         AND p.is_deleted = false 
         AND ($2 = true OR p.user_id = $3 OR ap.user_id = $3)`,
      [pid, isAdmin, userLoginId]
    );

    if (!checkPenelitian.rows.length) {
      if (file && file.path && (await fs.pathExists(file.path))) {
        await fs.remove(file.path);
      }
      res.status(400);
      throw new Error(
        "Penelitian tidak ditemukan, sudah dihapus, atau Anda tidak memiliki akses ke penelitian tersebut."
      );
    }
  }

  // Validasi dan parse penulis SEBELUM menghapus penulis lama
  let parsedPenulis = null;
  if (data.penulis !== undefined) {
    try {
      const tempClient = await DB.connect();
      try {
        parsedPenulis = await validateAndParsePenulis(data.penulis, tempClient, res);
      } finally {
        tempClient.release();
      }
    } catch (err) {
      if (file && file.path && (await fs.pathExists(file.path))) {
        await fs.remove(file.path);
      }
      if (!res.statusCode || res.statusCode === 200) res.status(400);
      throw err;
    }
  }

  // Bersihkan DOI
  let cleanDoi = undefined;
  if ("doi" in data) {
    cleanDoi =
      data.doi && String(data.doi).trim() !== "" ? String(data.doi).trim() : null;
  }

  // Jalankan update dalam satu transaksi atomik
  try {
    await withTransaction(async (client) => {
      // 1. Filter kolom update sesuai whitelist
      const updateFields = {};
      for (const col of WHITELIST_PUBLIKASI_COLUMNS) {
        if (col === "doi") {
          if (cleanDoi !== undefined) updateFields.doi = cleanDoi;
        } else if (col === "jumlah_halaman") {
          if (data.jumlah_halaman !== undefined) {
            updateFields.jumlah_halaman =
              data.jumlah_halaman === "" || data.jumlah_halaman === null
                ? null
                : parseInt(data.jumlah_halaman, 10) || null;
          }
        } else if (col === "penelitian_id") {
          if (data.penelitian_id !== undefined) {
            updateFields.penelitian_id =
              data.penelitian_id && String(data.penelitian_id).trim() !== ""
                ? String(data.penelitian_id).trim()
                : null;
          }
        } else if (data[col] !== undefined) {
          updateFields[col] = data[col];
        }
      }

      if (updateFields.kategori_capain !== undefined && String(updateFields.kategori_capain).trim() === "") {
        const err = new Error("Kategori capaian wajib diisi.");
        err.statusCode = 400;
        throw err;
      }

      // Validasi nama_jurnal jika jenis diubah
      const effectiveJenis = updateFields.jenis || existing.jenis;
      const effectiveNamaJurnal =
        updateFields.nama_jurnal !== undefined
          ? updateFields.nama_jurnal
          : existing.nama_jurnal;

      if (!isBuku(effectiveJenis) && (!effectiveNamaJurnal || String(effectiveNamaJurnal).trim() === "")) {
        const err = new Error("Nama jurnal wajib diisi untuk kelompok publikasi artikel/jurnal.");
        err.statusCode = 400;
        throw err;
      }

      updateFields.status = newStatus;
      updateFields.updated_at = convertDate(unixTimestamp);

      const setEntries = Object.entries(updateFields);
      if (setEntries.length > 0) {
        const setClauses = setEntries.map(
          ([key, _], idx) => `${key} = $${idx + 1}`
        );
        const setValues = setEntries.map(([_, val]) => val);
        setValues.push(publikasiId);

        await client.query(
          `UPDATE tb_publikasi_karya SET ${setClauses.join(
            ", "
          )} WHERE publikasi_id = $${setValues.length}`,
          setValues
        );
      }

      // 2. Perbarui Penulis jika payload penulis disertakan
      if (parsedPenulis !== null) {
        await client.query(
          "DELETE FROM penulis_publikasi WHERE publikasi_id = $1",
          [publikasiId]
        );

        for (const p of parsedPenulis) {
          const hasUser =
            p.user_id !== undefined &&
            p.user_id !== null &&
            String(p.user_id).trim() !== "";

          const authorPayload = {
            publikasi_id: publikasiId,
            user_id: hasUser ? String(p.user_id).trim() : null,
            ext_id: !hasUser ? String(p.ext_id).trim() : null,
            urutan: parseInt(p.urutan, 10),
            afiliasi: p.afiliasi || null,
            peran: p.peran || null,
            correspond: p.correspond === true || p.correspond === "true",
          };

          const authorKeys = Object.keys(authorPayload);
          const authorValues = Object.values(authorPayload);
          const authorPlaceholders = authorKeys.map((_, idx) => `$${idx + 1}`);

          await client.query(
            `INSERT INTO penulis_publikasi (${authorKeys.join(
              ", "
            )}) VALUES (${authorPlaceholders.join(", ")})`,
            authorValues
          );
        }
      }

      // 3. Tambahkan Dokumen baru jika disertakan saat edit
      if (data.nama_dok || data.keterangan_dok || data.tautan_dok || file) {
        if (!file) {
          const err = new Error("Please fill in one file.");
          err.statusCode = 400;
          throw err;
        }
        if (!data.nama_dok || !data.keterangan_dok) {
          const err = new Error("Pleas fill in all the required dokumen fields.");
          err.statusCode = 400;
          throw err;
        }

        const docPayload = {
          publikasi_id: publikasiId,
          nama_dok: data.nama_dok,
          keterangan_dok: data.keterangan_dok || null,
          tautan_dok: data.tautan_dok || null,
          file: file.filename,
          created_at: convertDate(unixTimestamp),
        };

        const docKeys = Object.keys(docPayload);
        const docValues = Object.values(docPayload);
        const docPlaceholders = docKeys.map((_, idx) => `$${idx + 1}`);

        await client.query(
          `INSERT INTO dokumen_publikasi (${docKeys.join(
            ", "
          )}) VALUES (${docPlaceholders.join(", ")})`,
          docValues
        );
      }
    });

    res.status(200).json({
      message: "Successfully update data.",
    });
  } catch (error) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    if (error.code === "23505" && error.constraint?.includes("doi")) {
      res.status(409);
      throw new Error("DOI sudah terdaftar pada publikasi karya lain.");
    }
    if (error.statusCode) {
      res.status(error.statusCode);
    }
    throw error;
  }
});

// ================================================================
// 5. DELETE DATA PUBLIKASI (Soft Delete)
// ================================================================
exports.deleteDataPublikasi = asyncHandler(async (req, res) => {
  const { publikasiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";

  if (!isValidUUID(publikasiId)) {
    res.status(400);
    throw new Error("publikasiId tidak valid.");
  }

  await withTransaction(async (client) => {
    const findPublikasi = await client.query(
      `SELECT * FROM tb_publikasi_karya 
       WHERE publikasi_id = $1 AND is_deleted = false 
       FOR UPDATE`,
      [publikasiId]
    );

    if (!findPublikasi.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const publikasi = findPublikasi.rows[0];

    // Hanya pembuat atau admin
    if (!isAdmin && publikasi.user_id !== userLoginId) {
      res.status(403);
      throw new Error("Forbidden: Hanya pembuat publikasi atau admin yang dapat menghapus.");
    }

    // Soft delete
    await client.query(
      `UPDATE tb_publikasi_karya 
       SET is_deleted = true, deleted_at = $1 
       WHERE publikasi_id = $2`,
      [convertDate(unixTimestamp), publikasiId]
    );

    // Jika status sebelumnya 1 (approved), kurangi poin dosen
    if (publikasi.status === 1) {
      const kat = await client.query(
        `SELECT kp.point 
         FROM kategori_publikasi kp 
         WHERE kp.id = $1`,
        [publikasi.kategori_id]
      );

      const point = kat.rows.length ? kat.rows[0].point : 0;
      if (point > 0) {
        const recipients = await getDosenPointRecipients(
          client,
          publikasiId,
          publikasi.user_id
        );

        for (const recipientId of recipients) {
          await client.query(
            `UPDATE tb_data_pribadi 
             SET point_penelitian = GREATEST(0, COALESCE(point_penelitian, 0) - $1),
                 updated_at = $2
             WHERE user_id = $3`,
            [point, convertDate(unixTimestamp), recipientId]
          );
        }
      }
    }
  });

  res.status(200).json({ message: "Data deleted successfully." });
});

// ================================================================
// 6. APPROVE & REJECT STATUS PUBLIKASI
// ================================================================
exports.approveStatusPublikasi = asyncHandler(async (req, res) => {
  const { publikasiId } = req.params;

  if (!isValidUUID(publikasiId)) {
    res.status(400);
    throw new Error("publikasiId tidak valid.");
  }

  await withTransaction(async (client) => {
    const findPublikasi = await client.query(
      `SELECT * FROM tb_publikasi_karya 
       WHERE publikasi_id = $1 AND is_deleted = false 
       FOR UPDATE`,
      [publikasiId]
    );

    if (!findPublikasi.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const publikasi = findPublikasi.rows[0];

    // Jika sudah status 1, balas 409 dan jangan menambah poin
    if (publikasi.status === 1) {
      res.status(409);
      throw new Error("Data publikasi sudah disetujui sebelumnya.");
    }

    // Set status = 1
    await client.query(
      `UPDATE tb_publikasi_karya 
       SET status = 1, updated_at = $1 
       WHERE publikasi_id = $2`,
      [convertDate(unixTimestamp), publikasiId]
    );

    // Tambah poin penuh untuk pembuat dan penulis internal berrole Dosen
    const kat = await client.query(
      `SELECT kp.point FROM kategori_publikasi kp WHERE kp.id = $1`,
      [publikasi.kategori_id]
    );

    const point = kat.rows.length ? kat.rows[0].point : 0;
    if (point > 0) {
      const recipients = await getDosenPointRecipients(
        client,
        publikasiId,
        publikasi.user_id
      );

      for (const recipientId of recipients) {
        await client.query(
          `UPDATE tb_data_pribadi 
           SET point_penelitian = COALESCE(point_penelitian, 0) + $1,
               updated_at = $2
           WHERE user_id = $3`,
          [point, convertDate(unixTimestamp), recipientId]
        );
      }
    }
  });

  res.status(200).json({
    message: "Data has been received.",
  });
});

exports.rejectStatusPublikasi = asyncHandler(async (req, res) => {
  const { publikasiId } = req.params;

  if (!isValidUUID(publikasiId)) {
    res.status(400);
    throw new Error("publikasiId tidak valid.");
  }

  await withTransaction(async (client) => {
    const findPublikasi = await client.query(
      `SELECT * FROM tb_publikasi_karya 
       WHERE publikasi_id = $1 AND is_deleted = false 
       FOR UPDATE`,
      [publikasiId]
    );

    if (!findPublikasi.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const publikasi = findPublikasi.rows[0];

    // Jika status sebelumnya 1, kurangi poin
    if (publikasi.status === 1) {
      const kat = await client.query(
        `SELECT kp.point FROM kategori_publikasi kp WHERE kp.id = $1`,
        [publikasi.kategori_id]
      );

      const point = kat.rows.length ? kat.rows[0].point : 0;
      if (point > 0) {
        const recipients = await getDosenPointRecipients(
          client,
          publikasiId,
          publikasi.user_id
        );

        for (const recipientId of recipients) {
          await client.query(
            `UPDATE tb_data_pribadi 
             SET point_penelitian = GREATEST(0, COALESCE(point_penelitian, 0) - $1),
                 updated_at = $2
             WHERE user_id = $3`,
            [point, convertDate(unixTimestamp), recipientId]
          );
        }
      }
    }

    // Set status = 2
    await client.query(
      `UPDATE tb_publikasi_karya 
       SET status = 2, updated_at = $1 
       WHERE publikasi_id = $2`,
      [convertDate(unixTimestamp), publikasiId]
    );
  });

  res.status(200).json({
    message: "Data has been rejected.",
  });
});

// ================================================================
// 7. ENDPOINT DOKUMEN PUBLIKASI
// ================================================================
exports.addDokumenPublikasi = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";
  const data = req.body;
  const file = req.file;

  if (!file) {
    res.status(400);
    throw new Error("Please fill in one file.");
  }

  if (!data.publikasi_id || !isValidUUID(data.publikasi_id)) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("publikasi_id wajib diisi dan harus berupa UUID valid.");
  }

  const findPublikasi = await DB.query(
    "SELECT * FROM tb_publikasi_karya WHERE publikasi_id = $1 AND is_deleted = false",
    [data.publikasi_id]
  );

  if (!findPublikasi.rows.length) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(404);
    throw new Error("Data Publikasi not found.");
  }

  // Otorisasi: pembuat publikasi, corresponding author, atau admin
  let canManageDoc = isAdmin || findPublikasi.rows[0].user_id === userLoginId;
  if (!canManageDoc) {
    const corrCheck = await DB.query(
      `SELECT 1 FROM penulis_publikasi 
       WHERE publikasi_id = $1 AND user_id = $2 AND correspond = true 
       LIMIT 1`,
      [data.publikasi_id, userLoginId]
    );
    canManageDoc = corrCheck.rows.length > 0;
  }

  if (!canManageDoc) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(403);
    throw new Error(
      "Forbidden: Hanya pembuat publikasi, corresponding author, atau admin yang dapat menambah dokumen."
    );
  }

  if (!data.nama_dok || !data.keterangan_dok) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("Pleas fill in all the required fields.");
  }

  // Whitelist kolom dokumen
  const docPayload = {
    publikasi_id: data.publikasi_id,
    nama_dok: data.nama_dok,
    keterangan_dok: data.keterangan_dok || null,
    tautan_dok: data.tautan_dok || null,
    file: file.filename,
    created_at: convertDate(unixTimestamp),
  };

  const keys = Object.keys(docPayload);
  const values = Object.values(docPayload);
  const placeholders = keys.map((_, idx) => `$${idx + 1}`);

  const saveData = await DB.query(
    `INSERT INTO dokumen_publikasi (${keys.join(
      ", "
    )}) VALUES (${placeholders.join(", ")}) RETURNING *`,
    values
  );

  res.status(201).json({
    message: "Successfull created data.",
    data: saveData.rows[0],
  });
});

exports.detailDokumenPublikasi = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";

  if (!isValidUUID(dokumenId)) {
    res.status(400);
    throw new Error("dokumenId tidak valid.");
  }

  const findDoc = await DB.query(
    `SELECT d.*, p.user_id AS pembuat_id 
     FROM dokumen_publikasi d
     JOIN tb_publikasi_karya p ON p.publikasi_id = d.publikasi_id
     WHERE d.dokumen_id = $1 AND d.deleted_at IS NULL AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findDoc.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const doc = findDoc.rows[0];

  // Otorisasi lihat dokumen: pembuat, penulis internal, atau admin
  const isCreator = doc.pembuat_id === userLoginId;
  const authorCheck = await DB.query(
    `SELECT 1 FROM penulis_publikasi WHERE publikasi_id = $1 AND user_id = $2`,
    [doc.publikasi_id, userLoginId]
  );
  const isInternalAuthor = authorCheck.rows.length > 0;

  if (!isCreator && !isInternalAuthor && !isAdmin) {
    res.status(403);
    throw new Error("Forbidden: Anda tidak memiliki akses ke dokumen ini.");
  }

  res.status(200).json({
    data: doc,
  });
});

exports.editDokumenPublikasi = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";
  const file = req.file;
  const data = req.body;

  if (!isValidUUID(dokumenId)) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(400);
    throw new Error("dokumenId tidak valid.");
  }

  const findDoc = await DB.query(
    `SELECT d.*, p.user_id AS pembuat_id 
     FROM dokumen_publikasi d
     JOIN tb_publikasi_karya p ON p.publikasi_id = d.publikasi_id
     WHERE d.dokumen_id = $1 AND d.deleted_at IS NULL AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findDoc.rows.length) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(404);
    throw new Error("Data not found.");
  }

  const doc = findDoc.rows[0];

  // Otorisasi: pembuat publikasi, corresponding author, atau admin
  let canManageDoc = isAdmin || doc.pembuat_id === userLoginId;
  if (!canManageDoc) {
    const corrCheck = await DB.query(
      `SELECT 1 FROM penulis_publikasi 
       WHERE publikasi_id = $1 AND user_id = $2 AND correspond = true 
       LIMIT 1`,
      [doc.publikasi_id, userLoginId]
    );
    canManageDoc = corrCheck.rows.length > 0;
  }

  if (!canManageDoc) {
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    res.status(403);
    throw new Error(
      "Forbidden: Hanya pembuat publikasi, corresponding author, atau admin yang dapat mengedit dokumen."
    );
  }

  // Whitelist kolom dokumen
  const updatePayload = {};
  if (data.nama_dok !== undefined) updatePayload.nama_dok = data.nama_dok;
  if (data.keterangan_dok !== undefined)
    updatePayload.keterangan_dok = data.keterangan_dok;
  if (data.tautan_dok !== undefined) updatePayload.tautan_dok = data.tautan_dok;

  if (file) {
    updatePayload.file = file.filename;
  }
  updatePayload.updated_at = convertDate(unixTimestamp);

  const entries = Object.entries(updatePayload);
  const setClauses = entries.map(([key, _], idx) => `${key} = $${idx + 1}`);
  const values = entries.map(([_, val]) => val);
  values.push(dokumenId);

  try {
    const updateResult = await DB.query(
      `UPDATE dokumen_publikasi SET ${setClauses.join(
        ", "
      )} WHERE dokumen_id = $${values.length} RETURNING *`,
      values
    );

    // Hapus file lama hanya jika file baru berhasil disimpan di database
    if (file && doc.file) {
      const oldFilePath = path.join(
        "public/dokumen-publikasi-karya",
        doc.file
      );
      if (await fs.pathExists(oldFilePath)) {
        await fs.remove(oldFilePath);
      }
    }

    res.status(200).json({
      message: "Successfully update data.",
      data: updateResult.rows[0],
    });
  } catch (error) {
    // Jika update DB gagal dan ada file baru, hapus file baru tersebut
    if (file && file.path && (await fs.pathExists(file.path))) {
      await fs.remove(file.path);
    }
    throw error;
  }
});

exports.deleteDokumenPublikasi = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";

  if (!isValidUUID(dokumenId)) {
    res.status(400);
    throw new Error("dokumenId tidak valid.");
  }

  const findDoc = await DB.query(
    `SELECT d.*, p.user_id AS pembuat_id 
     FROM dokumen_publikasi d
     JOIN tb_publikasi_karya p ON p.publikasi_id = d.publikasi_id
     WHERE d.dokumen_id = $1 AND d.deleted_at IS NULL AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findDoc.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const doc = findDoc.rows[0];

  // Otorisasi: pembuat publikasi, corresponding author, atau admin
  let canManageDoc = isAdmin || doc.pembuat_id === userLoginId;
  if (!canManageDoc) {
    const corrCheck = await DB.query(
      `SELECT 1 FROM penulis_publikasi 
       WHERE publikasi_id = $1 AND user_id = $2 AND correspond = true 
       LIMIT 1`,
      [doc.publikasi_id, userLoginId]
    );
    canManageDoc = corrCheck.rows.length > 0;
  }

  if (!canManageDoc) {
    res.status(403);
    throw new Error(
      "Forbidden: Hanya pembuat publikasi, corresponding author, atau admin yang dapat menghapus dokumen."
    );
  }

  const filePath = path.join("public/dokumen-publikasi-karya", doc.file);
  if (await fs.pathExists(filePath)) {
    await fs.remove(filePath);
  }

  await DB.query("DELETE FROM dokumen_publikasi WHERE dokumen_id = $1", [
    dokumenId,
  ]);

  res.status(200).json({ message: "Data deleted successfully." });
});

// ================================================================
// 8. OPSI PENELITIAN (Dropdown penelitian_id)
// ================================================================
exports.getOpsiPenelitian = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const isAdmin = req.user && req.user.role === "Admin";

  const result = await DB.query(
    `SELECT DISTINCT p.penelitian_id, p.judul_kegiatan 
     FROM tb_penelitian p 
     LEFT JOIN anggota_penelitian ap ON ap.penelitian_id = p.penelitian_id 
     WHERE p.is_deleted = false 
       AND ($1 = true OR p.user_id = $2 OR ap.user_id = $2)
     ORDER BY p.judul_kegiatan ASC`,
    [isAdmin, userLoginId]
  );

  res.status(200).json({
    data: result.rows,
  });
});
