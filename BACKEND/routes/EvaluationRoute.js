const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");

const Evaluation = require("../models/Evaluation");
const requireAuth = require("../middleware/requireAuth");
const { extractDocumentText } = require("../utils/geminiExtractor");
const {
  extractQuestionPaper,
  extractStudentAnswers,
  matchAnswers,
  matchAnswersWithAI,
  suggestReferenceAnswers,
  evaluateQuestions,
  EvaluationInputError,
  proposeMarkDistribution,
  validateProposedMarkDistribution,
} = require("../utils/evaluationEngine");
const {
  normalizeReferenceAnswers,
  hasCompleteReferenceAnswers,
} = require("../utils/answerKey");
const {
  MARK_TOLERANCE,
  MarkDistributionError,
  buildAttemptGroups,
  calculateAttemptableTotals,
  getDistributionStatus,
  normalizeMaximumMarks,
  normalizeSectionName,
  removeRedundantAlternativeAttemptRules,
  validateConfirmedDistribution,
  findUnresolvedAnswers,
  findUnmatchedAnswerIndexes,
} = require("../utils/examWorkflow");
const { normalizeTeacherMarks } = require("../utils/teacherReview");
const {
  storeDocument,
  getDocumentStream,
  getDocumentBuffer,
  deleteDocument,
} = require("../utils/documentStore");
const { createEvaluationPdf } = require("../utils/pdfReport");
const { isSupportedDocumentBuffer } = require("../utils/documentValidation");

const router = express.Router();
const MAX_UPLOAD_SIZE = 20 * 1024 * 1024;
const ALLOWED_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_SIZE, files: 20 },
  fileFilter: (req, file, callback) => {
    if (!ALLOWED_TYPES.includes(file.mimetype)) {
      return callback(new Error("Upload PDF, JPG, JPEG, or PNG documents."));
    }
    callback(null, true);
  },
});

function handleUpload(fieldName) {
  return (req, res, next) => {
    upload.array(fieldName, 20)(req, res, (error) => {
      if (error) {
        return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
          message:
            error.code === "LIMIT_FILE_SIZE"
              ? "Each document must be 20 MB or smaller."
              : error.message,
        });
      }
      if (!req.files?.length) {
        const label =
          fieldName === "questionPaper" ? "question paper" : "answer sheet";
        return res
          .status(400)
          .json({ message: `Upload at least one ${label} document.` });
      }
      const totalSize = req.files.reduce(
        (total, file) => total + file.size,
        0
      );
      if (totalSize > MAX_UPLOAD_SIZE) {
        return res.status(413).json({
          message: "The total upload must be 20 MB or smaller.",
        });
      }
      for (const file of req.files) {
        if (!isSupportedDocumentBuffer(file.buffer, file.mimetype)) {
          return res.status(400).json({
            message: "The uploaded content does not match its file type.",
          });
        }
      }
      return next();
    });
  };
}

function toPlain(value) {
  return typeof value?.toObject === "function" ? value.toObject() : value;
}

function publicFile(file, evaluationId, kind) {
  const plain = toPlain(file);
  return {
    fileId: plain.fileId,
    filename: plain.filename,
    mimeType: plain.mimeType,
    url: `/api/evaluations/${evaluationId}/${kind}/${plain.fileId}`,
  };
}

function publicEvaluation(evaluation) {
  const plain = toPlain(evaluation);
  if (!plain) return null;
  const id = plain._id;
  return {
    ...plain,
    questionPaper: {
      files: (plain.questionPaperFiles || []).map((file) =>
        publicFile(file, id, "question-paper")
      ),
    },
    answerSheet: {
      files: (plain.answerSheetFiles || []).map((file) =>
        publicFile(file, id, "answer-sheet")
      ),
    },
  };
}

function normalizeExamDetails(details) {
  const source = details && typeof details === "object" ? details : {};
  const attemptRules = Array.isArray(source.attemptRules)
    ? source.attemptRules
        .filter(
          (rule) =>
            rule &&
            typeof rule.section === "string" &&
            rule.section.trim()
        )
        .map((rule) => ({
          section: rule.section.trim(),
          attemptAny: Number(rule.attemptAny),
          totalQuestions: Number(rule.totalQuestions),
        }))
        .filter(
          (rule) =>
            Number.isInteger(rule.attemptAny) &&
            Number.isInteger(rule.totalQuestions)
        )
    : [];
  return {
    examName:
      typeof source.examName === "string" ? source.examName.trim() : "",
    subject: typeof source.subject === "string" ? source.subject.trim() : "",
    classLevel:
      typeof source.classLevel === "string" ? source.classLevel.trim() : "",
    semester:
      typeof source.semester === "string" ? source.semester.trim() : "",
    examType:
      typeof source.examType === "string" ? source.examType.trim() : "",
    durationMinutes:
      source.durationMinutes == null ? null : Number(source.durationMinutes),
    totalMarks: source.totalMarks == null ? null : Number(source.totalMarks),
    instructions: Array.isArray(source.instructions)
      ? source.instructions.filter((item) => typeof item === "string")
      : [],
    reviewNotes: Array.isArray(source.reviewNotes)
      ? source.reviewNotes.filter((note) => typeof note === "string")
      : [],
    attemptRules,
  };
}

