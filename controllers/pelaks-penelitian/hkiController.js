const asyncHandler = require("express-async-handler");
const DB = require("../../database");
const path = require("path");
const fs = require("fs-extra");
const { unixTimestamp, convertDate } = require("../../utils");

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEFAULT_KATEGORI_HKI_ID = "eef41188-6506-44cc-9dfd-97002d553bf9";

function isValidUUID(id) {
  return typeof id === "string" && UUID_REGEX.test(id.trim());
}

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

function getAllUploadedFiles(req) {
  const files = [];
  const seenPaths = new Set();

  if (Array.isArray(req.files)) {
    for (const f of req.files) {
      if (f && f.path && !seenPaths.has(f.path)) {
        seenPaths.add(f.path);
        files.push(f);
      }
    }
  }
  if (req.file && req.file.path && !seenPaths.has(req.file.path)) {
    seenPaths.add(req.file.path);
    files.push(req.file);
  }
  return files;
}

async function cleanupUploadedFiles(files) {
  if (!Array.isArray(files)) return;
  for (const f of files) {
    if (f && f.path && (await fs.pathExists(f.path))) {
      await fs.remove(f.path).catch(() => {});
    }
  }
}

async function hasHkiAuthorAccess(client, hkiId, creatorUserId, userLoginId, isAdmin) {
  if (isAdmin || creatorUserId === userLoginId) return true;
  const check = await client.query(
    `SELECT 1 FROM penulis_hki
     WHERE hki_id = $1 AND user_id = $2 AND correspond = true
     LIMIT 1`,
    [hkiId, userLoginId]
  );
  return check.rows.length > 0;
}

function parseAndValidatePenulis(rawPenulisInput, res = null) {
  let rawList;
  if (typeof rawPenulisInput === "string") {
    try {
      rawList = JSON.parse(rawPenulisInput);
    } catch {
      if (res) res.status(400);
      throw new Error("Format JSON penulis tidak valid.");
    }
  } else if (Array.isArray(rawPenulisInput)) {
    rawList = rawPenulisInput;
  } else {
    if (res) res.status(400);
    throw new Error("Data penulis wajib diisi.");
  }

  if (!Array.isArray(rawList) || rawList.length === 0) {
    if (res) res.status(400);
    throw new Error("Minimal harus terdapat 1 penulis / inventor pada HKI.");
  }

  const normalized = [];
  const seenInternalIds = new Set();
  const seenExtIds = new Set();
  let correspondCount = 0;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] || {};
    const hasUser = item.user_id && String(item.user_id).trim() !== "";
    const hasExt = item.ext_id && String(item.ext_id).trim() !== "";

    if (!hasUser && !hasExt) continue;

    if (hasUser && hasExt) {
      if (res) res.status(400);
      throw new Error(`Penulis ke-${i + 1} tidak boleh memiliki user_id dan ext_id sekaligus.`);
    }

    let userId = null;
    let extId = null;

    if (hasUser) {
      userId = String(item.user_id).trim();
      if (!isValidUUID(userId)) {
        if (res) res.status(400);
        throw new Error(`ID penulis internal ke-${i + 1} tidak valid.`);
      }
      if (seenInternalIds.has(userId)) {
        if (res) res.status(400);
        throw new Error("Terdapat penulis internal (Dosen/Mahasiswa) yang dipilih lebih dari satu kali.");
      }
      seenInternalIds.add(userId);
    } else {
      extId = String(item.ext_id).trim();
      if (!isValidUUID(extId)) {
        if (res) res.status(400);
        throw new Error(`ID kolaborator eksternal ke-${i + 1} tidak valid.`);
      }
      if (seenExtIds.has(extId)) {
        if (res) res.status(400);
        throw new Error("Terdapat kolaborator eksternal yang dipilih lebih dari satu kali.");
      }
      seenExtIds.add(extId);
    }

    let urutan = i + 1;
    if (item.urutan !== undefined && item.urutan !== null && String(item.urutan).trim() !== "") {
      const parsedUrutan = parseInt(item.urutan, 10);
      if (Number.isInteger(parsedUrutan) && parsedUrutan >= 0) {
        urutan = parsedUrutan;
      }
    }

    const correspond =
      item.correspond === true ||
      item.correspond === "true" ||
      item.correspond === 1 ||
      item.correspond === "1";

    if (correspond) correspondCount += 1;

    normalized.push({
      user_id: userId,
      ext_id: extId,
      urutan,
      afiliasi: item.afiliasi ? String(item.afiliasi).trim() : "",
      peran: item.peran ? String(item.peran).trim() : "Penemu/Inventor",
      correspond,
    });
  }

  if (normalized.length === 0) {
    if (res) res.status(400);
    throw new Error("Minimal harus terdapat 1 penulis / inventor yang valid.");
  }

  if (correspondCount > 1) {
    if (res) res.status(400);
    throw new Error("Hanya boleh terdapat maksimal 1 Corresponding Author.");
  }

  return normalized;
}

