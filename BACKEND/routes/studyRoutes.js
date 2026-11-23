const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");
const requireAuth = require("../middleware/requireAuth");
const LearningSet = require("../models/LearningSet");
const { extractDocumentText } = require("../utils/geminiExtractor");
const { extractQuestions } = require("../utils/evaluationEngine");
const { isSupportedDocumentBuffer } = require("../utils/documentValidation");
const { createLearningReportPdf } = require("../utils/learningReport");
const {
  VALID_DIFFICULTIES,
  generateMcqs,
  getLearningInsights,
  generateStudyPlan,
  scoreAnswers,
  solveQuestions,
} = require("../utils/studyEngine");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    if (
      ![
        "application/pdf",
        "image/jpeg",
        "image/jpg",
        "image/png",
      ].includes(file.mimetype)
    ) {
      return callback(
        new Error("Upload a PDF, JPG, JPEG, or PNG question paper.")
      );
    }
    return callback(null, true);
  },
});

function isValidText(value, maximum = 120) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maximum;
}

function publicQuestions(questions) {
  return questions.map((question) => ({
    questionNumber: question.questionNumber,
    prompt: question.prompt,
    options: question.options,
  }));
}

function handleUpload(req, res, next) {
  upload.single("questionPaper")(req, res, (error) => {
    if (!error) {
      if (
        req.file &&
        !isSupportedDocumentBuffer(req.file.buffer, req.file.mimetype)
      ) {
        return res.status(400).json({
          message: "The uploaded content does not match its file type.",
        });
      }
      return next();
    }
    return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      message: error.code === "LIMIT_FILE_SIZE"
        ? "The question paper must be 20 MB or smaller."
        : error.message,
    });
  });
}

router.post("/mcqs", requireAuth, async (req, res) => {
  try {
    const { subject, topic, difficulty, count, durationMinutes } = req.body || {};
    const questionCount = Number(count);
    const duration = Number(durationMinutes || 20);
    if (
      !isValidText(subject) ||
      !isValidText(topic) ||
      !VALID_DIFFICULTIES.includes(difficulty) ||
      !Number.isInteger(questionCount) ||
      questionCount < 1 ||
      questionCount > 20 ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 180
    ) {
      return res.status(400).json({
        message: "Provide subject, topic, difficulty, 1–20 questions, and a 1–180 minute duration.",
      });
    }

    const questions = await generateMcqs({
      subject: subject.trim(),
      topic: topic.trim(),
      difficulty,
      count: questionCount,
    });
    const studySet = await LearningSet.create({
      owner: req.userId,
      kind: "practice_test",
      title: `${topic.trim()} practice test`,
      subject: subject.trim(),
      topic: topic.trim(),
      difficulty,
      durationMinutes: duration,
      questions,
    });

    return res.status(201).json({
      id: studySet._id,
      title: studySet.title,
      subject: studySet.subject,
      topic: studySet.topic,
      difficulty: studySet.difficulty,
      durationMinutes: studySet.durationMinutes,
      questions: publicQuestions(studySet.questions),
    });
  } catch (error) {
    console.error("MCQ generation failed:", error.message);
    return res.status(error.status || 502).json({
      message: error.message || "MCQ generation failed.",
    });
  }
});

router.get("/recommendations", requireAuth, async (req, res) => {
  try {
    return res.json(await getLearningInsights(req.userId));
  } catch (error) {
    console.error("Learning history retrieval failed:", error.message);
    return res.status(500).json({ message: "Could not analyze evaluation history." });
  }
});

router.post("/study-plan", requireAuth, async (req, res) => {
  try {
    const insights = await getLearningInsights(req.userId);
    if (!insights.weakAreas.length) {
      return res.status(422).json({
        message: "A study plan is available after completed evaluations identify weak concepts.",
      });
    }

    const planDays = await generateStudyPlan(insights);
    const plan = await LearningSet.create({
      owner: req.userId,
      kind: "study_plan",
      title: "Personalized 7-day study plan",
      planDays,
    });
    return res.status(201).json({ id: plan._id, planDays });
  } catch (error) {
    console.error("Study plan generation failed:", error.message);
    return res.status(error.status || 502).json({
      message: error.message || "Study plan generation failed.",
    });
  }
});

