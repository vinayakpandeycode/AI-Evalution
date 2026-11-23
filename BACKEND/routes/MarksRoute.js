const express = require("express");
const mongoose = require("mongoose");
const Evaluation = require("../models/Evaluation");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();

router.get("/", requireAuth, async (req, res) => {
  try {
    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ message: "Missing evaluation ID" });
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid evaluation ID" });
    }

    const evaluation = await Evaluation.findOne({
      _id: id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found" });
    }

    return res.json({ message: "Evaluation retrieved", evaluation });
  } catch (error) {
    console.error("Could not retrieve evaluation:", error);
    return res.status(500).json({ message: "Could not retrieve evaluation." });
  }
});

module.exports = router;
