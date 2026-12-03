const asyncHandler = require("express-async-handler");
const DB = require("../../database");
const path = require("path");
const fs = require("fs-extra");
const { unixTimestamp, convertDate } = require("../../utils");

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

const isValidUUIDHelper = (id) =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim());

/**
 * Hak kelola Penelitian (Edit, Tambah/Edit/Hapus Dokumen, Hapus Penelitian):
 * HANYA Admin, Pembuat (tb_penelitian.user_id), atau Ketua Penelitian (peran = 'ketua').
 * Anggota biasa hanya memiliki akses lihat.
 */
async function hasPenelitianManageAccess(
  client,
  penelitianId,
  creatorUserId,
  userLoginId,
  isAdmin
) {
  if (isAdmin || creatorUserId === userLoginId) return true;
  const check = await client.query(
    `SELECT 1 FROM anggota_penelitian
     WHERE penelitian_id = $1 AND user_id = $2 AND LOWER(TRIM(peran)) = 'ketua'
     LIMIT 1`,
    [penelitianId, userLoginId]
  );
  return check.rows.length > 0;
}

async function parseAndValidatePenelitianDocs(req, existingDocsMap = null, res = null) {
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

  const resolved = [];
  for (let i = 0; i < rawDocs.length; i++) {
    const item = rawDocs[i] || {};
    const namaDok = String(item.nama_dok || "").trim();
    const keteranganVal = String(item.keterangan ?? item.keterangan_dok ?? "").trim() || "-";
    const tautanDok = item.tautan_dok ? String(item.tautan_dok).trim() : null;

    let jenisDokumenId = null;
    if (
      item.jenis_dokumen_id !== undefined &&
      item.jenis_dokumen_id !== null &&
      String(item.jenis_dokumen_id).trim() !== ""
    ) {
      const parsedId = parseInt(item.jenis_dokumen_id, 10);
      if (!isNaN(parsedId)) jenisDokumenId = parsedId;
    }

    const dokumenId =
      item.dokumen_id && isValidUUIDHelper(item.dokumen_id)
        ? String(item.dokumen_id).trim()
        : null;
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
        `Dokumen "${resolvedNama}" wajib menyertakan file unggahan atau tautan dokumen.`
      );
    }

    resolved.push({
      dokumen_id: existingDoc ? existingDoc.dokumen_id : null,
      nama_dok: resolvedNama,
      jenis_dokumen_id: jenisDokumenId,
      keterangan: keteranganVal,
      tautan_dok: tautanDok,
      file: effectiveFileName,
      replacedOldFile:
        matchedFile && existingDoc && existingDoc.file ? existingDoc.file : null,
    });
  }

  return resolved;
}

