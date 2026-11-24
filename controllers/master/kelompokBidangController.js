const asyncHandler = require("express-async-handler");
const DB = require("../../database");

// ===================== KELOMPOK BIDANG =====================
exports.getKelompokBidang = asyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;

  let queryWhere = "";
  const values = [];

  if (search && search.trim() !== "") {
    queryWhere = "WHERE UPPER(nama) LIKE UPPER($1)";
    values.push(`%${search.trim()}%`);
  }

  if (page && limit) {
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;
    const offset = (pageNum - 1) * limitNum;

    const countQuery = `SELECT COUNT(*) FROM kelompok_bidang ${queryWhere}`;
    const totalResult = await DB.query(countQuery, values);
    const totalData = parseInt(totalResult.rows[0].count, 10);

    const dataQuery = `SELECT * FROM kelompok_bidang ${queryWhere} ORDER BY id ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`;
    const result = await DB.query(dataQuery, [...values, limitNum, offset]);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData,
      currentPage: pageNum,
      totalPages: Math.ceil(totalData / limitNum),
    });
  } else {
    const dataQuery = `SELECT * FROM kelompok_bidang ${queryWhere} ORDER BY id ASC`;
    const result = await DB.query(dataQuery, values);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }
});

exports.getKelompokBidangById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const result = await DB.query(
    "SELECT * FROM kelompok_bidang WHERE id = $1",
    [id]
  );

  if (!result.rows.length) {
    res.status(404);
    throw new Error("Data kelompok bidang tidak ditemukan.");
  }

  res.status(200).json({
    status: "success",
    data: result.rows[0],
  });
});

exports.createKelompokBidang = asyncHandler(async (req, res) => {
  const { nama, is_iptek } = req.body;

  if (!nama || nama.trim() === "") {
    res.status(400);
    throw new Error("Nama kelompok bidang wajib diisi.");
  }

  const isIptekVal = is_iptek !== undefined ? Boolean(is_iptek) : true;

  // Cek duplikasi
  const checkDuplicate = await DB.query(
    "SELECT id FROM kelompok_bidang WHERE UPPER(nama) = UPPER($1)",
    [nama.trim()]
  );
  if (checkDuplicate.rows.length > 0) {
    res.status(400);
    throw new Error("Kelompok bidang dengan nama ini sudah terdaftar.");
  }

  const result = await DB.query(
    `INSERT INTO kelompok_bidang (nama, is_iptek, created_at, updated_at) 
     VALUES ($1, $2, NOW(), NOW()) RETURNING *`,
    [nama.trim(), isIptekVal]
  );

  res.status(201).json({
    status: "success",
    message: "Berhasil menambahkan data kelompok bidang.",
    data: result.rows[0],
  });
});

exports.updateKelompokBidang = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { nama, is_iptek } = req.body;

  const existing = await DB.query(
    "SELECT * FROM kelompok_bidang WHERE id = $1",
    [id]
  );

  if (!existing.rows.length) {
    res.status(404);
    throw new Error("Data kelompok bidang tidak ditemukan.");
  }

  const newNama = nama !== undefined ? nama.trim() : existing.rows[0].nama;
  const newIsIptek = is_iptek !== undefined ? Boolean(is_iptek) : existing.rows[0].is_iptek;

  if (!newNama) {
    res.status(400);
    throw new Error("Nama kelompok bidang tidak boleh kosong.");
  }

  // Cek duplikasi jika nama diubah
  if (newNama.toUpperCase() !== existing.rows[0].nama.toUpperCase()) {
    const checkDuplicate = await DB.query(
      "SELECT id FROM kelompok_bidang WHERE UPPER(nama) = UPPER($1) AND id != $2",
      [newNama, id]
    );
    if (checkDuplicate.rows.length > 0) {
      res.status(400);
      throw new Error("Kelompok bidang dengan nama ini sudah terdaftar.");
    }
  }

  const result = await DB.query(
    `UPDATE kelompok_bidang 
     SET nama = $1, is_iptek = $2, updated_at = NOW() 
     WHERE id = $3 RETURNING *`,
    [newNama, newIsIptek, id]
  );

  res.status(200).json({
    status: "success",
    message: "Berhasil memperbarui data kelompok bidang.",
    data: result.rows[0],
  });
});

exports.deleteKelompokBidang = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const existing = await DB.query(
    "SELECT * FROM kelompok_bidang WHERE id = $1",
    [id]
  );

  if (!existing.rows.length) {
    res.status(404);
    throw new Error("Data kelompok bidang tidak ditemukan.");
  }

  await DB.query("DELETE FROM kelompok_bidang WHERE id = $1", [id]);

  res.status(200).json({
    status: "success",
    message: "Berhasil menghapus data kelompok bidang.",
  });
});