function alignAttemptRuleSections(attemptRules, questions) {
  const sectionNames = [
    ...new Set(
      questions
        .map((question) => String(question.section || "").trim())
        .filter(Boolean)
    ),
  ];

  const alignedRules = (attemptRules || []).map((rule) => {
    const exact = sectionNames.find(
      (section) =>
        section.toLowerCase() === String(rule.section).trim().toLowerCase()
    );
    if (exact) return { ...rule, section: exact };

    const normalizeName = (value) =>
      String(value)
        .trim()
        .toLowerCase()
        .replace(/^section\s+/, "");
    const alias = sectionNames.find(
      (section) => normalizeName(section) === normalizeName(rule.section)
    );
    return alias ? { ...rule, section: alias } : rule;
  });
  return removeRedundantAlternativeAttemptRules(questions, alignedRules);
}

async function cleanupStoredDocuments(files) {
  await Promise.allSettled(
    (files || []).map((file) => deleteDocument(file.fileId))
  );
}

function calculateAttemptAwareAwards(questions, evaluations, maximumMarks) {
  const actualQuestions = questions.questions || [];
  const rules = new Map(
    removeRedundantAlternativeAttemptRules(
      actualQuestions,
      questions.examDetails?.attemptRules || []
    )
      .filter((rule) => rule?.section)
      .map((rule) => [normalizeSectionName(rule.section), rule])
  );
  const attemptableTotals = calculateAttemptableTotals(
    actualQuestions,
    evaluations,
    [...rules.values()]
  );
  const configuredMaximum = normalizeMaximumMarks(maximumMarks);
  if (
    !attemptableTotals.complete ||
    Math.abs(attemptableTotals.totalMaximum - configuredMaximum) >
      MARK_TOLERANCE
  ) {
    throw new MarkDistributionError(
      `The evaluated question groups total ${attemptableTotals.totalMaximum}, but the configured maximum is ${configuredMaximum}.`
    );
  }
  const sections = new Map();

  actualQuestions.forEach((question) => {
    const section =
      String(question.section || "Unsectioned").trim() || "Unsectioned";
    const sectionKey = normalizeSectionName(section);
    if (!sections.has(sectionKey)) {
      sections.set(sectionKey, { section, questions: [] });
    }
    sections.get(sectionKey).questions.push(question);
  });

  let attemptedQuestions = 0;
  let unattemptedQuestions = 0;
  let correctQuestions = 0;
  let partiallyCorrectQuestions = 0;
  let incorrectQuestions = 0;
  let unansweredMarks = 0;
  const sectionStatistics = [];

  for (const [sectionKey, sectionData] of sections) {
    const { section, questions: sectionQuestions } = sectionData;
    const rule = rules.get(sectionKey);
    const groups = buildAttemptGroups(
      sectionQuestions,
      rule ? [rule] : []
    );
    let selectedGroups = groups;
    if (rule) {
      selectedGroups = groups
        .map((group) => ({
          group,
          awarded: group.units.reduce((sum, unit) => {
            const alternativeMarks = unit.questions.map((question) => {
              const index = actualQuestions.findIndex(
                (item) => item.questionNumber === question.questionNumber
              );
              return Number(evaluations[index]?.marksAwarded || 0);
            });
            return sum + Math.max(...alternativeMarks);
          }, 0),
        }))
        .sort((left, right) => right.awarded - left.awarded)
        .slice(0, rule.attemptAny)
        .map((item) => item.group);
    }

    let sectionAwarded = 0;
    let sectionMaximum = 0;
    for (const group of selectedGroups) {
      for (const unit of group.units) {
        const candidates = unit.questions.map((question) => {
          const index = actualQuestions.findIndex(
            (item) => item.questionNumber === question.questionNumber
          );
          return {
            question,
            result: evaluations[index],
            marks: Number(evaluations[index]?.marksAwarded || 0),
          };
        });
        const selected = unit.choiceGroupId
          ? candidates.sort((left, right) => right.marks - left.marks)[0]
          : candidates[0];

        const maxMarks = Number(selected.question.maxMarks || 0);
        const result = selected.result || {};
        sectionMaximum += maxMarks;
        sectionAwarded += Number(result.marksAwarded || 0);

        if (
          !Number.isInteger(selected.question.answerIndex) ||
          selected.question.answerIndex < 0
        ) {
          unattemptedQuestions += 1;
          unansweredMarks += maxMarks;
        } else {
          attemptedQuestions += 1;
          if (result.correctness === "correct") correctQuestions += 1;
          else if (result.correctness === "partially_correct")
            partiallyCorrectQuestions += 1;
          else incorrectQuestions += 1;
        }
      }
    }

    sectionStatistics.push({
      section,
      totalAwarded: sectionAwarded,
      totalMaximum: sectionMaximum,
      questions: selectedGroups.length,
      percentage: sectionMaximum
        ? (sectionAwarded / sectionMaximum) * 100
        : 0,
    });
  }

  return {
    totalAwarded: attemptableTotals.totalAwarded,
    totalMaximum: attemptableTotals.totalMaximum,
    percentage: attemptableTotals.totalMaximum
      ? (attemptableTotals.totalAwarded / attemptableTotals.totalMaximum) * 100
      : 0,
    sectionStatistics,
    attemptedQuestions,
    unattemptedQuestions,
    correctQuestions,
    partiallyCorrectQuestions,
    incorrectQuestions,
    unansweredMarks,
  };
}