// ====================  PENELITIAN ==========================
exports.addDataPenelitian = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const uploadedFiles = getAllUploadedFiles(req);

  const user = await DB.query("SELECT * FROM tb_users WHERE user_id = $1", [
    userLoginId,
  ]);

  if (user.rows.length) {
    const data = req.body;
    const file = req.file;

    if (
      !data.kategori_id ||
      !data.judul_kegiatan ||
      !data.lokasi_kegiatan ||
      !data.tahun_usulan ||
      !data.tahun_kegiatan ||
      !data.tahun_pelaksanaan ||
      !data.lama_kegiatan ||
      !data.anggota_penelitian
    ) {
      await cleanupUploadedFiles(uploadedFiles);
      res.status(400);
      throw new Error("Pleas fill in all the required fields.");
    }

    let resolvedDocs = [];
    try {
      if (data.dokumen !== undefined) {
        resolvedDocs = await parseAndValidatePenelitianDocs(req, null, res);
      } else {
        const tautanDok = data.tautan_dok ? String(data.tautan_dok).trim() : null;
        if (!file && !tautanDok) {
          res.status(400);
          throw new Error("Please fill in one file or tautan dokumen.");
        }
        const namaDok =
          data.nama_dok && String(data.nama_dok).trim() !== ""
            ? String(data.nama_dok).trim()
            : file
            ? file.originalname
            : "";
        if (!namaDok) {
          res.status(400);
          throw new Error("Nama dokumen wajib diisi.");
        }
        resolvedDocs = [
          {
            dokumen_id: null,
            nama_dok: namaDok,
            jenis_dokumen_id: data.jenis_dokumen_id ? parseInt(data.jenis_dokumen_id, 10) || null : null,
            keterangan: (data.keterangan || data.keterangan_dok || "-").trim(),
            tautan_dok: tautanDok,
            file: file ? file.filename : null,
          },
        ];
      }
    } catch (docErr) {
      await cleanupUploadedFiles(uploadedFiles);
      if (!res.statusCode || res.statusCode === 200) res.status(400);
      throw docErr;
    }

    const isValidUUID = isValidUUIDHelper;

    let anggotaList = [];
    try {
      anggotaList =
        typeof data.anggota_penelitian === "string"
          ? JSON.parse(data.anggota_penelitian)
          : data.anggota_penelitian;
    } catch (err) {
      anggotaList = [];
    }

    const validAnggota = Array.isArray(anggotaList)
      ? anggotaList.filter((a) => a && (isValidUUID(a.user_id) || isValidUUID(a.ext_id)))
      : [];

    if (validAnggota.length === 0) {
      await cleanupUploadedFiles(uploadedFiles);
      res.status(400);
      throw new Error(
        "Anggota penelitian wajib diisi minimal 1 orang dan harus dipilih dari akun yang valid (tidak boleh kosong)."
      );
    }

    const penelitian = {
      kategori_id: data.kategori_id,
      judul_kegiatan: data.judul_kegiatan,
      kelompok_bidang: data.kelompok_bidang || null,
      kelompok_bidang_id: data.kelompok_bidang_id ? parseInt(data.kelompok_bidang_id) : null,
      skim_id: data.skim_id ? parseInt(data.skim_id) : null,
      tahun_pelaksanaan_ke: data.tahun_pelaksanaan_ke ? parseInt(data.tahun_pelaksanaan_ke) : 1,
      dana_dikti:
        data.dana_dikti !== undefined && data.dana_dikti !== ""
          ? parseFloat(data.dana_dikti)
          : 0,
      dana_perguruan_tinggi:
        data.dana_perguruan_tinggi !== undefined && data.dana_perguruan_tinggi !== ""
          ? parseFloat(data.dana_perguruan_tinggi)
          : 0,
      dana_institusi_lain:
        data.dana_institusi_lain !== undefined && data.dana_institusi_lain !== ""
          ? parseFloat(data.dana_institusi_lain)
          : 0,
      lokasi_kegiatan: data.lokasi_kegiatan,
      tahun_usulan: data.tahun_usulan,
      tahun_kegiatan: data.tahun_kegiatan,
      tahun_pelaksanaan: data.tahun_pelaksanaan,
      lama_kegiatan: data.lama_kegiatan,
      no_sk_penugasan: data.no_sk_penugasan,
      tgl_sk_penugasan: data.tgl_sk_penugasan,
    };

    const existsNoSk = await DB.query(
      "SELECT 1 FROM tb_penelitian WHERE no_sk_penugasan = $1 AND is_deleted = false",
      [penelitian.no_sk_penugasan]
    );

    if (existsNoSk.rows.length) {
      await cleanupUploadedFiles(uploadedFiles);
      res.status(400);
      throw new Error("No SK Already Exists.");
    }

    const created_at = unixTimestamp;
    const convert = convertDate(created_at);

    const keys = ["user_id", ...Object.keys(penelitian), "created_at"];
    const values = [userLoginId, ...Object.values(penelitian), convert];
    const placeholders = keys.map((key, index) => `$${index + 1}`);

    try {
      await withTransaction(async (client) => {
        const saveDataPenelitian = await client.query(
          `INSERT INTO tb_penelitian(${keys.join(
            ", "
          )}) VALUES (${placeholders.join(", ")}) returning *`,
          values
        );

        const penelitianId = saveDataPenelitian.rows[0].penelitian_id;

        for (const anggota of validAnggota) {
          const isUser = isValidUUID(anggota.user_id);
          const isExt = isValidUUID(anggota.ext_id);

          const anggotaPenelitian = {
            penelitian_id: penelitianId,
            user_id: isUser ? anggota.user_id : null,
            ext_id: !isUser && isExt ? anggota.ext_id : null,
            peran: anggota.peran || "Anggota",
            status: anggota.status !== undefined ? anggota.status : true,
          };

          const keysDataAnggota = Object.keys(anggotaPenelitian);
          const valuesDataAnggota = Object.values(anggotaPenelitian);
          const placeholdersDataAnggota = keysDataAnggota.map(
            (key, index) => `$${index + 1}`
          );

          await client.query(
            `INSERT INTO anggota_penelitian(${keysDataAnggota.join(
              ", "
            )}) VALUES (${placeholdersDataAnggota.join(", ")}) returning *`,
            valuesDataAnggota
          );
        }

        for (const doc of resolvedDocs) {
          const dokumenPenelitian = {
            penelitian_id: penelitianId,
            nama_dok: doc.nama_dok,
            keterangan: doc.keterangan || "-",
            tautan_dok: doc.tautan_dok || null,
            file: doc.file || null,
            jenis_dokumen_id: doc.jenis_dokumen_id || null,
            created_at: convert,
          };

          const keysDokumen = Object.keys(dokumenPenelitian);
          const valuesDokumen = Object.values(dokumenPenelitian);
          const placeholdersDokumen = keysDokumen.map(
            (key, index) => `$${index + 1}`
          );

          await client.query(
            `INSERT INTO dokumen_penelitian(${keysDokumen.join(
              ", "
            )}) VALUES (${placeholdersDokumen.join(", ")}) returning *`,
            valuesDokumen
          );
        }
      });

      res.status(200).json({
        message: "Successfull created data.",
      });
    } catch (dbErr) {
      await cleanupUploadedFiles(uploadedFiles);
      console.error("Error inserting penelitian:", dbErr.message);
      res.status(400).json({
        message: dbErr.message || "Gagal menyimpan data penelitian.",
      });
    }
  } else {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(404);
    throw new Error("User not found.");
  }
});