async function parseAndValidateHkiDocuments(req, existingDocsMap = null, res = null) {
  const data = req.body;
  const uploadedFiles = getAllUploadedFiles(req);
  const fileByField = new Map();
  for (const f of uploadedFiles) {
    fileByField.set(f.fieldname, f);
  }

  let rawDocs;
  if (typeof data.dokumen === "string") {
    try {
      rawDocs = JSON.parse(data.dokumen);
    } catch {
      if (res) res.status(400);
      throw new Error("Format JSON dokumen tidak valid.");
    }
  } else if (Array.isArray(data.dokumen)) {
    rawDocs = data.dokumen;
  } else {
    if (res) res.status(400);
    throw new Error("Data dokumen harus berupa array.");
  }

  if (!Array.isArray(rawDocs) || rawDocs.length === 0) {
    if (res) res.status(400);
    throw new Error("Minimal harus melampirkan 1 dokumen pendukung.");
  }

  const jenisIdsToCheck = new Set();
  const resolvedDocs = [];

  for (let i = 0; i < rawDocs.length; i++) {
    const item = rawDocs[i] || {};
    const namaDok = String(item.nama_dok || "").trim();
    const keteranganDok =
      item.keterangan_dok !== undefined && item.keterangan_dok !== null
        ? String(item.keterangan_dok).trim()
        : item.keterangan !== undefined && item.keterangan !== null
        ? String(item.keterangan).trim()
        : null;
    const tautanDok = item.tautan_dok ? String(item.tautan_dok).trim() : null;

    let jenisDokumenId = null;
    if (
      item.jenis_dokumen_id !== undefined &&
      item.jenis_dokumen_id !== null &&
      String(item.jenis_dokumen_id).trim() !== ""
    ) {
      const parsedId = parseInt(item.jenis_dokumen_id, 10);
      if (!Number.isInteger(parsedId) || parsedId < 1) {
        if (res) res.status(400);
        throw new Error(`Jenis Dokumen pada dokumen ke-${i + 1} tidak valid.`);
      }
      jenisDokumenId = parsedId;
      jenisIdsToCheck.add(parsedId);
    }

    const dokumenId =
      item.dokumen_id && isValidUUID(item.dokumen_id) ? String(item.dokumen_id).trim() : null;
    const existingDoc =
      existingDocsMap && dokumenId ? existingDocsMap.get(dokumenId) || null : null;

    const matchedFile =
      (item.fileKey && fileByField.get(item.fileKey)) ||
      (i === 0 && !item.fileKey && fileByField.get("file")) ||
      null;

    const effectiveFileName = matchedFile
      ? matchedFile.filename
      : existingDoc
      ? existingDoc.file
      : null;

    const resolvedNama = namaDok || (matchedFile ? matchedFile.originalname : "");
    if (!resolvedNama) {
      if (res) res.status(400);
      throw new Error(`Nama dokumen pada dokumen ke-${i + 1} wajib diisi.`);
    }

    if (!effectiveFileName && !tautanDok) {
      if (res) res.status(400);
      throw new Error(
        `Dokumen ke-${i + 1} ("${resolvedNama}") wajib memiliki File atau Tautan Dokumen.`
      );
    }

    resolvedDocs.push({
      dokumen_id: existingDoc ? dokumenId : null,
      nama_dok: resolvedNama,
      jenis_dokumen_id: jenisDokumenId,
      keterangan_dok: keteranganDok,
      tautan_dok: tautanDok,
      file: effectiveFileName,
      replacedOldFile:
        matchedFile && existingDoc && existingDoc.file ? existingDoc.file : null,
    });
  }

  if (jenisIdsToCheck.size > 0) {
    const idsArr = Array.from(jenisIdsToCheck);
    const checkJenis = await DB.query(
      `SELECT id FROM jenis_dokumen WHERE id = ANY($1::int[])`,
      [idsArr]
    );
    if (checkJenis.rows.length !== idsArr.length) {
      if (res) res.status(400);
      throw new Error("Terdapat pilihan Jenis Dokumen yang tidak ditemukan di master data.");
    }
  }

  return resolvedDocs;
}

async function getDistinctInternalHkiUserIds(client, hkiId, creatorUserId) {
  const userIds = new Set();
  if (creatorUserId && isValidUUID(creatorUserId)) {
    userIds.add(creatorUserId);
  }
  const authorsRes = await client.query(
    `SELECT DISTINCT user_id FROM penulis_hki WHERE hki_id = $1 AND user_id IS NOT NULL`,
    [hkiId]
  );
  for (const row of authorsRes.rows) {
    if (row.user_id) userIds.add(row.user_id);
  }
  return Array.from(userIds);
}

/**
 * Otomatis memetakan kategori_id (poin gamifikasi UCL) berdasarkan jenis_hki
 * apabila kategori_id tidak dikirim atau bernilai placeholder (none).
 */
async function resolveKategoriHkiId(client, requestedKategoriId, jenisHki) {
  const trimmedReq =
    requestedKategoriId && isValidUUID(requestedKategoriId)
      ? String(requestedKategoriId).trim()
      : "";

  if (trimmedReq && trimmedReq !== DEFAULT_KATEGORI_HKI_ID) {
    const check = await client.query("SELECT id FROM kategori_hki WHERE id = $1", [
      trimmedReq,
    ]);
    if (check.rows.length) return trimmedReq;
  }

  const lower = String(jenisHki || "").toLowerCase();
  let targetKategori = "LOKAL";
  if (lower.includes("internasional")) {
    targetKategori = "INTERNASIONAL";
  } else if (lower.includes("nasional") || lower.includes("paten")) {
    targetKategori = "NASIONAL";
  }

  const autoRes = await client.query(
    "SELECT id FROM kategori_hki WHERE UPPER(nama_kategori) = $1 LIMIT 1",
    [targetKategori]
  );
  if (autoRes.rows.length) return autoRes.rows[0].id;

  return trimmedReq || DEFAULT_KATEGORI_HKI_ID;
}