router.get("/", requireAuth, async (req, res) => {
  try {
    const evaluations = await Evaluation.find({ owner: req.userId })
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    return res.json({ evaluations });
  } catch (error) {
    console.error("Could not list evaluations:", error);
    return res
      .status(500)
      .json({ message: "Could not list evaluations." });
  }
});

router.post(
  "/question-paper",
  requireAuth,
  handleUpload("questionPaper"),
  async (req, res) => {
    const storedFiles = [];
    try {
      const maximumMarks = normalizeMaximumMarks(req.body.maximumMarks);
      const difficulty = ["Easy", "Medium", "Tough"].includes(req.body.difficulty)
        ? req.body.difficulty
        : "Medium";

      const extractedParts = [];
      for (const file of req.files) {
        const text = await extractDocumentText(file.buffer, file.mimetype);
        if (!text?.trim()) {
          throw new Error(
            `No readable text could be extracted from ${file.originalname}.`
          );
        }
        extractedParts.push(
          `[Document: ${file.originalname}]\n${text.trim()}`
        );
      }
      const questionPaperText = extractedParts.join("\n\n");

      let extraction;
      try {
        extraction = await extractQuestionPaper(questionPaperText);
      } catch (error) {
        return res.status(502).json({
          message: "The question paper could not be structured.",
          error: error.message,
        });
      }

      const examDetails = normalizeExamDetails(extraction.examDetails);
      const questions = extraction.questions.map((question) => {
        const printedMarks =
          typeof question.printedMarks === "number" &&
          question.printedMarks > 0
            ? question.printedMarks
            : typeof question.maxMarks === "number" && question.maxMarks > 0
              ? question.maxMarks
            : null;
        return {
          questionNumber: question.questionNumber,
          question: question.question,
          questionType: question.questionType,
          mcqMode: question.mcqMode,
          options: question.options || [],
          maxMarks: question.maxMarks ?? printedMarks,
          printedMarks,
          extractionConfidence: question.extractionConfidence,
          section: question.section,
          choiceGroupId: question.choiceGroupId || "",
          attemptGroupId: question.attemptGroupId || "",
          markingNotes: question.markingNotes || [],
          answerIndex: null,
          answerStatus: "unknown",
          matchConfidence: 0,
          matchStatus: "unmatched",
          requiresMatchReview: true,
        };
      });
      examDetails.attemptRules = alignAttemptRuleSections(
        examDetails.attemptRules,
        questions
      );

      const status = getDistributionStatus(
        questions,
        maximumMarks,
        examDetails.attemptRules
      );
      if (!status.complete || !status.matchesMaximum) {
        try {
          const allocations = await proposeMarkDistribution(
            questions,
            maximumMarks,
            examDetails.attemptRules
          );
          validateProposedMarkDistribution(
            {
              allocations: allocations.map((marks, index) => ({
                questionNumber: questions[index].questionNumber,
                maxMarks: marks,
              })),
            },
            questions,
            maximumMarks,
            examDetails.attemptRules
          );
          const normalized = validateConfirmedDistribution(
            questions,
            allocations.map((marks, index) => ({
              questionNumber: questions[index].questionNumber,
              maxMarks: marks,
            })),
            maximumMarks,
            examDetails.attemptRules
          );
          normalized.forEach((question, index) => {
            questions[index].maxMarks = question.maxMarks;
          });
        } catch (proposalError) {
          console.warn(
            "Mark distribution proposal could not be confirmed:",
            proposalError.message
          );
        }
      }

      for (const file of req.files) {
        const fileId = await storeDocument(
          file.buffer,
          file.originalname,
          file.mimetype
        );
        storedFiles.push({
          fileId,
          filename: file.originalname,
          mimeType: file.mimetype,
        });
      }

      const evaluation = await Evaluation.create({
        owner: req.userId,
        difficulty,
        maximumMarks,
        workflowStage: "paper_analysis",
        examDetails,
        questionPaperText,
        questions,
        questionPaperFiles: storedFiles,
        status: "needs_review",
      });
      const publicValue = publicEvaluation(evaluation);
      return res.status(201).json({
        id: evaluation._id,
        maximumMarks,
        difficulty,
        examDetails,
        questions,
        markDistribution: getDistributionStatus(
          questions,
          maximumMarks,
          examDetails.attemptRules
        ),
        questionPaper: publicValue.questionPaper,
        evaluation: publicValue,
      });
    } catch (error) {
      await cleanupStoredDocuments(storedFiles);
      if (error instanceof MarkDistributionError) {
        return res.status(400).json({ message: error.message });
      }
      console.error("Question paper analysis failed:", error);
      return res.status(error.status || 500).json({
        message: error.message || "Question paper analysis failed.",
      });
    }
  }
);