exports.getDataPenelitian = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const dataQuery = req.query;

  const page = Math.max(parseInt(dataQuery.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(dataQuery.limit, 10) || 10, 1), 100);
  const offset = (page - 1) * limit;

  const SORT_WHITELIST = {
    penelitian_id: "tb_penelitian.penelitian_id",
    status: "tb_penelitian.status",
    judul_kegiatan: "tb_penelitian.judul_kegiatan",
    tahun_kegiatan: "tb_penelitian.tahun_kegiatan",
    tahun_pelaksanaan: "tb_penelitian.tahun_pelaksanaan",
    lama_kegiatan: "tb_penelitian.lama_kegiatan",
    created_at: "tb_penelitian.created_at",
  };

  const sortCol = SORT_WHITELIST[dataQuery.sortByName] || "tb_penelitian.created_at";
  const sortDir =
    String(dataQuery.sorting || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";

  const ownershipWhere = `
    tb_penelitian.is_deleted = false
    AND (
      tb_penelitian.user_id = $1
      OR EXISTS (
        SELECT 1 FROM anggota_penelitian ap
        WHERE ap.penelitian_id = tb_penelitian.penelitian_id AND ap.user_id = $1
      )
    )
  `;

  const clauses = [ownershipWhere];
  const params = [userLoginId];

  if (dataQuery.judul_kegiatan && String(dataQuery.judul_kegiatan).trim() !== "") {
    params.push(`%${String(dataQuery.judul_kegiatan).trim()}%`);
    clauses.push(`tb_penelitian.judul_kegiatan ILIKE $${params.length}`);
  }
  if (dataQuery.tahun_pelaksanaan && String(dataQuery.tahun_pelaksanaan).trim() !== "") {
    params.push(String(dataQuery.tahun_pelaksanaan).trim());
    clauses.push(`tb_penelitian.tahun_pelaksanaan = $${params.length}`);
  }
  if (dataQuery.lama_kegiatan && String(dataQuery.lama_kegiatan).trim() !== "") {
    params.push(String(dataQuery.lama_kegiatan).trim());
    clauses.push(`tb_penelitian.lama_kegiatan = $${params.length}`);
  }
  if (
    dataQuery.status !== undefined &&
    dataQuery.status !== null &&
    String(dataQuery.status).trim() !== ""
  ) {
    const parsedStatus = parseInt(dataQuery.status, 10);
    if (!isNaN(parsedStatus)) {
      params.push(parsedStatus);
      clauses.push(`tb_penelitian.status = $${params.length}`);
    }
  }

  const whereSql = clauses.join(" AND ");
  const dataParams = [...params, limit, offset];

  const dataSql = `
    SELECT
      tb_penelitian.*,
      kategori_publikasi.nama_kategori,
      kategori_publikasi.point,
      kategori_publikasi.tingkatan,
      kelompok_bidang.nama AS nama_kelompok_bidang,
      skim_kegiatan.nama AS nama_skim_kegiatan,
      (tb_penelitian.user_id = $1) AS is_creator,
      EXISTS (
        SELECT 1 FROM anggota_penelitian ap
        WHERE ap.penelitian_id = tb_penelitian.penelitian_id
          AND ap.user_id = $1
          AND LOWER(TRIM(ap.peran)) = 'ketua'
      ) AS is_ketua,
      (
        tb_penelitian.user_id = $1
        OR EXISTS (
          SELECT 1 FROM anggota_penelitian ap
          WHERE ap.penelitian_id = tb_penelitian.penelitian_id
            AND ap.user_id = $1
            AND LOWER(TRIM(ap.peran)) = 'ketua'
        )
      ) AS is_owner
    FROM tb_penelitian
    LEFT JOIN kategori_publikasi ON tb_penelitian.kategori_id = kategori_publikasi.id
    LEFT JOIN kelompok_bidang ON kelompok_bidang.id = tb_penelitian.kelompok_bidang_id
    LEFT JOIN skim_kegiatan ON skim_kegiatan.id = tb_penelitian.skim_id
    WHERE ${whereSql}
    ORDER BY ${sortCol} ${sortDir}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;

  const countSql = `SELECT COUNT(*) FROM tb_penelitian WHERE ${whereSql}`;
  const countAccSql = `SELECT COUNT(*) FROM tb_penelitian WHERE ${ownershipWhere} AND tb_penelitian.status = 1`;

  const [dataPenelitian, jumlahData, jumlahDataAcc] = await Promise.all([
    DB.query(dataSql, dataParams),
    DB.query(countSql, params),
    DB.query(countAccSql, [userLoginId]),
  ]);

  res.status(201).json({
    data: dataPenelitian.rows,
    totalData: jumlahData.rows[0].count,
    totalDataAcc: jumlahDataAcc.rows[0].count,
  });
});

exports.detailDataPenelitian = asyncHandler(async (req, res) => {
  const { penelitianId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  if (!isValidUUIDHelper(penelitianId)) {
    return res.status(404).json({ message: "Data not found" });
  }

  const findDataPenelitian = await DB.query(
    `SELECT tb_penelitian.*, 
            kategori_publikasi.nama_kategori,
            kategori_publikasi.tingkatan,
            kategori_publikasi.point,
            kelompok_bidang.nama AS nama_kelompok_bidang,
            skim_kegiatan.nama AS nama_skim_kegiatan
     FROM tb_penelitian 
     LEFT JOIN kategori_publikasi ON kategori_publikasi.id = tb_penelitian.kategori_id 
     LEFT JOIN kelompok_bidang ON kelompok_bidang.id = tb_penelitian.kelompok_bidang_id
     LEFT JOIN skim_kegiatan ON skim_kegiatan.id = tb_penelitian.skim_id
     WHERE tb_penelitian.penelitian_id = $1 AND tb_penelitian.is_deleted = false`,
    [penelitianId]
  );

  if (!findDataPenelitian.rows.length) {
    return res.status(404).json({ message: "Data not found" });
  }

  const penRow = findDataPenelitian.rows[0];

  const anggotaPenelitian = await DB.query(
    `SELECT anggota_penelitian.*, 
            tb_users.user_id, 
            tb_users.role, 
            COALESCE(tb_data_pribadi.nama_lengkap, kolab_external.nama) AS nama_lengkap,
            kolab_external.nama AS nama_external,
            kolab_external.negara AS negara_external,
            kolab_external.instansi AS instansi_external,
            kolab_external.email AS email_external
     FROM anggota_penelitian 
     LEFT JOIN tb_users ON tb_users.user_id = anggota_penelitian.user_id 
     LEFT JOIN tb_data_pribadi ON tb_data_pribadi.user_id = tb_users.user_id 
     LEFT JOIN kolab_external ON kolab_external.ext_id = anggota_penelitian.ext_id
     WHERE anggota_penelitian.penelitian_id = $1`,
    [penelitianId]
  );

  const isCreator = penRow.user_id === userLoginId;
  const isInternalMember = anggotaPenelitian.rows.some(
    (a) => a.user_id === userLoginId
  );
  const isKetua = anggotaPenelitian.rows.some(
    (a) =>
      a.user_id === userLoginId &&
      String(a.peran || "").trim().toLowerCase() === "ketua"
  );

  if (!isAdmin && !isCreator && !isInternalMember) {
    return res.status(403).json({
      message: "Anda tidak memiliki akses untuk melihat penelitian ini.",
    });
  }

  const findDataDokumen = await DB.query(
    `SELECT dokumen_penelitian.*, 
            jenis_dokumen.nama AS nama_jenis_dokumen
     FROM dokumen_penelitian 
     LEFT JOIN jenis_dokumen ON jenis_dokumen.id = dokumen_penelitian.jenis_dokumen_id
     WHERE penelitian_id = $1`,
    [penelitianId]
  );

  const enrichedPenelitian = {
    ...penRow,
    is_creator: isCreator,
    is_ketua: isKetua,
    is_owner: isAdmin || isCreator || isKetua,
  };

  res.status(201).json({
    data: {
      dataPenelitian: [enrichedPenelitian],
      anggotaPenelitian: anggotaPenelitian.rows,
      dataDokumen: findDataDokumen.rows,
    },
  });
});

exports.editDataPenelitian = asyncHandler(async (req, res) => {
  const { penelitianId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const data = req.body;
  const uploadedFiles = getAllUploadedFiles(req);
  const file = req.file;

  if ("status" in data && data.status !== undefined && data.status !== "") {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(400);
    throw new Error("Access Danied.");
  }

  const findDataPenelitian = await DB.query(
    "SELECT * FROM tb_penelitian WHERE penelitian_id = $1 AND is_deleted = false",
    [penelitianId]
  );

  if (!findDataPenelitian.rows.length) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(404).json({
      message: "Data not found",
    });
    return;
  }

  const canManage = await hasPenelitianManageAccess(
    DB,
    penelitianId,
    findDataPenelitian.rows[0].user_id,
    userLoginId,
    isAdmin
  );
  if (!canManage) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang dapat mengubah data penelitian ini."
    );
  }

  if (findDataPenelitian.rows[0].status == 1) {
    await cleanupUploadedFiles(uploadedFiles);
    res.status(400);
    throw new Error("Your data already approved.");
  }

  const existingDocsRes = await DB.query(
    "SELECT * FROM dokumen_penelitian WHERE penelitian_id = $1",
    [penelitianId]
  );
  const existingDocsMap = new Map();
  for (const row of existingDocsRes.rows) {
    existingDocsMap.set(row.dokumen_id, row);
  }

  let resolvedDocs = null;
  if (data.dokumen !== undefined) {
    try {
      resolvedDocs = await parseAndValidatePenelitianDocs(req, existingDocsMap, res);
    } catch (docErr) {
      await cleanupUploadedFiles(uploadedFiles);
      if (!res.statusCode || res.statusCode === 200) res.status(400);
      throw docErr;
    }
  }

  let validAnggota = null;
  if (data.anggota_penelitian) {
    let anggotaList = [];
    try {
      anggotaList =
        typeof data.anggota_penelitian === "string"
          ? JSON.parse(data.anggota_penelitian)
          : data.anggota_penelitian;
    } catch (err) {
      anggotaList = [];
    }

    validAnggota = Array.isArray(anggotaList)
      ? anggotaList.filter(
          (a) => a && (isValidUUIDHelper(a.user_id) || isValidUUIDHelper(a.ext_id))
        )
      : [];

    if (validAnggota.length === 0) {
      await cleanupUploadedFiles(uploadedFiles);
      res.status(400);
      throw new Error(
        "Anggota penelitian wajib diisi minimal 1 orang dan harus dipilih dari akun yang valid (tidak boleh kosong)."
      );
    }
  }

  function filterData(obj) {
    const result = {};
    for (let prop in obj) {
      if (obj[prop] !== undefined) {
        result[prop] = obj[prop];
      }
    }
    return result;
  }

  const statusValue =
    findDataPenelitian.rows[0].status === 2
      ? 0
      : findDataPenelitian.rows[0].status;

  const dataPenelitian = {
    kategori_id: data.kategori_id,
    judul_kegiatan: data.judul_kegiatan,
    kelompok_bidang: data.kelompok_bidang,
    kelompok_bidang_id:
      data.kelompok_bidang_id !== undefined
        ? data.kelompok_bidang_id
          ? parseInt(data.kelompok_bidang_id)
          : null
        : undefined,
    skim_id:
      data.skim_id !== undefined
        ? data.skim_id
          ? parseInt(data.skim_id)
          : null
        : undefined,
    tahun_pelaksanaan_ke:
      data.tahun_pelaksanaan_ke !== undefined
        ? data.tahun_pelaksanaan_ke
          ? parseInt(data.tahun_pelaksanaan_ke)
          : 1
        : undefined,
    dana_dikti:
      data.dana_dikti !== undefined && data.dana_dikti !== ""
        ? parseFloat(data.dana_dikti)
        : undefined,
    dana_perguruan_tinggi:
      data.dana_perguruan_tinggi !== undefined && data.dana_perguruan_tinggi !== ""
        ? parseFloat(data.dana_perguruan_tinggi)
        : undefined,
    dana_institusi_lain:
      data.dana_institusi_lain !== undefined && data.dana_institusi_lain !== ""
        ? parseFloat(data.dana_institusi_lain)
        : undefined,
    lokasi_kegiatan: data.lokasi_kegiatan,
    tahun_usulan: data.tahun_usulan,
    tahun_kegiatan: data.tahun_kegiatan,
    tahun_pelaksanaan: data.tahun_pelaksanaan,
    lama_kegiatan: data.lama_kegiatan,
    no_sk_penugasan: data.no_sk_penugasan,
    tgl_sk_penugasan: data.tgl_sk_penugasan,
    status: statusValue,
  };

  const filteredObject = filterData(dataPenelitian);
  const convert = convertDate(unixTimestamp);
  const filesToDeleteAfterCommit = [];

  try {
    await withTransaction(async (client) => {
      const entries = Object.entries({ ...filteredObject, updated_at: convert });
      const setQuery = entries
        .map(([key, _], index) => `${key} = $${index + 1}`)
        .join(", ");

      await client.query(
        `UPDATE tb_penelitian SET ${setQuery} WHERE penelitian_id = $${entries.length + 1}`,
        [...entries.map(([_, value]) => value), findDataPenelitian.rows[0].penelitian_id]
      );

      if (validAnggota !== null) {
        await client.query(
          "DELETE FROM anggota_penelitian WHERE penelitian_id = $1",
          [penelitianId]
        );

        for (const anggota of validAnggota) {
          const isUser = isValidUUIDHelper(anggota.user_id);
          const isExt = isValidUUIDHelper(anggota.ext_id);

          const anggotaPenelitian = {
            penelitian_id: penelitianId,
            user_id: isUser ? anggota.user_id : null,
            ext_id: !isUser && isExt ? anggota.ext_id : null,
            peran: anggota.peran || "Anggota",
            status: anggota.status !== undefined ? anggota.status : true,
          };

          const keysDataAnggota = Object.keys(anggotaPenelitian);
          const valuesDataAnggota = Object.values(anggotaPenelitian);
          const placeholdersDataAnggota = keysDataAnggota.map(
            (key, index) => `$${index + 1}`
          );

          await client.query(
            `INSERT INTO anggota_penelitian(${keysDataAnggota.join(
              ", "
            )}) VALUES (${placeholdersDataAnggota.join(", ")}) returning *`,
            valuesDataAnggota
          );
        }
      }

      if (resolvedDocs !== null) {
        const keptDocIds = new Set();

        for (const doc of resolvedDocs) {
          if (doc.dokumen_id) {
            keptDocIds.add(doc.dokumen_id);
            await client.query(
              `UPDATE dokumen_penelitian
               SET nama_dok = $1,
                   jenis_dokumen_id = $2,
                   keterangan = $3,
                   tautan_dok = $4,
                   file = $5,
                   updated_at = $6
               WHERE dokumen_id = $7 AND penelitian_id = $8`,
              [
                doc.nama_dok,
                doc.jenis_dokumen_id,
                doc.keterangan,
                doc.tautan_dok,
                doc.file,
                convert,
                doc.dokumen_id,
                penelitianId,
              ]
            );
            if (doc.replacedOldFile) {
              filesToDeleteAfterCommit.push(doc.replacedOldFile);
            }
          } else {
            await client.query(
              `INSERT INTO dokumen_penelitian
                 (penelitian_id, nama_dok, jenis_dokumen_id, keterangan, tautan_dok, file, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [
                penelitianId,
                doc.nama_dok,
                doc.jenis_dokumen_id,
                doc.keterangan,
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
              `DELETE FROM dokumen_penelitian WHERE dokumen_id = $1 AND penelitian_id = $2`,
              [oldDocId, penelitianId]
            );
            if (oldDocRow.file) {
              filesToDeleteAfterCommit.push(oldDocRow.file);
            }
          }
        }
      } else if (data.nama_dok || data.keterangan || data.tautan_dok || file) {
        if (!file && !data.tautan_dok) {
          const err = new Error("Please fill in file or link dokumen.");
          err.statusCode = 400;
          throw err;
        }
        if (!data.nama_dok || !data.keterangan) {
          const err = new Error("Please fill in all the required dokumen fields.");
          err.statusCode = 400;
          throw err;
        }

        const dokumen = {
          nama_dok: data.nama_dok,
          keterangan: data.keterangan,
          tautan_dok: data.tautan_dok || null,
          jenis_dokumen_id: data.jenis_dokumen_id ? parseInt(data.jenis_dokumen_id) : undefined,
        };

        const filteredDokumen = filterData(dokumen);
        const keys = [
          "penelitian_id",
          ...Object.keys(filteredDokumen),
          "file",
          "created_at",
        ];
        const values = [
          penelitianId,
          ...Object.values(filteredDokumen),
          file ? file.filename : null,
          convert,
        ];
        const placeholders = keys.map((key, index) => `$${index + 1}`);

        await client.query(
          `INSERT INTO dokumen_penelitian(${keys.join(
            ", "
          )}) VALUES (${placeholders.join(", ")}) returning *`,
          values
        );
      }
    });

    for (const oldFileName of filesToDeleteAfterCommit) {
      const oldPath = path.join("public/dokumen-penelitian", oldFileName);
      if (await fs.pathExists(oldPath)) {
        await fs.remove(oldPath).catch(() => {});
      }
    }

    res.status(201).json({
      message: "Successfully update data.",
    });
  } catch (err) {
    await cleanupUploadedFiles(uploadedFiles);
    if (err.statusCode) res.status(err.statusCode);
    throw err;
  }
});

