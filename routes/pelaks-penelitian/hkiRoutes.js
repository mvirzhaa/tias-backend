const express = require("express");
const { protected, adminOnly } = require("../../middleware/authMiddleware");
const { hkiUpload } = require("../../middleware/pelaks-penelitian/hkiUpload");
const {
  addDataHki,
  getDataHki,
  detailDataHki,
  deleteHki,
  editDataHki,
  deleteDokumenHki,
  addDokumenHki,
  detailDokumenHki,
  editDokumenHki,
  filterDataHki,
  approveStatusHki,
  rejectStatusHki,
} = require("../../controllers/pelaks-penelitian/hkiController");

const router = express.Router();

// ============= KEKAYAAN INTELEKTUAL (HKI) ======================
router.post("/addHki", protected, hkiUpload, addDataHki);
router.get("/getDataHki", protected, getDataHki);
router.get("/detailHki/:hkiId", protected, detailDataHki);
router.patch("/editHki/:hkiId", protected, hkiUpload, editDataHki);
router.put("/editHki/:hkiId", protected, hkiUpload, editDataHki);
router.delete("/deleteHki/:hkiId", protected, deleteHki);
router.patch("/approveStatus/:hkiId", protected, adminOnly, approveStatusHki);
router.patch("/rejectStatus/:hkiId", protected, adminOnly, rejectStatusHki);
router.get("/filterHki", protected, filterDataHki);
// ============= END KEKAYAAN INTELEKTUAL ========================

// ============= DOKUMEN HKI =====================================
router.post("/addDokumen", protected, hkiUpload, addDokumenHki);
router.get("/detailDokumen/:dokumenId", protected, detailDokumenHki);
router.delete("/deleteDokumen/:dokumenId", protected, deleteDokumenHki);
router.patch("/editDokumen/:dokumenId", protected, hkiUpload, editDokumenHki);
router.put("/editDokumen/:dokumenId", protected, hkiUpload, editDokumenHki);
// ============= END DOKUMEN HKI =================================

module.exports = router;