router.post(
  "/:id/marking-scheme/confirm",
  requireAuth,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid evaluation ID." });
      }
      const evaluation = await Evaluation.findOne({
        _id: req.params.id,
        owner: req.userId,
      });
      if (!evaluation) {
        return res.status(404).json({ message: "Evaluation not found." });
      }
      if (
        evaluation.status === "evaluating" ||
        evaluation.status === "evaluated" ||
        evaluation.workflowStage === "answer_sheet_uploaded"
      ) {
        return res.status(409).json({
          message: "The marking scheme can no longer be changed.",
        });
      }
      const maximumMarks = normalizeMaximumMarks(evaluation.maximumMarks);
      evaluation.examDetails.attemptRules = alignAttemptRuleSections(
        evaluation.examDetails?.attemptRules || [],
        evaluation.questions
      );
      const normalized = validateConfirmedDistribution(
        evaluation.questions,
        req.body.questions,
        maximumMarks,
        evaluation.examDetails?.attemptRules || []
      );
      evaluation.questions = normalized;
      evaluation.maximumMarks = maximumMarks;
      evaluation.workflowStage = "marking_scheme_confirmed";
      evaluation.markDistributionConfirmedAt = new Date();
      evaluation.answerKeyStatus = "pending";
      evaluation.answerKeySource = null;
      evaluation.answerKeyApprovedAt = null;
      evaluation.referenceAnswers = [];
      await evaluation.save();
      return res.json({
        id: evaluation._id,
        maximumMarks,
        workflowStage: evaluation.workflowStage,
        questions: evaluation.questions,
        markDistribution: getDistributionStatus(
          evaluation.questions,
          maximumMarks,
          evaluation.examDetails?.attemptRules || []
        ),
      });
    } catch (error) {
      if (error instanceof MarkDistributionError) {
        return res.status(400).json({ message: error.message });
      }
      console.error("Marking scheme confirmation failed:", error);
      return res.status(500).json({
        message: "Marking scheme could not be confirmed.",
      });
    }
  }
);

router.post(
  "/:id/answer-sheet",
  requireAuth,
  handleUpload("answerCopy"),
  async (req, res) => {
    const storedFiles = [];
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid evaluation ID." });
      }
      const evaluation = await Evaluation.findOne({
        _id: req.params.id,
        owner: req.userId,
      });
      if (!evaluation) {
        return res.status(404).json({ message: "Evaluation not found." });
      }
      if (evaluation.workflowStage !== "marking_scheme_confirmed") {
        return res.status(409).json({
          message:
            "Confirm the marking scheme before uploading the answer sheet.",
        });
      }

      const extractedParts = [];
      for (const file of req.files) {
        const text = await extractDocumentText(file.buffer, file.mimetype);
        if (!text?.trim()) {
          throw new Error(
            `No readable text could be extracted from ${file.originalname}.`
          );
        }
        extractedParts.push(
          `[Document: ${file.originalname}]\n${text.trim()}`
        );
        const fileId = await storeDocument(
          file.buffer,
          file.originalname,
          file.mimetype
        );
        storedFiles.push({
          fileId,
          filename: file.originalname,
          mimeType: file.mimetype,
        });
      }

      let answers = await extractStudentAnswers(extractedParts.join("\n\n"));
      let matches = matchAnswers(evaluation.questions, answers);
      try {
        matches = await matchAnswersWithAI(evaluation.questions, answers);
      } catch (error) {
        console.warn(
          "Semantic answer matching fallback used:",
          error.message
        );
      }

      evaluation.questions = evaluation.questions.map((question, index) => ({
        ...question.toObject(),
        answerIndex: matches[index].answerIndex,
        matchConfidence: matches[index].matchConfidence,
        matchStatus: matches[index].status,
        requiresMatchReview: matches[index].requiresReview,
        answerStatus:
          Number.isInteger(matches[index].answerIndex) &&
          answers[matches[index].answerIndex]?.answer?.trim()
            ? "answered"
            : "unanswered",
      }));
      evaluation.answers = answers;
      evaluation.answerCopyText = extractedParts.join("\n\n");
      evaluation.answerSheetFiles = storedFiles;
      if (storedFiles[0]) {
        evaluation.answerSheetFile = {
          fileId: storedFiles[0].fileId,
          filename: storedFiles[0].filename,
          mimeType: storedFiles[0].mimeType,
        };
      }
      evaluation.workflowStage = "answer_sheet_uploaded";
      evaluation.reviewReasons =
        findUnresolvedAnswers(evaluation.questions, evaluation.answers).map(
          (question) =>
            `Question ${question.questionNumber} needs answer review.`
        );
      await evaluation.save();

      return res.status(201).json({
        id: evaluation._id,
        answers,
        questions: evaluation.questions,
        unresolvedQuestions: findUnresolvedAnswers(
          evaluation.questions,
          evaluation.answers
        ).map((question) => question.questionNumber),
        unmatchedAnswerIndexes: findUnmatchedAnswerIndexes(
          evaluation.questions,
          evaluation.answers
        ),
        workflowStage: evaluation.workflowStage,
      });
    } catch (error) {
      await cleanupStoredDocuments(storedFiles);
      console.error("Answer sheet processing failed:", error);
      return res.status(error.status || 500).json({
        message: error.message || "Answer sheet processing failed.",
      });
    }
  }
);