exports.deleteDataPenelitian = asyncHandler(async (req, res) => {
  const { penelitianId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  const findData = await DB.query(
    "SELECT * FROM tb_penelitian WHERE penelitian_id = $1 AND is_deleted = false",
    [penelitianId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const canDelete = await hasPenelitianManageAccess(
    DB,
    penelitianId,
    findData.rows[0].user_id,
    userLoginId,
    isAdmin
  );
  if (!canDelete) {
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang dapat menghapus penelitian ini."
    );
  }

  const created_at = unixTimestamp;
  const convert = convertDate(created_at);

  const deletePenelitian = await DB.query(
    "UPDATE tb_penelitian SET is_deleted = $1, deleted_at = $2 WHERE penelitian_id = $3 returning *",
    [true, convert, penelitianId]
  );

  if (
    deletePenelitian.rows[0].status == 0 ||
    deletePenelitian.rows[0].status == 2
  ) {
    res.status(200).json({ message: "Data deleted successfully." });
  } else {
    const data = await DB.query(
      "SELECT tb_penelitian.*, kategori_publikasi.nama_kategori, kategori_publikasi.tingkatan, kategori_publikasi.point FROM tb_penelitian NATURAL JOIN kategori_publikasi WHERE id = $1",
      [deletePenelitian.rows[0].kategori_id]
    );

    const point = data.rows[0].point;
    const userId = data.rows[0].user_id;

    await DB.query(
      `UPDATE tb_data_pribadi SET point_penelitian = point_penelitian - $1 WHERE user_id = $2`,
      [point, userId]
    );
    res.status(200).json({ message: "Data deleted successfully." });
  }
});

exports.approveStatusPenelitian = asyncHandler(async (req, res) => {
  const { penelitianId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM tb_penelitian WHERE penelitian_id = $1",
    [penelitianId]
  );

  if (findData.rows.length) {
    const updated_at = unixTimestamp;
    const convert = convertDate(updated_at);
    const updateStatus = await DB.query(
      `UPDATE tb_penelitian SET status = $1, updated_at = $2 WHERE penelitian_id = $3 returning *`,
      [1, convert, penelitianId]
    );

    const data = await DB.query(
      "SELECT tb_penelitian.*, kategori_publikasi.nama_kategori, kategori_publikasi.tingkatan, kategori_publikasi.point FROM tb_penelitian NATURAL JOIN kategori_publikasi WHERE id = $1",
      [updateStatus.rows[0].kategori_id]
    );

    const point = data.rows[0].point;
    const userId = findData.rows[0].user_id;

    await DB.query(
      "UPDATE tb_data_pribadi SET point_penelitian = point_penelitian + $1 WHERE user_id = $2",
      [point, userId]
    );

    res.status(201).json({
      message: "Data has been received.",
    });
  } else {
    res.status(404);
    throw new Error("Data not found.");
  }
});

exports.rejectedStatusPenelitian = asyncHandler(async (req, res) => {
  const { penelitianId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM tb_penelitian WHERE penelitian_id = $1",
    [penelitianId]
  );

  if (findData.rows.length) {
    const updated_at = unixTimestamp;
    const convert = convertDate(updated_at);
    await DB.query(
      `UPDATE tb_penelitian SET status = $1, updated_at = $2 WHERE penelitian_id = $3`,
      [2, convert, penelitianId]
    );

    res.status(201).json({
      message: "Data has been rejected.",
    });
  } else {
    res.status(404);
    throw new Error("Data not found.");
  }
});

exports.filterDataPenelitian = exports.getDataPenelitian;
// ===================== END PENELITIAN ==========================

// ===================== DOKUMEN PENELITIAN =====================
exports.addDokumenPenelitian = asyncHandler(async (req, res) => {
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const data = req.body;
  const file = req.file;
  const tautan = data.tautan_dok ? String(data.tautan_dok).trim() : "";

  if (!file && !tautan) {
    res.status(400);
    throw new Error("Wajib melampirkan minimal File atau Tautan Dokumen.");
  }

  const findDataPenelitian = await DB.query(
    "SELECT * FROM tb_penelitian WHERE penelitian_id = $1 AND is_deleted = false",
    [data.penelitian_id]
  );
  if (!findDataPenelitian.rows.length) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
    res.status(404);
    throw new Error("Data penelitian not found.");
  }

  const canManage = await hasPenelitianManageAccess(
    DB,
    data.penelitian_id,
    findDataPenelitian.rows[0].user_id,
    userLoginId,
    isAdmin
  );
  if (!canManage) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang dapat menambah dokumen."
    );
  }

  const namaDok = data.nama_dok
    ? String(data.nama_dok).trim()
    : file
    ? file.originalname
    : "";

  if (!namaDok) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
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
      if (file && file.path) {
        await fs.remove(file.path).catch(() => {});
      }
      res.status(400);
      throw new Error("Jenis Dokumen tidak valid.");
    }
    parsedJenisId = numId;
  }

  const keteranganVal =
    data.keterangan !== undefined
      ? String(data.keterangan).trim()
      : data.keterangan_dok !== undefined
      ? String(data.keterangan_dok).trim()
      : "";

  const created_at = unixTimestamp;
  const convert = convertDate(created_at);

  const saveData = await DB.query(
    `INSERT INTO dokumen_penelitian
       (penelitian_id, jenis_dokumen_id, nama_dok, keterangan, tautan_dok, file, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      data.penelitian_id,
      parsedJenisId,
      namaDok,
      keteranganVal,
      tautan || null,
      file ? file.filename : null,
      convert,
    ]
  );

  if (saveData.rows && saveData.rows.length) {
    res.status(200).json({
      message: "Successfull created data.",
      data: saveData.rows[0],
    });
  } else {
    res.status(400);
    throw new Error("Invalid data.");
  }
});

exports.detailDokumenPenelitian = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  const findDataDokumen = await DB.query(
    `SELECT dp.*, p.user_id AS pembuat_id
     FROM dokumen_penelitian dp
     JOIN tb_penelitian p ON p.penelitian_id = dp.penelitian_id
     WHERE dp.dokumen_id = $1 AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findDataDokumen.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const doc = findDataDokumen.rows[0];
  const canManage = await hasPenelitianManageAccess(
    DB,
    doc.penelitian_id,
    doc.pembuat_id,
    userLoginId,
    isAdmin
  );
  if (!canManage) {
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang memiliki akses ke edit dokumen ini."
    );
  }

  res.status(201).json({
    data: doc,
  });
});