router.post("/solver", requireAuth, handleUpload, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "Upload a question paper." });
    }
    const subject =
      typeof req.body.subject === "string" ? req.body.subject.trim() : "";
    const detailLevel =
      typeof req.body.detailLevel === "string"
        ? req.body.detailLevel
        : "step_by_step";
    if (!["concise", "standard", "step_by_step"].includes(detailLevel)) {
      return res.status(400).json({ message: "Choose a valid solution detail level." });
    }

    const text = await extractDocumentText(req.file.buffer, req.file.mimetype);
    if (!text.trim()) {
      return res.status(422).json({
        message: "No readable text was extracted. Check the paper or try a clearer scan.",
      });
    }
    const questions = await extractQuestions(text);
    const readableQuestions = questions.map((question) => ({
      questionNumber: question.questionNumber,
      question: question.question,
    }));
    const solutions = await solveQuestions(
      readableQuestions,
      subject,
      detailLevel
    );
    const studySet = await LearningSet.create({
      owner: req.userId,
      kind: "solver",
      title: "Question paper solution",
      subject,
      sourcePaperText: text.slice(0, 50000),
      solutions,
    });

    return res.status(201).json({
      id: studySet._id,
      subject,
      solutions: studySet.solutions,
    });
  } catch (error) {
    console.error("Question paper solver failed:", error.message);
    return res.status(error.status || 502).json({
      message: error.message || "Question paper could not be solved.",
    });
  }
});

router.get("/history", requireAuth, async (req, res) => {
  try {
    const history = await LearningSet.find({ owner: req.userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .select("_id kind title subject topic difficulty durationMinutes attempts planDays createdAt");
    return res.json({ history });
  } catch (error) {
    console.error("Learning history retrieval failed:", error.message);
    return res.status(500).json({ message: "Could not retrieve learning history." });
  }
});

router.patch("/:id/plan-days/:day", requireAuth, async (req, res) => {
  try {
    if (
      !mongoose.isValidObjectId(req.params.id) ||
      !Number.isInteger(Number(req.params.day)) ||
      typeof req.body?.completed !== "boolean"
    ) {
      return res.status(400).json({ message: "Provide a valid plan day and completion value." });
    }
    const plan = await LearningSet.findOne({
      _id: req.params.id,
      owner: req.userId,
      kind: "study_plan",
    });
    if (!plan) {
      return res.status(404).json({ message: "Study plan not found." });
    }
    const day = plan.planDays.find(
      (entry) => entry.day === Number(req.params.day)
    );
    if (!day) {
      return res.status(404).json({ message: "Study plan day not found." });
    }
    day.completed = req.body.completed;
    await plan.save();
    return res.json({ day: day.day, completed: day.completed });
  } catch (error) {
    console.error("Study plan progress update failed:", error.message);
    return res.status(500).json({ message: "Could not update study plan progress." });
  }
});

router.get("/:id/report.pdf", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: "Learning activity not found." });
    }
    const activity = await LearningSet.findOne({
      _id: req.params.id,
      owner: req.userId,
      owner: req.userId,
    });
    if (!activity) {
      return res.status(404).json({ message: "Learning activity not found." });
    }

    const pdf = await createLearningReportPdf(activity);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="learning-${activity._id}.pdf"`
    );
    return res.send(pdf);
  } catch (error) {
    console.error("Learning report generation failed:", error.message);
    return res.status(500).json({ message: "Could not create the learning report." });
  }
});

router.get("/:id", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: "Practice activity not found." });
    }
    const studySet = await LearningSet.findOne({
      _id: req.params.id,
      owner: req.userId,
      kind: "practice_test",
    });
    if (!studySet) {
      return res.status(404).json({ message: "Practice activity not found." });
    }
    return res.json({
      id: studySet._id,
      title: studySet.title,
      subject: studySet.subject,
      topic: studySet.topic,
      difficulty: studySet.difficulty,
      durationMinutes: studySet.durationMinutes,
      questions: publicQuestions(studySet.questions),
    });
  } catch (error) {
    console.error("Practice activity retrieval failed:", error.message);
    return res.status(500).json({ message: "Could not retrieve practice activity." });
  }
});

router.post("/:id/attempt", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: "Practice activity not found." });
    }
    const studySet = await LearningSet.findOne({
      _id: req.params.id,
      owner: req.userId,
      kind: "practice_test",
    });
    if (!studySet) {
      return res.status(404).json({ message: "Practice activity not found." });
    }
    let result;
    try {
      result = scoreAnswers(studySet.questions, req.body?.answers);
    } catch (validationError) {
      return res.status(400).json({ message: validationError.message });
    }
    studySet.attempts.push({
      answers: req.body.answers,
      score: result.score,
      maximum: result.maximum,
      completedAt: new Date(),
    });
    if (studySet.attempts.length > 50) studySet.attempts.shift();
    await studySet.save();

    return res.json({
      score: result.score,
      maximum: result.maximum,
      percentage: result.maximum
        ? (result.score / result.maximum) * 100
        : 0,
      review: result.review,
    });
  } catch (error) {
    console.error("Practice test submission failed:", error.message);
    return res.status(500).json({ message: "Could not submit this practice test." });
  }
});

module.exports = router;