router.patch("/:id/review", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    if (evaluation.status === "evaluating" || evaluation.status === "evaluated") {
      return res.status(409).json({
        message: "This evaluation can no longer be changed.",
      });
    }

    if (Array.isArray(req.body.questions)) {
      if (req.body.questions.length !== evaluation.questions.length) {
        return res
          .status(400)
          .json({ message: "Provide one entry for every extracted question." });
      }
      if (
        req.body.questions.some(
          (question, index) =>
            !question ||
            question.questionNumber !==
              evaluation.questions[index].questionNumber
        )
      ) {
        return res.status(400).json({
          message: "Question numbers and order must match the extracted paper.",
        });
      }
      evaluation.questions = evaluation.questions.map((existing, index) => {
        const proposed = req.body.questions[index];
        return {
          ...existing.toObject(),
          questionNumber:
            typeof proposed.questionNumber === "string"
              ? proposed.questionNumber.trim()
              : existing.questionNumber,
          question:
            typeof proposed.question === "string"
              ? proposed.question.trim()
              : existing.question,
          questionType: proposed.questionType ?? existing.questionType,
          mcqMode: proposed.mcqMode ?? existing.mcqMode,
          options: Array.isArray(proposed.options)
            ? proposed.options
            : existing.options,
          maxMarks:
            proposed.maxMarks == null
              ? existing.maxMarks
              : Number(proposed.maxMarks),
          printedMarks:
            proposed.printedMarks == null
              ? existing.printedMarks
              : Number(proposed.printedMarks),
          section:
            typeof proposed.section === "string"
              ? proposed.section.trim()
              : existing.section,
          choiceGroupId:
            typeof proposed.choiceGroupId === "string"
              ? proposed.choiceGroupId.trim()
              : existing.choiceGroupId,
          attemptGroupId:
            typeof proposed.attemptGroupId === "string"
              ? proposed.attemptGroupId.trim()
              : existing.attemptGroupId,
          markingNotes: Array.isArray(proposed.markingNotes)
            ? proposed.markingNotes
            : existing.markingNotes,
          answerIndex: Number.isInteger(proposed.answerIndex)
            ? proposed.answerIndex
            : proposed.answerIndex === null
              ? null
            : existing.answerIndex,
          matchConfidence:
            proposed.matchConfidence ?? existing.matchConfidence,
          matchStatus: proposed.matchStatus ?? existing.matchStatus,
          requiresMatchReview:
            proposed.requiresMatchReview ?? existing.requiresMatchReview,
          answerStatus: proposed.answerStatus ?? existing.answerStatus,
        };
      });
    }
    if (Array.isArray(req.body.answers)) {
      evaluation.answers = req.body.answers;
    }
    if (req.body.examDetails) {
      const existingAttemptRules =
        evaluation.examDetails?.attemptRules || [];
      const normalizedDetails = normalizeExamDetails(req.body.examDetails);
      if (!Array.isArray(req.body.examDetails.attemptRules)) {
        normalizedDetails.attemptRules = existingAttemptRules;
      }
      normalizedDetails.attemptRules = alignAttemptRuleSections(
        normalizedDetails.attemptRules,
        evaluation.questions
      );
      evaluation.examDetails = normalizedDetails;
    }
    if (Array.isArray(req.body.referenceAnswers)) {
      if (req.body.referenceAnswers.length !== evaluation.questions.length) {
        return res.status(400).json({
          message: "Provide one answer-key entry for every question.",
        });
      }
      const completedIndexes = req.body.referenceAnswers
        .map((reference, index) =>
          typeof reference?.answer === "string" && reference.answer.trim()
            ? index
            : -1
        )
        .filter((index) => index >= 0);
      const normalized = normalizeReferenceAnswers(
        completedIndexes.map((index) => evaluation.questions[index]),
        completedIndexes.map((index) => req.body.referenceAnswers[index])
      );
      evaluation.referenceAnswers = normalized;
    }
    if (["teacher", "ai"].includes(req.body.answerKeySource)) {
      evaluation.answerKeySource = req.body.answerKeySource;
    }
    if (req.body.answerKeyApproved === true) {
      if (
        !hasCompleteReferenceAnswers(
          evaluation.questions,
          evaluation.referenceAnswers
        )
      ) {
        return res.status(400).json({
          message: "Approve only after providing an answer for every question.",
        });
      }
      evaluation.answerKeyStatus = "approved";
      evaluation.answerKeyApprovedAt = new Date();
    } else if (
      req.body.answerKeyApproved === false ||
      Array.isArray(req.body.questions) ||
      Array.isArray(req.body.referenceAnswers)
    ) {
      const keyIsComplete = hasCompleteReferenceAnswers(
        evaluation.questions,
        evaluation.referenceAnswers
      );
      evaluation.answerKeyStatus =
        evaluation.answerKeySource === "ai" && keyIsComplete
          ? "ai_generated"
          : "pending";
      evaluation.answerKeyApprovedAt = null;
    }
    await evaluation.save();
    return res.json({ evaluation: publicEvaluation(evaluation) });
  } catch (error) {
    if (error.name === "AnswerKeyValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Evaluation review save failed:", error);
    return res
      .status(500)
      .json({ message: "Evaluation review could not be saved." });
  }
});

