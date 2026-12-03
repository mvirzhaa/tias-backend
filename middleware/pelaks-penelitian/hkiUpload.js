const multer = require("multer");
const path = require("path");
const fs = require("fs-extra");

const ALLOWED_EXT = new Set([
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".txt",
]);

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = "public/dokumen-hki";
    fs.ensureDirSync(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^\w.\-() ]+/g, "_");
    cb(null, Date.now() + "-" + Math.round(Math.random() * 1e6) + "-" + safeName);
  },
});

const fileUpload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ALLOWED_EXT.has(ext)) {
      cb(null, true);
    } else {
      cb(
        new Error(
          "Format file tidak didukung. Gunakan pdf, jpg, jpeg, png, doc, docx, xls, xlsx, atau txt."
        )
      );
    }
  },
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB per file
    files: 20,
  },
}).any();

const hkiUpload = (req, res, next) => {
  fileUpload(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        return res.status(400).json({ message: err.message });
      }
      return res.status(400).json({ message: err.message });
    }
    if (Array.isArray(req.files) && req.files.length > 0 && !req.file) {
      const singleFieldFile = req.files.find((f) => f.fieldname === "file");
      req.file = singleFieldFile || req.files[0];
    }
    next();
  });
};

module.exports = { hkiUpload };
