const asyncHandler = require("express-async-handler");
const DB = require("../../database");

// ===================== JENIS DOKUMEN =====================
exports.getJenisDokumen = asyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;

  let queryWhere = "";
  const values = [];

  if (search && search.trim() !== "") {
    queryWhere = "WHERE UPPER(nama) LIKE UPPER($1) OR UPPER(keterangan) LIKE UPPER($1)";
    values.push(`%${search.trim()}%`);
  }

  if (page && limit) {
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;
    const offset = (pageNum - 1) * limitNum;

    const countQuery = `SELECT COUNT(*) FROM jenis_dokumen ${queryWhere}`;
    const totalResult = await DB.query(countQuery, values);
    const totalData = parseInt(totalResult.rows[0].count, 10);

    const dataQuery = `SELECT * FROM jenis_dokumen ${queryWhere} ORDER BY id ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`;
    const result = await DB.query(dataQuery, [...values, limitNum, offset]);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData,
      currentPage: pageNum,
      totalPages: Math.ceil(totalData / limitNum),
    });
  } else {
    const dataQuery = `SELECT * FROM jenis_dokumen ${queryWhere} ORDER BY id ASC`;
    const result = await DB.query(dataQuery, values);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }
});

exports.getJenisDokumenById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const result = await DB.query(
    "SELECT * FROM jenis_dokumen WHERE id = $1",
    [id]
  );

  if (!result.rows.length) {
    res.status(404);
    throw new Error("Data jenis dokumen tidak ditemukan.");
  }

  res.status(200).json({
    status: "success",
    data: result.rows[0],
  });
});

exports.createJenisDokumen = asyncHandler(async (req, res) => {
  const { nama, keterangan } = req.body;

  if (!nama || nama.trim() === "") {
    res.status(400);
    throw new Error("Nama jenis dokumen wajib diisi.");
  }

  // Cek duplikasi
  const checkDuplicate = await DB.query(
    "SELECT id FROM jenis_dokumen WHERE UPPER(nama) = UPPER($1)",
    [nama.trim()]
  );
  if (checkDuplicate.rows.length > 0) {
    res.status(400);
    throw new Error("Jenis dokumen dengan nama ini sudah terdaftar.");
  }

  const result = await DB.query(
    `INSERT INTO jenis_dokumen (nama, keterangan, created_at, updated_at) 
     VALUES ($1, $2, NOW(), NOW()) RETURNING *`,
    [nama.trim(), keterangan ? keterangan.trim() : null]
  );

  res.status(201).json({
    status: "success",
    message: "Berhasil menambahkan data jenis dokumen.",
    data: result.rows[0],
  });
});

exports.updateJenisDokumen = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { nama, keterangan } = req.body;

  const existing = await DB.query(
    "SELECT * FROM jenis_dokumen WHERE id = $1",
    [id]
  );

  if (!existing.rows.length) {
    res.status(404);
    throw new Error("Data jenis dokumen tidak ditemukan.");
  }

  const newNama = nama !== undefined ? nama.trim() : existing.rows[0].nama;
  const newKet = keterangan !== undefined ? keterangan.trim() : existing.rows[0].keterangan;

  if (!newNama) {
    res.status(400);
    throw new Error("Nama jenis dokumen tidak boleh kosong.");
  }

  // Cek duplikasi jika nama diubah
  if (newNama.toUpperCase() !== existing.rows[0].nama.toUpperCase()) {
    const checkDuplicate = await DB.query(
      "SELECT id FROM jenis_dokumen WHERE UPPER(nama) = UPPER($1) AND id != $2",
      [newNama, id]
    );
    if (checkDuplicate.rows.length > 0) {
      res.status(400);
      throw new Error("Jenis dokumen dengan nama ini sudah terdaftar.");
    }
  }

  const result = await DB.query(
    `UPDATE jenis_dokumen 
     SET nama = $1, keterangan = $2, updated_at = NOW() 
     WHERE id = $3 RETURNING *`,
    [newNama, newKet, id]
  );

  res.status(200).json({
    status: "success",
    message: "Berhasil memperbarui data jenis dokumen.",
    data: result.rows[0],
  });
});

exports.deleteJenisDokumen = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const existing = await DB.query(
    "SELECT * FROM jenis_dokumen WHERE id = $1",
    [id]
  );

  if (!existing.rows.length) {
    res.status(404);
    throw new Error("Data jenis dokumen tidak ditemukan.");
  }

  await DB.query("DELETE FROM jenis_dokumen WHERE id = $1", [id]);

  res.status(200).json({
    status: "success",
    message: "Berhasil menghapus data jenis dokumen.",
  });
});