router.post("/:id/answer-key/suggest", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    if (evaluation.status === "evaluating" || evaluation.status === "evaluated") {
      return res.status(409).json({
        message: "The answer key cannot be changed after evaluation starts.",
      });
    }

    const requestedNumbers = req.body.questionNumbers;
    if (
      requestedNumbers !== undefined &&
      (!Array.isArray(requestedNumbers) ||
        requestedNumbers.some((number) => typeof number !== "string"))
    ) {
      return res.status(400).json({
        message: "Question numbers to generate must be provided as a list.",
      });
    }
    const currentByQuestion = new Map(
      evaluation.referenceAnswers.map((reference) => [
        reference.question,
        reference,
      ])
    );
    const questionText = (question) =>
      `${question.questionNumber}. ${question.question}`;
    const teacherApproved =
      evaluation.answerKeySource === "teacher" &&
      evaluation.answerKeyStatus === "approved" &&
      Boolean(evaluation.answerKeyApprovedAt);

    const selectedQuestions = evaluation.questions.filter((question) => {
      const existing = currentByQuestion.get(questionText(question));

      if (
        teacherApproved &&
        typeof existing?.answer === "string" &&
        existing.answer.trim()
      ) {
        return false;
      }

      return requestedNumbers
        ? requestedNumbers.includes(question.questionNumber)
        : !(
            typeof existing?.answer === "string" &&
            existing.answer.trim()
          );
    });

    const generatedByQuestion = new Map();
    const failedQuestions = [];

    for (const question of selectedQuestions) {
      try {
        const [suggested] = await suggestReferenceAnswers(
          [question],
          {
            ...evaluation.examDetails?.toObject?.(),
            ...evaluation.examDetails,
            questionPaperContext: evaluation.questionPaperText,
          }
        );

        if (
          !suggested ||
          typeof suggested.answer !== "string" ||
          !suggested.answer.trim()
        ) {
          throw new AnswerKeyValidationError(
            `AI could not generate a valid answer for question ${question.questionNumber}.`
          );
        }

        generatedByQuestion.set(questionText(question), {
          ...suggested,
          question: questionText(question),
        });
      } catch (error) {
        failedQuestions.push({
          questionNumber: question.questionNumber,
          message:
            error.message ||
            "The model answer could not be generated.",
        });
      }
    }

    const readyQuestions = [];
    const readyAnswers = [];

    for (const question of evaluation.questions) {
      const key = questionText(question);
      const generated = generatedByQuestion.get(key);
      const existing = currentByQuestion.get(key);

      const reference =
        generated?.answer?.trim() ? generated : existing;

      if (
        typeof reference?.answer === "string" &&
        reference.answer.trim()
      ) {
        readyQuestions.push(question);

        const referenceData =
          typeof reference.toObject === "function"
            ? reference.toObject()
            : reference;

        readyAnswers.push({
          ...referenceData,
          question: key,
        });
      }
    }
    const normalized = normalizeReferenceAnswers(
      readyQuestions,
      readyAnswers
    );

    evaluation.referenceAnswers = normalized;

    if (generatedByQuestion.size > 0) {
      evaluation.answerKeySource = "ai";
    }

    const keyIsComplete =
      readyQuestions.length === evaluation.questions.length;

    if (teacherApproved && generatedByQuestion.size === 0 && keyIsComplete) {
      evaluation.answerKeyStatus = "approved";
    } else if (
      keyIsComplete &&
      evaluation.answerKeySource === "ai"
    ) {
      evaluation.answerKeyStatus = "ai_generated";
      evaluation.answerKeyApprovedAt = null;
    } else {
      evaluation.answerKeyStatus = "pending";
      evaluation.answerKeyApprovedAt = null;
    }

    await evaluation.save();




    const answersByQuestion = new Map(
      normalized.map((reference) => [reference.question, reference])
    );
    return res.json({
      referenceAnswers: evaluation.questions.map(
        (question) =>
          answersByQuestion.get(questionText(question)) || {
            question: questionText(question),
            answer: "",
          }
      ),
      failedQuestions,
      answerKeyStatus: evaluation.answerKeyStatus,
      answerKeySource: evaluation.answerKeySource,
    });
  } catch (error) {
    console.error("Answer-key suggestion failed:", error);
    return res.status(error.status || 500).json({
      message:
        error.message || "An AI-suggested answer key could not be created.",
    });
  }
});