// ==================== KEKAYAAN INTELEKTUAL (HKI) ==========================
exports.addDataHki = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const uploadedFiles = getAllUploadedFiles(req);
  const data = req.body;
  const file = req.file;

  try {
    if ("status" in data && data.status !== undefined && data.status !== "") {
      res.status(400);
      throw new Error("Access Denied.");
    }

    const userCheck = await DB.query(
      "SELECT user_id FROM tb_users WHERE user_id = $1",
      [userLoginId]
    );
    if (!userCheck.rows.length) {
      res.status(404);
      throw new Error("User not found.");
    }

    const judulHki = data.judul_hki
      ? String(data.judul_hki).trim()
      : data.judul
      ? String(data.judul).trim()
      : "";
    const jenisHki = data.jenis_hki ? String(data.jenis_hki).trim() : "";
    const tglTerbit = data.tgl_terbit_hki
      ? String(data.tgl_terbit_hki).trim()
      : data.tanggal
      ? String(data.tanggal).trim()
      : "";

    if (!judulHki || !jenisHki || !tglTerbit) {
      res.status(400);
      throw new Error("Jenis, Judul Karya/Kegiatan, dan Tanggal wajib diisi.");
    }

    const penulisNormalized = parseAndValidatePenulis(data.penulis, res);

    let resolvedDocs = [];
    if (data.dokumen !== undefined) {
      resolvedDocs = await parseAndValidateHkiDocuments(req, null, res);
    } else {
      const tautanDok = data.tautan_dok ? String(data.tautan_dok).trim() : null;
      if (!file && !tautanDok) {
        res.status(400);
        throw new Error("Wajib melampirkan minimal 1 File atau Tautan Dokumen.");
      }
      const namaDok =
        data.nama_dok && String(data.nama_dok).trim() !== ""
          ? String(data.nama_dok).trim()
          : file
          ? file.originalname
          : "";
      if (!namaDok) {
        res.status(400);
        throw new Error("Nama Dokumen wajib diisi.");
      }
      resolvedDocs = [
        {
          dokumen_id: null,
          nama_dok: namaDok,
          jenis_dokumen_id: data.jenis_dokumen_id
            ? parseInt(data.jenis_dokumen_id, 10) || null
            : null,
          keterangan_dok: data.keterangan_dok ? String(data.keterangan_dok).trim() : null,
          tautan_dok: tautanDok,
          file: file ? file.filename : null,
        },
      ];
    }

    let penelitianId = null;
    const rawPenelitianId = data.penelitian_id || data.id_litabmas || "";
    if (rawPenelitianId && String(rawPenelitianId).trim() !== "") {
      if (!isValidUUID(rawPenelitianId)) {
        res.status(400);
        throw new Error("ID Aktivitas Litabmas / Penelitian tidak valid.");
      }
      penelitianId = String(rawPenelitianId).trim();
    }

    let jumlahHalaman = null;
    if (
      data.jumlah_halaman !== undefined &&
      data.jumlah_halaman !== null &&
      String(data.jumlah_halaman).trim() !== ""
    ) {
      const parsedHal = parseInt(data.jumlah_halaman, 10);
      if (isNaN(parsedHal) || parsedHal < 0) {
        res.status(400);
        throw new Error("Jumlah halaman harus berupa angka positif.");
      }
      jumlahHalaman = parsedHal;
    }

    const keteranganVal =
      data.keterangan_hki !== undefined && String(data.keterangan_hki).trim() !== ""
        ? String(data.keterangan_hki).trim()
        : data.keterangan !== undefined && String(data.keterangan).trim() !== ""
        ? String(data.keterangan).trim()
        : null;

    const tautanEksternal =
      data.tautan_eksternal !== undefined && String(data.tautan_eksternal).trim() !== ""
        ? String(data.tautan_eksternal).trim()
        : data.tautan !== undefined && String(data.tautan).trim() !== ""
        ? String(data.tautan).trim()
        : null;

    const convert = convertDate(unixTimestamp);

    const createdRow = await withTransaction(async (client) => {
      const kategoriId = await resolveKategoriHkiId(
        client,
        data.kategori_id,
        jenisHki
      );

      if (penelitianId) {
        const penCheck = await client.query(
          "SELECT penelitian_id FROM tb_penelitian WHERE penelitian_id = $1 AND is_deleted = false",
          [penelitianId]
        );
        if (!penCheck.rows.length) {
          res.status(400);
          throw new Error("Data Aktivitas Litabmas / Penelitian terkait tidak ditemukan.");
        }
      }

      const saveDataHki = await client.query(
        `INSERT INTO tb_hki (
           user_id,
           kategori_id,
           penelitian_id,
           jenis_hki,
           kategori_capain,
           judul_hki,
           tgl_terbit_hki,
           nomor_paten,
           pemberi_paten,
           penerbit,
           isbn,
           jumlah_halaman,
           tautan_eksternal,
           keterangan,
           created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
         ) RETURNING *`,
        [
          userLoginId,
          kategoriId,
          penelitianId,
          jenisHki,
          data.kategori_capain ? String(data.kategori_capain).trim() : null,
          judulHki,
          tglTerbit,
          data.nomor_paten ? String(data.nomor_paten).trim() : null,
          data.pemberi_paten ? String(data.pemberi_paten).trim() : null,
          data.penerbit ? String(data.penerbit).trim() : null,
          data.isbn ? String(data.isbn).trim() : null,
          jumlahHalaman,
          tautanEksternal,
          keteranganVal,
          convert,
        ]
      );

      const hkiId = saveDataHki.rows[0].hki_id;

      for (const penulis of penulisNormalized) {
        await client.query(
          `INSERT INTO penulis_hki (
             hki_id, user_id, ext_id, urutan, afiliasi, peran, correspond
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            hkiId,
            penulis.user_id,
            penulis.ext_id,
            penulis.urutan,
            penulis.afiliasi,
            penulis.peran,
            penulis.correspond,
          ]
        );
      }

      for (const doc of resolvedDocs) {
        await client.query(
          `INSERT INTO dokumen_hki (
             hki_id, nama_dok, jenis_dokumen_id, keterangan_dok, tautan_dok, file, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            hkiId,
            doc.nama_dok,
            doc.jenis_dokumen_id,
            doc.keterangan_dok,
            doc.tautan_dok,
            doc.file,
            convert,
          ]
        );
      }

      return saveDataHki.rows[0];
    });

    res.status(200).json({
      message: "Successfull created data.",
      data: createdRow,
    });
  } catch (err) {
    await cleanupUploadedFiles(uploadedFiles);
    if (!res.statusCode || res.statusCode === 200) res.status(400);
    throw err;
  }
});

