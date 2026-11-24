const asyncHandler = require("express-async-handler");
const DB = require("../../database");
const path = require("path");
const fs = require("fs-extra");
const { unixTimestamp, convertDate } = require("../../utils");

// =====================KOLABORATOR EXTERNAL====================
exports.addKolaborator = asyncHandler(async (req, res) => {
  const data = req.body;

  if (!data.nama || !data.negara || !data.jenkel) {
    res.status(400);
    throw new Error("Pleas fill in all the required fields.");
  }

  const keys = [...Object.keys(data)];
  const values = [...Object.values(data)];
  const placeholders = keys.map((key, index) => `$${index + 1}`);

  // save data
  const saveData = await DB.query(
    `INSERT INTO kolab_external(${keys.join(", ")}) VALUES (${placeholders.join(
      ", "
    )}) returning *`,
    values
  );

  if (saveData.rows) {
    res.status(200).json({
      message: "Successfull created data.",
      data: saveData.rows[0],
    });
  } else {
    res.status(400);
    throw new Error("Invalid data.");
  }
});

exports.getKolaborator = asyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;

  let queryWhere = "";
  const values = [];

  if (search && search.trim() !== "") {
    queryWhere = "WHERE UPPER(nama) LIKE UPPER($1) OR UPPER(negara) LIKE UPPER($1) OR UPPER(email) LIKE UPPER($1) OR nik LIKE $1";
    values.push(`%${search.trim()}%`);
  }

  if (page && limit) {
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;
    const offset = (pageNum - 1) * limitNum;

    const countQuery = `SELECT COUNT(*) FROM kolab_external ${queryWhere}`;
    const totalResult = await DB.query(countQuery, values);
    const totalData = parseInt(totalResult.rows[0].count, 10);

    const dataQuery = `SELECT * FROM kolab_external ${queryWhere} ORDER BY nama ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`;
    const result = await DB.query(dataQuery, [...values, limitNum, offset]);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData,
      currentPage: pageNum,
      totalPages: Math.ceil(totalData / limitNum),
    });
  } else {
    const dataQuery = `SELECT * FROM kolab_external ${queryWhere} ORDER BY nama ASC`;
    const result = await DB.query(dataQuery, values);

    res.status(200).json({
      status: "success",
      data: result.rows,
      totalData: result.rows.length,
    });
  }
});

exports.detailKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (!findData.rows.length) {
    res.status(404);
    throw new Error("Data not found.");
  }

  res.status(201).json({
    data: findData.rows[0],
  });
});

exports.editKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (findData.rows.length) {
    const data = req.body;

    const entries = Object.entries({ ...data });
    const setQuery = entries
      .map(([key, _], index) => `${key} = $${index + 1}`)
      .join(", ");

    const saveData = await DB.query(
      `UPDATE kolab_external SET ${setQuery} WHERE ext_id = '${findData.rows[0].ext_id}' `,
      entries.map(([_, value]) => value)
    );

    res.status(201).json({
      message: "Successfully update data.",
      data: saveData.rows[0],
    });
  } else {
    res.status(404);
    throw new Error("Data not found.");
  }
});

exports.deleteKolaborator = asyncHandler(async (req, res) => {
  const { extId } = req.params;

  const findData = await DB.query(
    "SELECT * FROM kolab_external WHERE ext_id = $1",
    [extId]
  );

  if (!findData.rows.length) {
    res.status(400);
    throw new Error("Data not found.");
  }

  await DB.query("DELETE FROM kolab_external WHERE ext_id = $1", [
    findData.rows[0].ext_id,
  ]);

  res.status(200).json({ message: "Data deleted successfully." });
});
// =====================END KOLABORATOR EXTERNAL================