router.post("/:id/evaluate", requireAuth, async (req, res) => {
  let claimAcquired = false;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    if (evaluation.status === "evaluated") {
      return res.json({
        evaluation: publicEvaluation(evaluation),
        totalAwarded: evaluation.totalAwarded,
        totalMaximum: evaluation.totalMaximum,
        percentage: evaluation.percentage,
      });
    }
    if (evaluation.status === "evaluating") {
      return res.status(409).json({
        message: "Evaluation is already in progress.",
      });
    }
    if (req.body.reviewConfirmed !== true) {
      return res
        .status(400)
        .json({
          message:
            "Confirm the extracted text and answer matching before evaluation.",
        });
    }
    if (
      evaluation.workflowStage !== "legacy" &&
      evaluation.workflowStage !== "answer_sheet_uploaded"
    ) {
      return res.status(409).json({
        message: "Upload and review the student answer sheet before evaluation.",
      });
    }
    if (
      evaluation.workflowStage !== "legacy" &&
      (!evaluation.markDistributionConfirmedAt ||
        !evaluation.answerSheetFiles?.length)
    ) {
      return res.status(400).json({
        message: "Confirm the marking scheme and upload the answer sheet first.",
      });
    }
    const teacherApprovedKey =
      evaluation.answerKeyStatus === "approved" &&
      Boolean(evaluation.answerKeyApprovedAt);
    const validatedAiKey =
      evaluation.answerKeySource === "ai" &&
      ["ai_generated", "suggested"].includes(evaluation.answerKeyStatus);
    if (
      evaluation.workflowStage !== "legacy" &&
      !teacherApprovedKey &&
      !validatedAiKey
    ) {
      return res.status(400).json({
        message:
          "Generate and validate all AI answers or explicitly approve the complete teacher answer key.",
      });
    }
    if (
      !hasCompleteReferenceAnswers(
        evaluation.questions,
        evaluation.referenceAnswers
      )
    ) {
      return res
        .status(400)
        .json({ message: "Provide a complete reference answer key first." });
    }
    if (
      evaluation.questions.some(
        (question) =>
          !Number.isFinite(question.maxMarks) || question.maxMarks <= 0
      )
    ) {
      return res.status(400).json({
        message: "Every question must have valid positive maximum marks.",
      });
    }
    if (evaluation.workflowStage !== "legacy") {
      const maximumMarks = normalizeMaximumMarks(evaluation.maximumMarks);
      const confirmedQuestions = validateConfirmedDistribution(
        evaluation.questions,
        evaluation.questions.map((question) => ({
          questionNumber: question.questionNumber,
          maxMarks: question.maxMarks,
        })),
        maximumMarks,
        evaluation.examDetails?.attemptRules || []
      );
      evaluation.questions = confirmedQuestions;
    }
    const mappedAnswerIndexes = evaluation.questions
      .map((question) => question.answerIndex)
      .filter((answerIndex) => answerIndex !== null && answerIndex !== undefined);
    if (
      evaluation.questions.some(
        (question) =>
          question.answerIndex !== null &&
          question.answerIndex !== undefined &&
          (!Number.isInteger(question.answerIndex) ||
            question.answerIndex < 0 ||
            question.answerIndex >= evaluation.answers.length)
      ) ||
      new Set(mappedAnswerIndexes).size !== mappedAnswerIndexes.length
    ) {
      return res.status(400).json({
        message: "Correct the invalid or duplicate student-answer matches.",
      });
    }
    const unresolvedMatches = evaluation.questions.filter(
      (question) =>
        Number.isInteger(question.answerIndex) &&
        question.requiresMatchReview === true
    );
    if (unresolvedMatches.length) {
      return res.status(400).json({
        message: "Verify every flagged question-to-answer match first.",
        unresolvedQuestions: unresolvedMatches.map(
          (question) => question.questionNumber
        ),
      });
    }
    if (
      findUnmatchedAnswerIndexes(evaluation.questions, evaluation.answers)
        .length
    ) {
      return res.status(400).json({
        message: "Match or remove every extracted answer segment before evaluation.",
      });
    }

    const unresolved = findUnresolvedAnswers(
      evaluation.questions,
      evaluation.answers,
      req.body.unansweredConfirmed || []
    );
    if (unresolved.length) {
      return res.status(400).json({
        message:
          "Resolve every unreadable or missing answer against the original answer sheet.",
        unresolvedQuestions: unresolved.map(
          (question) => question.questionNumber
        ),
      });
    }
    const lowConfidence = evaluation.answers.filter(
      (answer) =>
        Number(answer.confidence) < 0.75 &&
        answer.teacherVerified !== true
    );
    if (lowConfidence.length) {
      return res.status(400).json({
        message:
          "Verify every low-confidence transcription before evaluation.",
      });
    }

    const claimed = await Evaluation.findOneAndUpdate(
      {
        _id: evaluation._id,
        owner: req.userId,
        status: { $nin: ["evaluating", "evaluated"] },
      },
      { $set: { status: "evaluating" } },
      { new: true }
    );
    if (!claimed) {
      const latest = await Evaluation.findOne({
        _id: evaluation._id,
        owner: req.userId,
      });
      if (latest?.status === "evaluated") {
        return res.json({
          evaluation: publicEvaluation(latest),
          totalAwarded: latest.totalAwarded,
          totalMaximum: latest.totalMaximum,
          percentage: latest.percentage,
        });
      }
      return res.status(409).json({
        message: "Evaluation is already in progress.",
      });
    }
    claimAcquired = true;

    const result = await evaluateQuestions(
      evaluation.questions,
      evaluation.answers,
      evaluation.referenceAnswers,
      evaluation.difficulty,
      evaluation.examDetails?.attemptRules || []
    );
    const awards = calculateAttemptAwareAwards(
      {
        questions: evaluation.questions,
        examDetails: evaluation.examDetails,
      },
      result.evaluations,
      evaluation.maximumMarks
    );

    evaluation.evaluationDetails = result.evaluations;
    evaluation.totalAwarded = awards.totalAwarded;
    evaluation.totalMaximum = awards.totalMaximum;
    evaluation.percentage = awards.percentage;
    evaluation.grade =
      awards.percentage >= 75
        ? "A"
        : awards.percentage >= 60
          ? "B"
          : awards.percentage >= 50
            ? "C"
            : awards.percentage >= 40
              ? "D"
              : "F";
    evaluation.sectionStatistics = awards.sectionStatistics;
    evaluation.unansweredMarks = awards.unansweredMarks;
    evaluation.attemptedQuestions = awards.attemptedQuestions;
    evaluation.unattemptedQuestions = awards.unattemptedQuestions;
    evaluation.correctQuestions = awards.correctQuestions;
    evaluation.partiallyCorrectQuestions =
      awards.partiallyCorrectQuestions;
    evaluation.incorrectQuestions = awards.incorrectQuestions;
    evaluation.status = "evaluated";
    await evaluation.save();

    return res.json({
      evaluation: publicEvaluation(evaluation),
      totalAwarded: awards.totalAwarded,
      totalMaximum: awards.totalMaximum,
      percentage: awards.percentage,
    });
  } catch (error) {
    if (claimAcquired) {
      await Evaluation.updateOne(
        { _id: req.params.id, owner: req.userId, status: "evaluating" },
        { $set: { status: "needs_review" } }
      );
    }
    console.error("Evaluation failed:", error);
    if (
      error instanceof MarkDistributionError ||
      error instanceof EvaluationInputError ||
      error.name === "AnswerKeyValidationError"
    ) {
      return res.status(400).json({ message: error.message });
    }
    return res.status(error.status || 500).json({
      message: error.message || "Evaluation could not be completed.",
      details: error.details,
    });
  }
});