exports.deleteDokumenPenelitian = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";

  const findData = await DB.query(
    `SELECT dp.*, p.user_id AS pembuat_id
     FROM dokumen_penelitian dp
     JOIN tb_penelitian p ON p.penelitian_id = dp.penelitian_id
     WHERE dp.dokumen_id = $1 AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  const canManage = await hasPenelitianManageAccess(
    DB,
    findData.rows[0].penelitian_id,
    findData.rows[0].pembuat_id,
    userLoginId,
    isAdmin
  );
  if (!canManage) {
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang dapat menghapus dokumen ini."
    );
  }

  if (findData.rows[0].file) {
    await fs
      .remove(path.join(`public/dokumen-penelitian/${findData.rows[0].file}`))
      .catch(() => {});
  }
  await DB.query("DELETE FROM dokumen_penelitian WHERE dokumen_id = $1", [
    findData.rows[0].dokumen_id,
  ]);

  res.status(200).json({ message: "Data deleted successfully." });
});

exports.editDokumenPenelitian = asyncHandler(async (req, res) => {
  const { dokumenId } = req.params;
  const userLoginId = req.user.user_id;
  const isAdmin = req.user.role === "Admin";
  const file = req.file;
  const data = req.body;

  const findData = await DB.query(
    `SELECT dp.*, p.user_id AS pembuat_id
     FROM dokumen_penelitian dp
     JOIN tb_penelitian p ON p.penelitian_id = dp.penelitian_id
     WHERE dp.dokumen_id = $1 AND p.is_deleted = false`,
    [dokumenId]
  );

  if (!findData.rows.length) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
    res.status(404);
    throw new Error("Data not found.");
  }

  const existing = findData.rows[0];

  const canManage = await hasPenelitianManageAccess(
    DB,
    existing.penelitian_id,
    existing.pembuat_id,
    userLoginId,
    isAdmin
  );
  if (!canManage) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
    res.status(403);
    throw new Error(
      "Hanya Pembuat atau Ketua Penelitian yang dapat mengubah dokumen ini."
    );
  }

  const finalNamaDok =
    data.nama_dok !== undefined ? String(data.nama_dok).trim() : existing.nama_dok;
  if (!finalNamaDok) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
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
        if (file && file.path) {
          await fs.remove(file.path).catch(() => {});
        }
        res.status(400);
        throw new Error("Jenis Dokumen tidak valid.");
      }
      finalJenisId = parsed;
    }
  }

  const finalKeterangan =
    data.keterangan !== undefined
      ? String(data.keterangan).trim()
      : data.keterangan_dok !== undefined
      ? String(data.keterangan_dok).trim()
      : existing.keterangan || "";

  const finalTautan =
    data.tautan_dok !== undefined
      ? String(data.tautan_dok).trim() || null
      : existing.tautan_dok;

  const finalFile = file ? file.filename : existing.file;

  if (!finalFile && !finalTautan) {
    if (file && file.path) {
      await fs.remove(file.path).catch(() => {});
    }
    res.status(400);
    throw new Error("Dokumen wajib memiliki minimal File atau Tautan Dokumen.");
  }

  const convert = convertDate(unixTimestamp);

  const saveData = await DB.query(
    `UPDATE dokumen_penelitian
     SET jenis_dokumen_id = $1,
         nama_dok = $2,
         keterangan = $3,
         tautan_dok = $4,
         file = $5,
         updated_at = $6
     WHERE dokumen_id = $7
     RETURNING *`,
    [
      finalJenisId,
      finalNamaDok,
      finalKeterangan,
      finalTautan,
      finalFile,
      convert,
      existing.dokumen_id,
    ]
  );

  if (file && existing.file && existing.file !== file.filename) {
    await fs
      .remove(path.join(`public/dokumen-penelitian/${existing.file}`))
      .catch(() => {});
  }

  res.status(201).json({
    message: "Successfully update data.",
    data: saveData.rows[0],
  });
});
// ===================== END DOKUMEN PENELITIAN ===================

// ===================== MASTER DATA PENELITIAN ===================
exports.getMasterKelompokBidang = asyncHandler(async (req, res) => {
  const result = await DB.query(
    "SELECT id, nama, is_iptek FROM kelompok_bidang ORDER BY id ASC"
  );
  res.status(200).json({
    status: "success",
    data: result.rows,
  });
});

exports.getMasterJenisDokumen = asyncHandler(async (req, res) => {
  const result = await DB.query(
    "SELECT id, nama, keterangan FROM jenis_dokumen ORDER BY id ASC"
  );
  res.status(200).json({
    status: "success",
    data: result.rows,
  });
});

exports.getMasterSkimKegiatan = asyncHandler(async (req, res) => {
  const result = await DB.query(
    "SELECT id, nama, keterangan FROM skim_kegiatan ORDER BY id ASC"
  );
  res.status(200).json({
    status: "success",
    data: result.rows,
  });
});

exports.getMasterKolaboratorExternal = asyncHandler(async (req, res) => {
  const { search, q, all } = req.query;
  const keyword = (search || q || "").trim();

  // Jika all=true, kembalikan semua data (untuk keperluan khusus)
  if (all === "true") {
    const result = await DB.query(
      "SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp FROM kolab_external ORDER BY nama ASC"
    );
    return res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }

  // Jika kata kunci kosong, jangan muat seluruh data tabel (ringan dan hemat memori dropdown)
  if (keyword === "") {
    return res.status(200).json({
      status: "success",
      data: [],
      totalData: 0,
    });
  }

  // Pencarian maksimal 10 hasil berdasarkan nama, NIK, atau instansi
  const result = await DB.query(
    `SELECT ext_id, nama, negara, instansi, jenkel, nik, email, no_hp 
     FROM kolab_external 
     WHERE UPPER(nama) LIKE UPPER($1) 
        OR nik LIKE $1 
        OR UPPER(instansi) LIKE UPPER($1) 
     ORDER BY nama ASC 
     LIMIT 10`,
    [`%${keyword}%`]
  );

  res.status(200).json({
    status: "success",
    data: result.rows,
    totalData: result.rows.length,
  });
});
// ===================== END MASTER DATA PENELITIAN ================