exports.getDataHki = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const dataQuery = req.query;

  const page = Math.max(parseInt(dataQuery.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(dataQuery.limit, 10) || 10, 1), 100);
  const offset = (page - 1) * limit;

  const SORT_WHITELIST = {
    hki_id: "h.hki_id",
    status: "h.status",
    judul_hki: "h.judul_hki",
    jenis_hki: "h.jenis_hki",
    tgl_terbit_hki: "h.tgl_terbit_hki",
    created_at: "h.created_at",
  };

  const sortCol = SORT_WHITELIST[dataQuery.sortByName] || "h.created_at";
  const sortDir =
    String(dataQuery.sorting || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";

  const ownershipClause = `
    h.is_deleted = false
    AND (
      h.user_id = $1
      OR EXISTS (
        SELECT 1 FROM penulis_hki ph
        WHERE ph.hki_id = h.hki_id AND ph.user_id = $1
      )
    )
  `;

  const filterClauses = [ownershipClause];
  const params = [userLoginId];

  if (dataQuery.judul_hki && String(dataQuery.judul_hki).trim() !== "") {
    params.push(`%${String(dataQuery.judul_hki).trim()}%`);
    filterClauses.push(`h.judul_hki ILIKE $${params.length}`);
  }

  if (dataQuery.jenis_hki && String(dataQuery.jenis_hki).trim() !== "") {
    params.push(String(dataQuery.jenis_hki).trim());
    filterClauses.push(`LOWER(h.jenis_hki) = LOWER($${params.length})`);
  }

  if (dataQuery.tgl_terbit_hki && String(dataQuery.tgl_terbit_hki).trim() !== "") {
    params.push(String(dataQuery.tgl_terbit_hki).trim());
    filterClauses.push(`h.tgl_terbit_hki = $${params.length}`);
  }

  if (
    dataQuery.status !== undefined &&
    dataQuery.status !== null &&
    String(dataQuery.status).trim() !== ""
  ) {
    const parsedStatus = parseInt(dataQuery.status, 10);
    if (!isNaN(parsedStatus)) {
      params.push(parsedStatus);
      filterClauses.push(`h.status = $${params.length}`);
    }
  }

  const whereSql = filterClauses.join(" AND ");

  const dataParams = [...params, limit, offset];
  const dataSql = `
    SELECT
      h.*,
      kh.nama_kategori,
      kh.kode AS kode_kategori,
      kh.point,
      (h.user_id = $1) AS is_creator,
      EXISTS (
        SELECT 1 FROM penulis_hki ph
        WHERE ph.hki_id = h.hki_id AND ph.user_id = $1 AND ph.correspond = true
      ) AS is_corresponding,
      (
        h.user_id = $1 OR EXISTS (
          SELECT 1 FROM penulis_hki ph
          WHERE ph.hki_id = h.hki_id AND ph.user_id = $1 AND ph.correspond = true
        )
      ) AS is_owner
    FROM tb_hki h
    LEFT JOIN kategori_hki kh ON kh.id = h.kategori_id
    WHERE ${whereSql}
    ORDER BY ${sortCol} ${sortDir}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;

  const countSql = `
    SELECT COUNT(*) AS count
    FROM tb_hki h
    WHERE ${whereSql}
  `;

  const countAccSql = `
    SELECT COUNT(*) AS count
    FROM tb_hki h
    WHERE ${ownershipClause} AND h.status = 1
  `;

  const [dataHki, jumlahData, jumlahDataAcc] = await Promise.all([
    DB.query(dataSql, dataParams),
    DB.query(countSql, params),
    DB.query(countAccSql, [userLoginId]),
  ]);

  res.status(201).json({
    data: dataHki.rows,
    totalData: jumlahData.rows[0].count,
    totalDataAcc: jumlahDataAcc.rows[0].count,
  });
});

exports.detailDataHki = asyncHandler(async (req, res) => {
  const { hkiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  if (!isValidUUID(hkiId)) {
    return res.status(404).json({ message: "Data not found" });
  }

  const findDataHki = await DB.query(
    `SELECT
       h.*,
       kh.kode AS kode_kategori,
       kh.nama_kategori,
       kh.point,
       pen.judul_kegiatan AS judul_penelitian
     FROM tb_hki h
     LEFT JOIN kategori_hki kh ON kh.id = h.kategori_id
     LEFT JOIN tb_penelitian pen ON pen.penelitian_id = h.penelitian_id
     WHERE h.hki_id = $1 AND h.is_deleted = false`,
    [hkiId]
  );

  if (!findDataHki.rows.length) {
    return res.status(404).json({ message: "Data not found" });
  }

  const hkiRow = findDataHki.rows[0];

  const penulisRes = await DB.query(
    `SELECT
       ph.penulis_id,
       ph.hki_id,
       ph.user_id,
       ph.ext_id,
       ph.urutan,
       ph.afiliasi,
       ph.peran,
       ph.correspond,
       u.role,
       COALESCE(dp.nama_lengkap, ke.nama) AS nama_lengkap,
       ke.nama AS nama_external,
       ke.instansi AS instansi_external,
       ke.negara AS negara_external,
       ke.email AS email_external,
       CASE WHEN ph.ext_id IS NOT NULL THEN 'eksternal' ELSE 'internal' END AS jenis_penulis
     FROM penulis_hki ph
     LEFT JOIN tb_users u ON u.user_id = ph.user_id
     LEFT JOIN tb_data_pribadi dp ON dp.user_id = ph.user_id
     LEFT JOIN kolab_external ke ON ke.ext_id = ph.ext_id
     WHERE ph.hki_id = $1
     ORDER BY ph.urutan ASC NULLS LAST, ph.penulis_id ASC`,
    [hkiId]
  );

  const isInternalAuthor = penulisRes.rows.some((p) => p.user_id === userLoginId);
  const isCreator = hkiRow.user_id === userLoginId;

  if (!isAdmin && !isCreator && !isInternalAuthor) {
    return res.status(403).json({ message: "Anda tidak memiliki akses ke data HKI ini." });
  }

  const findDataDokumen = await DB.query(
    `SELECT
       dh.*,
       jd.nama AS nama_jenis_dokumen
     FROM dokumen_hki dh
     LEFT JOIN jenis_dokumen jd ON jd.id = dh.jenis_dokumen_id
     WHERE dh.hki_id = $1
     ORDER BY dh.created_at ASC NULLS LAST, dh.dokumen_id ASC`,
    [hkiId]
  );

  const isCorresponding = penulisRes.rows.some(
    (p) => p.user_id === userLoginId && Boolean(p.correspond)
  );

  const enrichedRow = {
    ...hkiRow,
    is_owner: isAdmin || isCreator || isCorresponding,
    is_creator: isCreator,
    is_corresponding: isCorresponding,
  };

  res.status(201).json({
    data: {
      dataHki: [enrichedRow],
      dataPenulis: penulisRes.rows,
      dataDokumen: findDataDokumen.rows,
    },
  });
});

exports.deleteHki = asyncHandler(async (req, res) => {
  const { hkiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  if (!isValidUUID(hkiId)) {
    res.status(404);
    throw new Error("Data not found.");
  }

  await withTransaction(async (client) => {
    const findData = await client.query(
      "SELECT * FROM tb_hki WHERE hki_id = $1 AND is_deleted = false FOR UPDATE",
      [hkiId]
    );

    if (!findData.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const hkiRow = findData.rows[0];
    const allowed = await hasHkiAuthorAccess(
      client,
      hkiId,
      hkiRow.user_id,
      userLoginId,
      isAdmin
    );
    if (!allowed) {
      res.status(403);
      throw new Error("Anda tidak memiliki hak untuk menghapus HKI ini.");
    }

    const convert = convertDate(unixTimestamp);

    await client.query(
      "UPDATE tb_hki SET is_deleted = true, deleted_at = $1 WHERE hki_id = $2",
      [convert, hkiId]
    );

    if (hkiRow.status == 1) {
      const katRes = await client.query(
        "SELECT point FROM kategori_hki WHERE id = $1",
        [hkiRow.kategori_id]
      );
      const point = Number(katRes.rows[0]?.point || 0);
      if (point > 0) {
        const targetUsers = await getDistinctInternalHkiUserIds(
          client,
          hkiId,
          hkiRow.user_id
        );
        if (targetUsers.length > 0) {
          await client.query(
            `UPDATE tb_data_pribadi
             SET point_penelitian = GREATEST(COALESCE(point_penelitian, 0) - $1, 0)
             WHERE user_id = ANY($2::uuid[])`,
            [point, targetUsers]
          );
        }
      }
    }
  });

  res.status(200).json({ message: "Data deleted successfully." });
});

exports.editDataHki = asyncHandler(async (req, res) => {
  const { hkiId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const data = req.body;
  const uploadedFiles = getAllUploadedFiles(req);
  const file = req.file;

  if (!isValidUUID(hkiId)) {
    await cleanupUploadedFiles(uploadedFiles);
    return res.status(404).json({ message: "Data not found" });
  }

  if ("status" in data && data.status !== undefined && data.status !== "") {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(400);
    throw new Error("Access Denied.");
  }

  const findDataHki = await DB.query(
    "SELECT * FROM tb_hki WHERE hki_id = $1 AND is_deleted = false",
    [hkiId]
  );

  if (!findDataHki.rows.length) {
    await cleanupUploadedFiles(uploadedFiles);
    return res.status(404).json({ message: "Data not found" });
  }

  const currentHki = findDataHki.rows[0];

  const allowed = await hasHkiAuthorAccess(
    DB,
    hkiId,
    currentHki.user_id,
    userLoginId,
    isAdmin
  );
  if (!allowed) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(403);
    throw new Error("Anda tidak memiliki akses untuk mengubah data HKI ini.");
  }

  if (currentHki.status == 1) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(400);
    throw new Error("Your data already approved.");
  }

  const existingDocsRes = await DB.query(
    "SELECT * FROM dokumen_hki WHERE hki_id = $1",
    [hkiId]
  );
  const existingDocsMap = new Map();
  for (const row of existingDocsRes.rows) {
    existingDocsMap.set(row.dokumen_id, row);
  }

  let penulisNormalized = null;
  let resolvedDocs = null;

  try {
    if (data.penulis !== undefined) {
      penulisNormalized = parseAndValidatePenulis(data.penulis, res);
    }

    if (data.dokumen !== undefined) {
      resolvedDocs = await parseAndValidateHkiDocuments(req, existingDocsMap, res);
    }
  } catch (valErr) {
    await cleanupUploadedFiles(uploadedFiles);
    if (!res.statusCode || res.statusCode === 200) res.status(400);
    throw valErr;
  }

  const statusValue = currentHki.status === 2 ? 0 : currentHki.status;

  let penelitianId = currentHki.penelitian_id;
  if (data.penelitian_id !== undefined) {
    if (!data.penelitian_id || String(data.penelitian_id).trim() === "") {
      penelitianId = null;
    } else if (isValidUUID(data.penelitian_id)) {
      penelitianId = String(data.penelitian_id).trim();
    } else {
      await cleanupUploadedFiles(uploadedFiles);
      res.status(400);
      throw new Error("ID Penelitian terkait tidak valid.");
    }
  }

  let jumlahHalaman = currentHki.jumlah_halaman;
  if (data.jumlah_halaman !== undefined) {
    if (data.jumlah_halaman === null || String(data.jumlah_halaman).trim() === "") {
      jumlahHalaman = null;
    } else {
      const parsedHal = parseInt(data.jumlah_halaman, 10);
      if (isNaN(parsedHal) || parsedHal < 0) {
        await cleanupUploadedFiles(uploadedFiles);
        res.status(400);
        throw new Error("Jumlah halaman harus berupa angka positif.");
      }
      jumlahHalaman = parsedHal;
    }
  }

  const kategoriId =
    data.kategori_id && isValidUUID(data.kategori_id)
      ? String(data.kategori_id).trim()
      : currentHki.kategori_id;

  const judulHki =
    data.judul_hki !== undefined ? String(data.judul_hki).trim() : currentHki.judul_hki;
  const jenisHki =
    data.jenis_hki !== undefined ? String(data.jenis_hki).trim() : currentHki.jenis_hki;
  const tglTerbit =
    data.tgl_terbit_hki !== undefined
      ? String(data.tgl_terbit_hki).trim()
      : currentHki.tgl_terbit_hki;

  if (!judulHki || !jenisHki || !tglTerbit) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(400);
    throw new Error("Jenis HKI, Judul HKI, dan Tanggal Terbit wajib diisi.");
  }

  const keteranganVal =
    data.keterangan_hki !== undefined
      ? String(data.keterangan_hki).trim() || null
      : data.keterangan !== undefined
      ? String(data.keterangan).trim() || null
      : currentHki.keterangan;

  const convert = convertDate(unixTimestamp);
  const filesToDeleteAfterCommit = [];

  try {
    await withTransaction(async (client) => {
      const resolvedKatId = await resolveKategoriHkiId(
        client,
        data.kategori_id || currentHki.kategori_id,
        jenisHki
      );

      const resolvedTautanEksternal =
        data.tautan_eksternal !== undefined
          ? String(data.tautan_eksternal).trim() || null
          : data.tautan !== undefined
          ? String(data.tautan).trim() || null
          : currentHki.tautan_eksternal;

      await client.query(
        `UPDATE tb_hki
         SET kategori_id = $1,
             penelitian_id = $2,
             jenis_hki = $3,
             kategori_capain = $4,
             judul_hki = $5,
             tgl_terbit_hki = $6,
             nomor_paten = $7,
             pemberi_paten = $8,
             penerbit = $9,
             isbn = $10,
             jumlah_halaman = $11,
             tautan_eksternal = $12,
             keterangan = $13,
             status = $14,
             updated_at = $15
         WHERE hki_id = $16`,
        [
          resolvedKatId,
          penelitianId,
          jenisHki,
          data.kategori_capain !== undefined
            ? String(data.kategori_capain).trim() || null
            : currentHki.kategori_capain,
          judulHki,
          tglTerbit,
          data.nomor_paten !== undefined
            ? String(data.nomor_paten).trim() || null
            : currentHki.nomor_paten,
          data.pemberi_paten !== undefined
            ? String(data.pemberi_paten).trim() || null
            : currentHki.pemberi_paten,
          data.penerbit !== undefined
            ? String(data.penerbit).trim() || null
            : currentHki.penerbit,
          data.isbn !== undefined ? String(data.isbn).trim() || null : currentHki.isbn,
          jumlahHalaman,
          resolvedTautanEksternal,
          keteranganVal,
          statusValue,
          convert,
          hkiId,
        ]
      );

      if (penulisNormalized !== null) {
        await client.query("DELETE FROM penulis_hki WHERE hki_id = $1", [hkiId]);
        for (const penulis of penulisNormalized) {
          await client.query(
            `INSERT INTO penulis_hki (
               hki_id, user_id, ext_id, urutan, afiliasi, peran, correspond
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              hkiId,
              penulis.user_id,
              penulis.ext_id,
              penulis.urutan,
              penulis.afiliasi,
              penulis.peran,
              penulis.correspond,
            ]
          );
        }
      }

      if (resolvedDocs !== null) {
        const keptDocIds = new Set();
        for (const doc of resolvedDocs) {
          if (doc.dokumen_id) {
            keptDocIds.add(doc.dokumen_id);
            await client.query(
              `UPDATE dokumen_hki
               SET nama_dok = $1,
                   jenis_dokumen_id = $2,
                   keterangan_dok = $3,
                   tautan_dok = $4,
                   file = $5,
                   updated_at = $6
               WHERE dokumen_id = $7 AND hki_id = $8`,
              [
                doc.nama_dok,
                doc.jenis_dokumen_id,
                doc.keterangan_dok,
                doc.tautan_dok,
                doc.file,
                convert,
                doc.dokumen_id,
                hkiId,
              ]
            );
            if (doc.replacedOldFile) {
              filesToDeleteAfterCommit.push(doc.replacedOldFile);
            }
          } else {
            await client.query(
              `INSERT INTO dokumen_hki (
                 hki_id, nama_dok, jenis_dokumen_id, keterangan_dok, tautan_dok, file, created_at
               ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [
                hkiId,
                doc.nama_dok,
                doc.jenis_dokumen_id,
                doc.keterangan_dok,
                doc.tautan_dok,
                doc.file,
                convert,
              ]
            );
          }
        }

        for (const [oldDocId, oldDocRow] of existingDocsMap.entries()) {
          if (!keptDocIds.has(oldDocId)) {
            await client.query(
              "DELETE FROM dokumen_hki WHERE dokumen_id = $1 AND hki_id = $2",
              [oldDocId, hkiId]
            );
            if (oldDocRow.file) {
              filesToDeleteAfterCommit.push(oldDocRow.file);
            }
          }
        }
      } else if (data.nama_dok || data.keterangan_dok || data.tautan_dok || file) {
        const tautanDok = data.tautan_dok ? String(data.tautan_dok).trim() : null;
        if (!file && !tautanDok) {
          res.status(400);
          throw new Error("Wajib melampirkan File atau Tautan Dokumen.");
        }
        const namaDok =
          data.nama_dok && String(data.nama_dok).trim() !== ""
            ? String(data.nama_dok).trim()
            : file
            ? file.originalname
            : "";
        if (!namaDok) {
          res.status(400);
          throw new Error("Nama Dokumen wajib diisi.");
        }
        await client.query(
          `INSERT INTO dokumen_hki (
             hki_id, nama_dok, jenis_dokumen_id, keterangan_dok, tautan_dok, file, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            hkiId,
            namaDok,
            data.jenis_dokumen_id ? parseInt(data.jenis_dokumen_id, 10) || null : null,
            data.keterangan_dok ? String(data.keterangan_dok).trim() : null,
            tautanDok,
            file ? file.filename : null,
            convert,
          ]
        );
      }
    });

    for (const oldFileName of filesToDeleteAfterCommit) {
      const oldPath = path.join("public/dokumen-hki", oldFileName);
      if (await fs.pathExists(oldPath)) {
        await fs.remove(oldPath).catch(() => {});
      }
    }

    res.status(201).json({
      message: "Successfully update data.",
    });
  } catch (err) {
    await cleanupUploadedFiles(uploadedFiles);
    if (!res.statusCode || res.statusCode === 200) res.status(400);
    throw err;
  }
});

