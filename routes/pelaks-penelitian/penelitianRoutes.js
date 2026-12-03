const express = require("express");
const {
  protected,
  adminOnly,
  dosenOnly,
} = require("../../middleware/authMiddleware");
const {
  addDataPenelitian,
  addDokumenPenelitian,
  getDataPenelitian,
  detailDataPenelitian,
  detailDokumenPenelitian,
  deleteDokumenPenelitian,
  editDokumenPenelitian,
  deleteDataPenelitian,
  editDataPenelitian,
  updateStatusPenelitian,
  filterDataPenelitian,
  approveStatusPenelitian,
  rejectedStatusPenelitian,
  getMasterKolaboratorExternal,
} = require("../../controllers/pelaks-penelitian/penelitianController");
const {
  getKelompokBidang,
  getKelompokBidangById,
  createKelompokBidang,
  updateKelompokBidang,
  deleteKelompokBidang,
} = require("../../controllers/master/kelompokBidangController");
const {
  getSkimKegiatan,
  getSkimKegiatanById,
  createSkimKegiatan,
  updateSkimKegiatan,
  deleteSkimKegiatan,
} = require("../../controllers/master/skimKegiatanController");
const {
  getJenisDokumen,
  getJenisDokumenById,
  createJenisDokumen,
  updateJenisDokumen,
  deleteJenisDokumen,
} = require("../../controllers/master/jenisDokumenController");
const {
  dokumenPenelitianUpload,
} = require("../../middleware/pelaks-penelitian/dokumenPenelitianUpload");

const router = express.Router();

// ============= MASTER DATA PENELITIAN ===========
// 1. Kelompok Bidang
router.get("/master/kelompok-bidang", protected, getKelompokBidang);
router.get("/master/kelompok-bidang/:id", protected, getKelompokBidangById);
router.post("/master/kelompok-bidang", protected, adminOnly, createKelompokBidang);
router.patch("/master/kelompok-bidang/:id", protected, adminOnly, updateKelompokBidang);
router.delete("/master/kelompok-bidang/:id", protected, adminOnly, deleteKelompokBidang);

// 2. Skim Kegiatan
router.get("/master/skim-kegiatan", protected, getSkimKegiatan);
router.get("/master/skim-kegiatan/:id", protected, getSkimKegiatanById);
router.post("/master/skim-kegiatan", protected, adminOnly, createSkimKegiatan);
router.patch("/master/skim-kegiatan/:id", protected, adminOnly, updateSkimKegiatan);
router.delete("/master/skim-kegiatan/:id", protected, adminOnly, deleteSkimKegiatan);

// 3. Jenis Dokumen
router.get("/master/jenis-dokumen", protected, getJenisDokumen);
router.get("/master/jenis-dokumen/:id", protected, getJenisDokumenById);
router.post("/master/jenis-dokumen", protected, adminOnly, createJenisDokumen);
router.patch("/master/jenis-dokumen/:id", protected, adminOnly, updateJenisDokumen);
router.delete("/master/jenis-dokumen/:id", protected, adminOnly, deleteJenisDokumen);

// 4. Kolaborator Eksternal (Quick Read untuk Dropdown/List)
router.get("/master/kolaborator-external", protected, getMasterKolaboratorExternal);

// ============= PENELITIAN ======================
router.post(
  "/addPenelitian",
  protected,
  dokumenPenelitianUpload,
  addDataPenelitian
);
router.get("/getDatapenelitian", protected, getDataPenelitian);
router.get("/detailPenelitian/:penelitianId", protected, detailDataPenelitian);
router.patch(
  "/editPenelitian/:penelitianId",
  protected,
  dokumenPenelitianUpload,
  editDataPenelitian
);
router.put(
  "/editPenelitian/:penelitianId",
  protected,
  dokumenPenelitianUpload,
  editDataPenelitian
);
router.delete(
  "/deletePenelitian/:penelitianId",
  protected,
  deleteDataPenelitian
);
router.patch(
  "/approveStatus/:penelitianId",
  protected,
  adminOnly,
  approveStatusPenelitian
);
router.patch(
  "/rejectStatus/:penelitianId",
  protected,
  adminOnly,
  rejectedStatusPenelitian
);
router.get("/filter", protected, filterDataPenelitian);
// ============= END PENELITIAN =====================

// ============= DOKUMEN PENELITIAN ==============
router.post(
  "/addDokumenPenelitian",
  protected,
  dokumenPenelitianUpload,
  addDokumenPenelitian
);
router.get("/detailDokumen/:dokumenId", protected, detailDokumenPenelitian);
router.delete("/deleteDokumen/:dokumenId", protected, deleteDokumenPenelitian);
router.patch(
  "/editDokumen/:dokumenId",
  protected,
  dokumenPenelitianUpload,
  editDokumenPenelitian
);
// ============= END DOKUMEN PENELITIAN ==========

module.exports = router;
