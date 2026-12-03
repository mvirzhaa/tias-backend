const multer = require("multer");
const path = require("path");
const fs = require("fs-extra");

const ALLOWED_EXTENSIONS = new Set([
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

// Set Up Storage for uploaded files
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = "public/dokumen-penelitian";
    fs.ensureDirSync(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const cleanName = String(file.originalname || "dokumen").replace(/\s+/g, "_");
    cb(null, Date.now() + "-" + Math.round(Math.random() * 1e6) + "-" + cleanName);
  },
});

const upload = multer({
  storage: storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const mime = String(file.mimetype || "").toLowerCase();
    if (ALLOWED_EXTENSIONS.has(ext) || mime.startsWith("image/") || mime === "application/pdf") {
      cb(null, true);
    } else {
      cb(
        new Error(
          "Jenis file tidak diizinkan. Format yang diterima: pdf, jpg, jpeg, png, doc, docx, xls, xlsx, txt."
        )
      );
    }
  },
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB per file
    files: 20,
  },
}).any();

const dokumenPenelitianUpload = (req, res, next) => {
  upload(req, res, (err) => {
    if (err) {
      return res.status(400).json({ message: err.message });
    }
    if (!req.file && Array.isArray(req.files) && req.files.length > 0) {
      req.file =
        req.files.find((f) => f.fieldname === "file" || f.fieldname === "file_profesi") ||
        req.files[0];
    }
    next();
  });
};

module.exports = { dokumenPenelitianUpload };