exports.approveStatusHki = asyncHandler(async (req, res) => {
  const { hkiId } = req.params;

  if (!isValidUUID(hkiId)) {
    res.status(404);
    throw new Error("Data not found.");
  }

  await withTransaction(async (client) => {
    const findData = await client.query(
      "SELECT * FROM tb_hki WHERE hki_id = $1 AND is_deleted = false FOR UPDATE",
      [hkiId]
    );

    if (!findData.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const hkiRow = findData.rows[0];
    if (hkiRow.status == 1) {
      res.status(400);
      throw new Error("Data HKI sudah berstatus disetujui.");
    }

    const convert = convertDate(unixTimestamp);
    await client.query(
      "UPDATE tb_hki SET status = 1, updated_at = $1 WHERE hki_id = $2",
      [convert, hkiId]
    );

    const katRes = await client.query(
      "SELECT point FROM kategori_hki WHERE id = $1",
      [hkiRow.kategori_id]
    );
    const point = Number(katRes.rows[0]?.point || 0);

    if (point > 0) {
      const targetUsers = await getDistinctInternalHkiUserIds(
        client,
        hkiId,
        hkiRow.user_id
      );
      if (targetUsers.length > 0) {
        await client.query(
          `UPDATE tb_data_pribadi
           SET point_penelitian = COALESCE(point_penelitian, 0) + $1
           WHERE user_id = ANY($2::uuid[])`,
          [point, targetUsers]
        );
      }
    }
  });

  res.status(201).json({
    message: "Data has been received.",
  });
});

exports.rejectStatusHki = asyncHandler(async (req, res) => {
  const { hkiId } = req.params;

  if (!isValidUUID(hkiId)) {
    res.status(404);
    throw new Error("Data not found.");
  }

  await withTransaction(async (client) => {
    const findData = await client.query(
      "SELECT * FROM tb_hki WHERE hki_id = $1 AND is_deleted = false FOR UPDATE",
      [hkiId]
    );

    if (!findData.rows.length) {
      res.status(404);
      throw new Error("Data not found.");
    }

    const hkiRow = findData.rows[0];
    const wasApproved = hkiRow.status == 1;

    const convert = convertDate(unixTimestamp);
    await client.query(
      "UPDATE tb_hki SET status = 2, updated_at = $1 WHERE hki_id = $2",
      [convert, hkiId]
    );

    if (wasApproved) {
      const katRes = await client.query(
        "SELECT point FROM kategori_hki WHERE id = $1",
        [hkiRow.kategori_id]
      );
      const point = Number(katRes.rows[0]?.point || 0);
      if (point > 0) {
        const targetUsers = await getDistinctInternalHkiUserIds(
          client,
          hkiId,
          hkiRow.user_id
        );
        if (targetUsers.length > 0) {
          await client.query(
            `UPDATE tb_data_pribadi
             SET point_penelitian = GREATEST(COALESCE(point_penelitian, 0) - $1, 0)
             WHERE user_id = ANY($2::uuid[])`,
            [point, targetUsers]
          );
        }
      }
    }
  });

  res.status(201).json({
    message: "Data has been rejected.",
  });
});

exports.filterDataHki = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const source = { ...req.query, ...req.body };

  const params = [userLoginId];
  const clauses = [
    `h.is_deleted = false`,
    `(h.user_id = $1 OR EXISTS (SELECT 1 FROM penulis_hki ph WHERE ph.hki_id = h.hki_id AND ph.user_id = $1))`,
  ];

  if (source.judul_hki) {
    params.push(`%${String(source.judul_hki).trim()}%`);
    clauses.push(`h.judul_hki ILIKE $${params.length}`);
  }
  if (source.jenis_hki) {
    params.push(String(source.jenis_hki).trim());
    clauses.push(`LOWER(h.jenis_hki) = LOWER($${params.length})`);
  }
  if (source.tgl_terbit_hki) {
    params.push(String(source.tgl_terbit_hki).trim());
    clauses.push(`h.tgl_terbit_hki = $${params.length}`);
  }
  if (source.status !== undefined && source.status !== null && source.status !== "") {
    const parsedStatus = parseInt(source.status, 10);
    if (!isNaN(parsedStatus)) {
      params.push(parsedStatus);
      clauses.push(`h.status = $${params.length}`);
    }
  }

  const findData = await DB.query(
    `SELECT h.*, kh.nama_kategori, kh.point
     FROM tb_hki h
     LEFT JOIN kategori_hki kh ON kh.id = h.kategori_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY h.created_at DESC`,
    params
  );

  res.status(201).json({
    data: findData.rows,
  });
});

