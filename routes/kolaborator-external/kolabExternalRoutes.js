const express = require("express");
const { protected } = require("../../middleware/authMiddleware");
const {
  addKolaborator,
  getKolaborator,
  editKolaborator,
  deleteKolaborator,
  detailKolaborator,
} = require("../../controllers/kolaborator-external/kolabExternalController");
const router = express.Router();

// ============= KOLABORATOR EXTERNAL ======================
// RESTful endpoints
router.get("/search", protected, getKolaborator);
router.get("/", protected, getKolaborator);
router.post("/", protected, addKolaborator);
router.get("/:extId", protected, detailKolaborator);
router.patch("/:extId", protected, editKolaborator);
router.delete("/:extId", protected, deleteKolaborator);

// Legacy aliases (backward compatibility)
router.post("/addKolab", protected, addKolaborator);
router.get("/getKolab", protected, getKolaborator);
router.get("/detailKolab/:extId", protected, detailKolaborator);
router.patch("/editKolab/:extId", protected, editKolaborator);
router.delete("/deleteKolab/:extId", protected, deleteKolaborator);
// ============= END KOLABORATOR EXTERNAL ==================

module.exports = router;
