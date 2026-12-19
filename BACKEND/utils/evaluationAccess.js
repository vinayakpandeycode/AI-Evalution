const mongoose = require("mongoose");

async function findOwnedEvaluation(Evaluation, id, userId) {
  if (!mongoose.isValidObjectId(id)) return null;
  return Evaluation.findOne({ _id: id, owner: userId });
}

module.exports = { findOwnedEvaluation };