// ==================== DOCUMENT HKI ======================
exports.addDokumenHki = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const data = req.body;
  const file = req.file;
  const tautan = data.tautan_dok ? String(data.tautan_dok).trim() : "";

  if (!file && !tautan) {
    res.status(400);
    throw new Error("Wajib mengisi minimal File atau Tautan Dokumen.");
  }

  if (!isValidUUID(data.hki_id)) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(404);
    throw new Error("Data HKI not found.");
  }

  const findDataHki = await DB.query(
    "SELECT * FROM tb_hki WHERE hki_id = $1 AND is_deleted = false",
    [data.hki_id]
  );

  if (!findDataHki.rows.length) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(404);
    throw new Error("Data HKI not found.");
  }

  const allowed = await hasHkiAuthorAccess(
    DB,
    data.hki_id,
    findDataHki.rows[0].user_id,
    userLoginId,
    isAdmin
  );
  if (!allowed) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(403);
    throw new Error("Anda tidak memiliki akses untuk menambah dokumen pada HKI ini.");
  }

  const namaDok = data.nama_dok
    ? String(data.nama_dok).trim()
    : file
    ? file.originalname
    : "";
  if (!namaDok) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(400);
    throw new Error("Nama Dokumen wajib diisi.");
  }

  let parsedJenisId = null;
  if (
    data.jenis_dokumen_id !== undefined &&
    data.jenis_dokumen_id !== null &&
    String(data.jenis_dokumen_id).trim() !== ""
  ) {
    const numId = parseInt(data.jenis_dokumen_id, 10);
    if (!Number.isInteger(numId) || numId < 1) {
      if (file && file.path) await fs.remove(file.path).catch(() => {});
      res.status(400);
      throw new Error("Jenis Dokumen tidak valid.");
    }
    parsedJenisId = numId;
  }

  const keteranganDok =
    data.keterangan_dok !== undefined
      ? String(data.keterangan_dok).trim() || null
      : data.keterangan !== undefined
      ? String(data.keterangan).trim() || null
      : null;

  const convert = convertDate(unixTimestamp);

  const saveData = await DB.query(
    `INSERT INTO dokumen_hki
       (hki_id, nama_dok, jenis_dokumen_id, keterangan_dok, tautan_dok, file, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      data.hki_id,
      namaDok,
      parsedJenisId,
      keteranganDok,
      tautan || null,
      file ? file.filename : null,
      convert,
    ]
  );

  res.status(200).json({
    message: "Successfull created data.",
    data: saveData.rows[0],
  });
});

exports.detailDokumenHki = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;

  if (!isValidUUID(dokumenId)) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const findDataDokumen = await DB.query(
    `SELECT dh.*, jd.nama AS nama_jenis_dokumen
     FROM dokumen_hki dh
     LEFT JOIN jenis_dokumen jd ON jd.id = dh.jenis_dokumen_id
     WHERE dh.dokumen_id = $1`,
    [dokumenId]
  );

  if (!findDataDokumen.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  res.status(201).json({
    data: findDataDokumen.rows[0],
  });
});

exports.deleteDokumenHki = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  if (!isValidUUID(dokumenId)) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const findData = await DB.query(
    `SELECT dh.*, h.user_id AS hki_creator_id
     FROM dokumen_hki dh
     JOIN tb_hki h ON h.hki_id = dh.hki_id
     WHERE dh.dokumen_id = $1`,
    [dokumenId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const docRow = findData.rows[0];
  const allowed = await hasHkiAuthorAccess(
    DB,
    docRow.hki_id,
    docRow.hki_creator_id,
    userLoginId,
    isAdmin
  );
  if (!allowed) {
    res.status(403);
    throw new Error("Anda tidak memiliki akses untuk menghapus dokumen ini.");
  }

  const countRes = await DB.query(
    "SELECT COUNT(*)::int AS cnt FROM dokumen_hki WHERE hki_id = $1",
    [docRow.hki_id]
  );
  if (countRes.rows[0].cnt <= 1) {
    res.status(400);
    throw new Error("Minimal harus menyisakan 1 dokumen pada HKI ini.");
  }

  await DB.query("DELETE FROM dokumen_hki WHERE dokumen_id = $1", [dokumenId]);

  if (docRow.file) {
    await fs.remove(path.join("public/dokumen-hki", docRow.file)).catch(() => {});
  }

  res.status(200).json({ message: "Data deleted successfully." });
});

exports.editDokumenHki = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const file = req.file;
  const data = req.body;

  if (!isValidUUID(dokumenId)) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(404);
    throw new Error("Data not found.");
  }

  const findData = await DB.query(
    `SELECT dh.*, h.user_id AS hki_creator_id
     FROM dokumen_hki dh
     JOIN tb_hki h ON h.hki_id = dh.hki_id
     WHERE dh.dokumen_id = $1`,
    [dokumenId]
  );

  if (!findData.rows.length) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(404);
    throw new Error("Data not found.");
  }

  const existing = findData.rows[0];
  const allowed = await hasHkiAuthorAccess(
    DB,
    existing.hki_id,
    existing.hki_creator_id,
    userLoginId,
    isAdmin
  );
  if (!allowed) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(403);
    throw new Error("Anda tidak memiliki akses untuk mengubah dokumen ini.");
  }

  const finalNamaDok =
    data.nama_dok !== undefined ? String(data.nama_dok).trim() : existing.nama_dok;
  if (!finalNamaDok) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(400);
    throw new Error("Nama Dokumen wajib diisi.");
  }

  let finalJenisId = existing.jenis_dokumen_id;
  if (data.jenis_dokumen_id !== undefined) {
    if (data.jenis_dokumen_id === null || String(data.jenis_dokumen_id).trim() === "") {
      finalJenisId = null;
    } else {
      const parsed = parseInt(data.jenis_dokumen_id, 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        if (file && file.path) await fs.remove(file.path).catch(() => {});
        res.status(400);
        throw new Error("Jenis Dokumen tidak valid.");
      }
      finalJenisId = parsed;
    }
  }

  const finalKeterangan =
    data.keterangan_dok !== undefined
      ? String(data.keterangan_dok).trim() || null
      : data.keterangan !== undefined
      ? String(data.keterangan).trim() || null
      : existing.keterangan_dok;

  const finalTautan =
    data.tautan_dok !== undefined
      ? String(data.tautan_dok).trim() || null
      : existing.tautan_dok;

  const finalFile = file ? file.filename : existing.file;

  if (!finalFile && !finalTautan) {
    if (file && file.path) await fs.remove(file.path).catch(() => {});
    res.status(400);
    throw new Error("Dokumen wajib memiliki minimal File atau Tautan Dokumen.");
  }

  const convert = convertDate(unixTimestamp);

  const saveData = await DB.query(
    `UPDATE dokumen_hki
     SET nama_dok = $1,
         jenis_dokumen_id = $2,
         keterangan_dok = $3,
         tautan_dok = $4,
         file = $5,
         updated_at = $6
     WHERE dokumen_id = $7
     RETURNING *`,
    [
      finalNamaDok,
      finalJenisId,
      finalKeterangan,
      finalTautan,
      finalFile,
      convert,
      existing.dokumen_id,
    ]
  );

  if (file && existing.file && existing.file !== file.filename) {
    await fs.remove(path.join("public/dokumen-hki", existing.file)).catch(() => {});
  }

  res.status(201).json({
    message: "Successfully update data.",
    data: saveData.rows[0],
  });
});
// ==================== END DOCUMENT HKI ==================
