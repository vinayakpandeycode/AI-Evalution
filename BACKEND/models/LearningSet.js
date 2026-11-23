const mongoose = require("mongoose");

const LearningSetSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    kind: {
      type: String,
      enum: ["mcq_set", "practice_test", "solver", "study_plan"],
      required: true,
    },
    title: { type: String, trim: true, required: true },
    subject: { type: String, trim: true, default: "" },
    topic: { type: String, trim: true, default: "" },
    difficulty: {
      type: String,
      enum: ["Easy", "Medium", "Hard"],
      default: "Medium",
    },
    durationMinutes: { type: Number, min: 1, max: 180, default: 20 },
    questions: [
      {
        _id: false,
        questionNumber: { type: String, required: true },
        prompt: { type: String, required: true },
        options: [{ type: String }],
        correctOption: { type: Number, min: 0, max: 3 },
        explanation: { type: String, default: "" },
        confidence: { type: Number, min: 0, max: 1, default: 0 },
      },
    ],
    solutions: [
      {
        _id: false,
        questionNumber: { type: String, required: true },
        question: { type: String, required: true },
        answer: { type: String, default: "" },
        steps: [{ type: String }],
        confidence: { type: Number, min: 0, max: 1, default: 0 },
      },
    ],
    planDays: [
      {
        _id: false,
        day: { type: Number, min: 1, max: 30, required: true },
        focus: { type: String, required: true },
        activities: [{ type: String }],
        completed: { type: Boolean, default: false },
      },
    ],
    sourcePaperText: { type: String, default: "" },
    attempts: [
      {
        answers: [{ type: Number, min: -1, max: 3 }],
        score: { type: Number, min: 0, default: 0 },
        maximum: { type: Number, min: 0, default: 0 },
        completedAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

LearningSetSchema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model("LearningSet", LearningSetSchema);