router.patch("/:id/teacher-review", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }

    const normalized = normalizeTeacherMarks(
      evaluation.questions,
      req.body.marks,
      req.body.approve === true,
      evaluation.examDetails?.attemptRules || []
    );
    evaluation.teacherEvaluationDetails = normalized.marks;

    const marksByQuestion = new Map(
      normalized.marks.map((mark) => [
        mark.questionNumber,
        mark.marksAwarded,
      ])
    );
    const teacherEvaluations = evaluation.questions.map((question) => {
      const marks = marksByQuestion.get(question.questionNumber) || 0;
      return {
        marksAwarded: marks,
        correctness:
          marks >= Number(question.maxMarks || 0) - 0.01
            ? "correct"
            : marks === 0
              ? "incorrect"
              : "partially_correct",
      };
    });
    const awards = calculateAttemptAwareAwards(
      {
        questions: evaluation.questions,
        examDetails: evaluation.examDetails,
      },
      teacherEvaluations,
      evaluation.maximumMarks
    );

    evaluation.teacherTotalAwarded = awards.totalAwarded;
    evaluation.teacherPercentage = awards.percentage;
    evaluation.teacherGrade =
      awards.percentage >= 75
        ? "A"
        : awards.percentage >= 60
          ? "B"
          : awards.percentage >= 50
            ? "C"
            : awards.percentage >= 40
              ? "D"
              : "F";
    evaluation.teacherReviewStatus =
      req.body.approve === true ? "approved" : "in_progress";
    if (req.body.approve === true) {
      evaluation.teacherApprovedAt = new Date();
    }
    await evaluation.save();
    return res.json({
      teacherTotalAwarded: evaluation.teacherTotalAwarded,
      teacherPercentage: evaluation.teacherPercentage,
      teacherGrade: evaluation.teacherGrade,
      teacherReviewStatus: evaluation.teacherReviewStatus,
    });
  } catch (error) {
    console.error("Teacher review failed:", error);
    return res.status(error.status || 400).json({
      message: error.message || "Teacher review could not be saved.",
      error: error.message,
    });
  }
});

router.get("/:id/report.pdf", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    if (!evaluation.evaluationDetails?.length) {
      return res
        .status(409)
        .json({ message: "Evaluation results are not available yet." });
    }

    const sourceBuffers = [];
    for (const file of [
      ...(evaluation.answerSheetFiles || []),
      ...(evaluation.questionPaperFiles || []),
    ]) {
      sourceBuffers.push({
        mimeType: file.mimeType,
        buffer: await getDocumentBuffer(file.fileId),
      });
    }
    const pdf = await createEvaluationPdf(evaluation, sourceBuffers);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="evaluation-${evaluation._id}.pdf"`
    );
    return res.send(pdf);
  } catch (error) {
    console.error("Evaluation PDF failed:", error);
    return res
      .status(500)
      .json({ message: "The evaluation PDF could not be generated." });
  }
});

async function serveEvaluationDocument(req, res, kind) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    const files =
      kind === "question-paper"
        ? evaluation.questionPaperFiles
        : evaluation.answerSheetFiles;
    const file = (files || []).find(
      (item) => String(item.fileId) === String(req.params.fileId)
    );
    if (!file || !mongoose.isValidObjectId(String(file.fileId))) {
      return res.status(404).json({ message: "Document not found." });
    }

    res.setHeader("Content-Type", file.mimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${String(file.filename).replace(/["\r\n]/g, "_")}"`
    );
    const stream = getDocumentStream(file.fileId);
    stream.once("error", () => {
      if (!res.headersSent) {
        res.status(404).json({ message: "Document not found." });
      } else {
        res.end();
      }
    });
    return stream.pipe(res);
  } catch (error) {
    console.error("Document retrieval failed:", error);
    return res
      .status(500)
      .json({ message: "Could not retrieve document." });
  }
}

router.get(
  "/:id/question-paper/:fileId",
  requireAuth,
  (req, res) => serveEvaluationDocument(req, res, "question-paper")
);

router.get(
  "/:id/answer-sheet/:fileId",
  requireAuth,
  (req, res) => serveEvaluationDocument(req, res, "answer-sheet")
);

router.get("/:id", requireAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid evaluation ID." });
    }
    const evaluation = await Evaluation.findOne({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    const publicValue = publicEvaluation(evaluation);
    return res.json({
      evaluation: publicValue,
      questionPaper: publicValue.questionPaper,
      answerSheet: publicValue.answerSheet,
    });
  } catch (error) {
    console.error("Could not retrieve evaluation:", error);
    return res
      .status(500)
      .json({ message: "Could not retrieve evaluation." });
  }
});

module.exports = router;
