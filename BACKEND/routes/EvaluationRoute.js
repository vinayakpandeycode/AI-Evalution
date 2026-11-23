const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");
const {
  extractDocumentText,
  DocumentExtractionError,
  classifyOcrError,
} = require("../utils/geminiExtractor");
const {
  extractQuestionPaper,
  extractStudentAnswers,
  matchAnswers,
  matchAnswersWithAI,
  suggestReferenceAnswers,
  evaluateQuestions,
  EvaluationInputError,
  isReliableForAutomaticEvaluation,
} = require("../utils/evaluationEngine");
const {
  AnswerKeyValidationError,
  hasCompleteReferenceAnswers,
  normalizeReferenceAnswers,
} = require("../utils/answerKey");
const {
  storeDocument,
  getDocumentStream,
  getDocumentBuffer,
  deleteDocument,
} = require("../utils/documentStore");
const { createEvaluationPdf } = require("../utils/pdfReport");
const { isSupportedDocumentBuffer } = require("../utils/documentValidation");
const { OpenRouterError } = require("../utils/openRouterClient");
const requireAuth = require("../middleware/requireAuth");
const Evaluation = require("../models/Evaluation");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    const supportedTypes = [
      "application/pdf",
      "image/jpeg",
      "image/jpg",
      "image/png",
    ];

    if (!supportedTypes.includes(file.mimetype)) {
      return callback(
        new Error("Unsupported file type. Upload a PDF, JPG, JPEG, or PNG.")
      );
    }

    return callback(null, true);
  },
});

const uploadDocuments = upload.fields([
  { name: "questionPaper", maxCount: 10 },
  { name: "answerCopy", maxCount: 10 },
]);

function handleUpload(req, res, next) {
  uploadDocuments(req, res, (error) => {
    if (!error) {
      const files = Object.values(req.files || {}).flat();
      if (
        files.some(
          (file) =>
            !isSupportedDocumentBuffer(file.buffer, file.mimetype)
        )
      ) {
        return res.status(400).json({
          error: "The uploaded file content does not match its supported file type.",
        });
      }
      return next();
    }

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "Each uploaded file must be 20 MB or smaller." });
    }

    return res.status(400).json({ error: error.message });
  });
}

function isValidId(id) {
  return mongoose.isValidObjectId(id);
}

async function findOwnedEvaluation(id, userId) {
  if (!isValidId(id)) return null;
  return Evaluation.findOne({ _id: id, owner: userId });
}

function getSafeErrorDetails(error) {
  if (error instanceof mongoose.Error.ValidationError) {
    return {
      name: error.name,
      fields: Object.entries(error.errors || {}).map(([path, validation]) => ({
        path,
        kind: validation.kind,
      })),
    };
  }

  return {
    name: error.name || "Error",
    message: error.message || "Unknown error",
  };
}

async function extractForManualReview(extractor) {
  try {
    return await extractor();
  } catch (error) {
    if (error instanceof OpenRouterError) {
      console.warn("AI structuring unavailable; saving extracted text for manual review:", {
        code: error.code,
        status: error.status,
      });
      return [];
    }
    const invalidModelStructure =
      error instanceof OpenRouterError && error.code === "invalid_json";
    const invalidExtractedSchema =
        /structured questions could not be extracted|returned invalid question data|invalid exam details|invalid format|invalid page number|invalid confidence/i.test(
        error.message
      );
    if (invalidModelStructure || invalidExtractedSchema) return [];
    throw error;
  }
}

function applyEvaluationResult(evaluation, result) {
  if (
    !result ||
    !Array.isArray(result.evaluations) ||
    result.evaluations.length !== evaluation.questions.length
  ) {
    evaluation.status = "needs_review";
    evaluation.answerKeyStatus = "pending";
    return;
  }

  const evaluations = result.evaluations.map((item, index) => {
    const question = evaluation.questions[index];
    const marksAwarded = Number(item.marksAwarded);
    return {
      questionNumber: question.questionNumber,
      marksAwarded: Number.isFinite(marksAwarded)
        ? Math.min(Math.max(marksAwarded, 0), question.maxMarks)
        : 0,
      correctness: item.correctness,
      rubricBreakdown: Array.isArray(item.rubricBreakdown) ? item.rubricBreakdown : [],
      correctConcepts: Array.isArray(item.correctConcepts) ? item.correctConcepts : [],
      missingConcepts: Array.isArray(item.missingConcepts) ? item.missingConcepts : [],
      mistakes: Array.isArray(item.mistakes) ? item.mistakes : [],
      idealAnswer: String(item.idealAnswer || ""),
      explanation: String(item.explanation || ""),
      improvementSuggestions: Array.isArray(item.improvementSuggestions)
        ? item.improvementSuggestions
        : [],
      confidence: Number.isFinite(item.confidence) ? item.confidence : 0,
      annotations: Array.isArray(item.annotations) ? item.annotations : [],
    };
  });

  const totalAwarded = evaluations.reduce(
    (sum, item) => sum + item.marksAwarded,
    0
  );
  const totalMaximum = evaluation.questions.reduce(
    (sum, question) => sum + (Number.isFinite(question.maxMarks) ? question.maxMarks : 0),
    0
  );
  const percentage = totalMaximum ? (totalAwarded / totalMaximum) * 100 : 0;

  evaluation.evaluationDetails = evaluations;
  evaluation.totalAwarded = totalAwarded;
  evaluation.totalMaximum = totalMaximum;
  evaluation.percentage = percentage;
  evaluation.grade = "";
  evaluation.attemptedQuestions = evaluation.questions.filter(
    (question) =>
      Number.isInteger(question.answerIndex) &&
      Boolean(evaluation.answers[question.answerIndex]?.answer?.trim())
  ).length;
  evaluation.unattemptedQuestions =
    evaluation.questions.length - evaluation.attemptedQuestions;
  evaluation.correctQuestions = evaluations.filter(
    (item) => item.correctness === "correct"
  ).length;
  evaluation.partiallyCorrectQuestions = evaluations.filter(
    (item) => item.correctness === "partially_correct"
  ).length;
  evaluation.incorrectQuestions = evaluations.filter(
    (item) => item.correctness === "incorrect"
  ).length;
  evaluation.marks = evaluations.map((item) => item.marksAwarded);
  evaluation.commentsArray = evaluations.map((item) => item.explanation);
  evaluation.insights = {
    positives: evaluations.flatMap((item) => item.correctConcepts),
    negatives: evaluations.flatMap((item) => item.missingConcepts),
  };
  evaluation.extractedAnswers = evaluation.questions.map((question) =>
    Number.isInteger(question.answerIndex)
      ? evaluation.answers[question.answerIndex]?.answer || ""
      : ""
  );
  evaluation.status = "evaluated";
  evaluation.teacherReviewStatus = "pending";
}

router.post(
  "/",
  requireAuth,
  handleUpload,
  async (req, res) => {
    const storedFileIds = [];

    try {
      const questionPaperFiles = req.files?.questionPaper || [];
      const answerCopyFiles = req.files?.answerCopy || [];
      const { difficulty } = req.body;

      if (!questionPaperFiles.length || !answerCopyFiles.length) {
        return res.status(400).json({
          error: "Both the question paper and student answer sheet are required.",
        });
      }

      if (!["Easy", "Medium", "Tough"].includes(difficulty)) {
        return res.status(400).json({ error: "Choose a valid difficulty level." });
      }

      const totalUploadBytes = [...questionPaperFiles, ...answerCopyFiles].reduce(
        (total, file) => total + file.size,
        0
      );

      if (totalUploadBytes > 20 * 1024 * 1024) {
        return res.status(413).json({
          error: "The combined upload size cannot exceed 20 MB.",
        });
      }

      const reviewReasons = [];
      const extractFiles = async (files, documentType, startPage = 1) => {
        const pageTexts = [];
        let nextPage = startPage;

        for (const file of files) {
          let text;
          try {
            text = await extractDocumentText(file.buffer, file.mimetype);
          } catch (error) {
            const extractionError = classifyOcrError(error, documentType);
            console.info("Evaluation document extraction:", {
              documentType,
              pageCount:
                extractionError.pageCount ||
                error.documentPageCount ||
                (file.mimetype.startsWith("image/") ? 1 : null),
              extractedCharacters:
                extractionError.extractedCharacterCount ??
                error.extractedCharacterCount ??
                0,
              status:
                extractionError instanceof DocumentExtractionError
                  ? "empty_or_unreadable"
                  : "failed",
            });
            if (
              extractionError instanceof DocumentExtractionError ||
              extractionError instanceof OpenRouterError
            ) {
              reviewReasons.push(
                `Could not read the ${documentType} automatically. Check the original upload and enter or correct its text manually.`
              );
              continue;
            }
            throw extractionError;
          }
          const localPageNumbers = Array.from(
            text.matchAll(/\[Page (\d+)\]/g),
            (match) => Number(match[1])
          );
          const extractedCharacters = text
            .replace(/\[Page \d+\]/g, "")
            .trim().length;
          const pageCount = localPageNumbers.length
            ? Math.max(...localPageNumbers)
            : 1;

          console.info("Evaluation document extraction:", {
            documentType,
            pageCount,
            extractedCharacters,
            status: extractedCharacters ? "success" : "empty",
          });

          if (localPageNumbers.length) {
            pageTexts.push(
              text.replace(/\[Page (\d+)\]/g, (_, pageNumber) =>
                `[Page ${nextPage + Number(pageNumber) - 1}]`
              )
            );
            nextPage += Math.max(...localPageNumbers);
          } else {
            pageTexts.push(`[Page ${nextPage}]\n${text}`);
            nextPage += 1;
          }
        }

        return pageTexts.join("\n\n");
      };

      const [questionPaperText, answerCopyText] = await Promise.all([
        extractFiles(questionPaperFiles, "question paper"),
        extractFiles(answerCopyFiles, "student answer sheet"),
      ]);

      const questionPaperHasText = questionPaperText
        .replace(/\[Page \d+\]/g, "")
        .trim().length > 0;
      const answerCopyHasText = answerCopyText
        .replace(/\[Page \d+\]/g, "")
        .trim().length > 0;
      const [questionExtraction, answers] = await Promise.all([
        questionPaperHasText
          ? extractForManualReview(() => extractQuestionPaper(questionPaperText))
          : Promise.resolve([]),
        answerCopyHasText
          ? extractForManualReview(() => extractStudentAnswers(answerCopyText))
          : Promise.resolve([]),
      ]);
      const questions = Array.isArray(questionExtraction)
        ? []
        : questionExtraction.questions;

      let matches;
      try {
        matches = await matchAnswersWithAI(questions, answers);
      } catch (error) {
        if (!(error instanceof OpenRouterError)) throw error;
        reviewReasons.push(
          "Some answer matches could not be checked semantically. Verify question-to-answer matching manually."
        );
        console.warn("Semantic answer matching unavailable:", {
          code: error.code,
          status: error.status,
        });
        matches = matchAnswers(questions, answers);
      }
      questions.forEach((question, index) => {
        question.answerIndex = matches[index].answerIndex;
        question.matchConfidence = matches[index].matchConfidence;
        question.matchStatus = matches[index].status;
        question.requiresMatchReview = matches[index].requiresReview;
      });

      let generatedReferenceAnswers = [];
      let automaticResult = null;
      if (!questionPaperHasText) {
        reviewReasons.push("Question paper text could not be extracted.");
      }
      if (!answerCopyHasText) {
        reviewReasons.push("Student answer text could not be extracted.");
      }
      if (questions.length) {
        try {
          generatedReferenceAnswers = await suggestReferenceAnswers(questions);
        } catch (error) {
          if (!(error instanceof OpenRouterError)) throw error;
          reviewReasons.push(
            "AI model answers could not be generated. Retry after checking AI provider availability."
          );
          console.warn("Could not generate question model answers:", {
            code: error.code,
            status: error.status,
          });
        }
      } else {
        reviewReasons.push("Questions need to be extracted or entered before grading.");
      }

      const autoReady = isReliableForAutomaticEvaluation(
        questions,
        answers,
        generatedReferenceAnswers
      );
      if (questions.length && generatedReferenceAnswers.length !== questions.length) {
        reviewReasons.push(
          "A complete AI model answer and marking rubric are required for every question."
        );
      } else if (!autoReady) {
        reviewReasons.push(
          "Verify question extraction, printed marks, student transcription, and answer matching before grading."
        );
      }

      if (autoReady) {
        try {
          automaticResult = await evaluateQuestions(
            questions,
            answers,
            generatedReferenceAnswers,
            difficulty
          );
          if (automaticResult.evaluations.some((item) => item.confidence < 0.7)) {
            reviewReasons.push(
              "One or more AI grading results have low confidence and need teacher verification."
            );
          }
        } catch (error) {
          if (!(error instanceof OpenRouterError)) throw error;
          reviewReasons.push(
            "AI grading is temporarily unavailable. The extracted documents and model answers were saved for review."
          );
          console.warn("Automatic grading unavailable:", {
            code: error.code,
            status: error.status,
          });
        }
      }

      const storedQuestionPaperFiles = [];
      for (const file of questionPaperFiles) {
        const fileId = await storeDocument(
          file.buffer,
          file.originalname,
          file.mimetype
        );
        storedFileIds.push(fileId);
        storedQuestionPaperFiles.push({
          fileId,
          filename: file.originalname,
          mimeType: file.mimetype,
        });
      }

      const answerSheetFiles = [];
      for (const file of answerCopyFiles) {
        const fileId = await storeDocument(
          file.buffer,
          file.originalname,
          file.mimetype
        );
        storedFileIds.push(fileId);
        answerSheetFiles.push({
          fileId,
          filename: file.originalname,
          mimeType: file.mimetype,
        });
      }

      const evaluation = new Evaluation({
        owner: req.userId,
        status: automaticResult ? "evaluated" : "needs_review",
        answerKeyStatus: automaticResult
          ? "ai_generated"
          : generatedReferenceAnswers.length
            ? "suggested"
            : "pending",
        answerKeySource: generatedReferenceAnswers.length ? "ai" : null,
        reviewReasons,
        difficulty,
        questionPaperText,
        answerCopyText,
        examDetails: Array.isArray(questionExtraction)
          ? undefined
          : questionExtraction.examDetails,
        referenceAnswers: generatedReferenceAnswers,
        questions,
        answers,
        questionPaperFiles: storedQuestionPaperFiles,
        answerSheetFile: answerSheetFiles[0],
        answerSheetFiles,
        extractedAnswers: answers.map((answer) => answer.answer),
      });
      if (automaticResult) {
        applyEvaluationResult(evaluation, automaticResult);
        if (reviewReasons.some((reason) => reason.includes("low confidence"))) {
          evaluation.status = "needs_review";
        }
      }

      await evaluation.save();

      return res.status(201).json({
        message:
          automaticResult && evaluation.status === "evaluated"
            ? "Reliable extractions were automatically graded using an AI-generated answer key. A teacher should verify the provisional result."
            : automaticResult
            ? "Provisional marks were generated, but low confidence requires teacher verification."
            : questions.length && answers.length
            ? "Documents extracted. Review the questions, marks, and answer matches before evaluation."
            : "Documents stored for manual review. Add any questions or answers that could not be structured automatically.",
        id: evaluation._id,
        status: evaluation.status,
        answerKeyStatus: evaluation.answerKeyStatus,
        autoEvaluated: evaluation.status === "evaluated",
        totalAwarded: evaluation.totalAwarded,
        totalMaximum: evaluation.totalMaximum,
        needsMarks: questions.some((question) => question.maxMarks === null),
        needsMatchingReview: questions.some(
          (question) =>
            question.requiresMatchReview ||
            question.answerIndex === null ||
            answers[question.answerIndex]?.confidence < 0.75
        ),
        manualEntryRequired: !questions.length || !answers.length,
        reviewReasons: evaluation.reviewReasons,
        questions: evaluation.questions,
        answers: evaluation.answers,
        answerSheet: {
          url: `/api/evaluations/${evaluation._id}/original`,
          files: answerSheetFiles.map((file, index) => ({
            url: `/api/evaluations/${evaluation._id}/original?file=${index}`,
            filename: file.filename,
            mimeType: file.mimeType,
          })),
        },
      });
    } catch (error) {
      for (const fileId of storedFileIds) {
        try {
          await deleteDocument(fileId);
        } catch (cleanupError) {
          console.error("Could not remove an orphaned uploaded document:", cleanupError);
        }
      }

      console.error("Evaluation upload failed:", getSafeErrorDetails(error));
      if (error.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ error: "Each file must be 20 MB or smaller." });
      }
      if (error.message?.startsWith("Unsupported file type")) {
        return res.status(400).json({ error: error.message });
      }
      if (error instanceof DocumentExtractionError) {
        return res.status(422).json({
          error:
            "Could not extract readable text from the question paper or student answer sheet. Upload a clearer document or correct its text manually.",
        });
      }
      if (error instanceof OpenRouterError) {
        return res.status(error.status).json({ error: error.message });
      }
      if (error instanceof mongoose.Error.ValidationError) {
        return res.status(422).json({
          error: "Extracted evaluation data is incomplete or invalid.",
          fields: Object.keys(error.errors),
        });
      }

      return res.status(500).json({
        error: "An unexpected error occurred while processing the uploaded documents.",
      });
    }
  }
);

router.get("/", requireAuth, async (req, res) => {
  try {
    const evaluations = await Evaluation.find({ owner: req.userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .select(
        "_id status difficulty totalAwarded totalMaximum percentage createdAt updatedAt questions"
      );
    const completed = evaluations.filter(
      (evaluation) =>
        evaluation.status === "evaluated" &&
        Number.isFinite(evaluation.percentage)
    );

    return res.json({
      evaluations,
      summary: {
        total: evaluations.length,
        completed: completed.length,
        needsReview: evaluations.filter(
          (evaluation) => evaluation.status === "needs_review"
        ).length,
        averagePercentage: completed.length
          ? completed.reduce(
              (sum, evaluation) => sum + evaluation.percentage,
              0
            ) / completed.length
          : 0,
      },
    });
  } catch (error) {
    console.error("Could not list evaluations:", error);
    return res.status(500).json({
      message: "Could not retrieve evaluation history.",
    });
  }
});

router.get("/:id", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found" });
    }

    return res.json({
      evaluation,
      questionPaper: evaluation.questionPaperFiles?.length
        ? {
            files: evaluation.questionPaperFiles.map((file, index) => ({
              url: `/api/evaluations/${evaluation._id}/original?kind=questionPaper&file=${index}`,
              filename: file.filename,
              mimeType: file.mimeType,
            })),
          }
        : null,
      answerSheet: evaluation.answerSheetFile?.fileId
        ? {
            files: (evaluation.answerSheetFiles?.length
              ? evaluation.answerSheetFiles
              : [evaluation.answerSheetFile]
            ).map((file, index) => ({
              url: `/api/evaluations/${evaluation._id}/original?file=${index}`,
              filename: file.filename,
              mimeType: file.mimeType,
            })),
          }
        : null,
    });
  } catch (error) {
    console.error("Could not retrieve evaluation:", error);
    return res.status(500).json({ message: "Could not retrieve evaluation." });
  }
});

router.patch("/:id/review", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found" });
    }
    if (evaluation.status === "evaluated") {
      return res.status(409).json({ message: "An evaluated submission cannot be edited." });
    }

    const { questions, answers } = req.body;
    if (!Array.isArray(questions) || !Array.isArray(answers)) {
      return res.status(400).json({ message: "Questions and answers are required." });
    }

    const normalizedAnswers = answers.map((answer) => {
      const pageNumber = Number(answer.pageNumber);
      const confidence = Number(answer.confidence);
      if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        throw new Error("Student answer page numbers must be positive integers.");
      }
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        throw new Error("Student answer confidence must be between 0 and 1.");
      }

      const pageNumbers = Array.isArray(answer.pageNumbers)
        ? [...new Set(
            answer.pageNumbers
              .map(Number)
              .filter((page) => Number.isInteger(page) && page > 0)
          )]
        : [];
      return {
        questionNumber: String(answer.questionNumber || "").trim(),
        answer: String(answer.answer || "").trim(),
        pageNumber,
        pageNumbers: pageNumbers.length ? pageNumbers : [pageNumber],
        confidence,
      };
    });

    const normalizedQuestions = questions.map((question) => {
      const answerIndex =
        question.answerIndex === null || question.answerIndex === ""
          ? null
          : Number(question.answerIndex);

      if (
        answerIndex !== null &&
        (!Number.isInteger(answerIndex) ||
          answerIndex < 0 ||
          answerIndex >= normalizedAnswers.length)
      ) {
        throw new Error(`Invalid answer match for question ${question.questionNumber}`);
      }

      const maxMarks =
        question.maxMarks === null || question.maxMarks === ""
          ? null
          : Number(question.maxMarks);
      const extractionConfidence =
        question.extractionConfidence === undefined
          ? 0
          : Number(question.extractionConfidence);
      const questionType = question.questionType || null;
      const mcqMode = question.mcqMode || null;

      if (maxMarks !== null && (!Number.isFinite(maxMarks) || maxMarks <= 0)) {
        throw new Error(`Maximum marks must be positive for question ${question.questionNumber}`);
      }
      if (
        !Number.isFinite(extractionConfidence) ||
        extractionConfidence < 0 ||
        extractionConfidence > 1
      ) {
        throw new Error(`Question extraction confidence must be between 0 and 1 for question ${question.questionNumber}.`);
      }
      if (
        questionType !== null &&
        ![
          "mcq",
          "very_short_answer",
          "short_answer",
          "long_answer",
          "numerical",
          "programming",
          "descriptive",
          "diagram_based",
        ].includes(questionType)
      ) {
        throw new Error(`Choose a valid type for question ${question.questionNumber}.`);
      }
      if (
        mcqMode !== null &&
        !["single", "multiple"].includes(mcqMode)
      ) {
        throw new Error(`Choose a valid MCQ scoring mode for question ${question.questionNumber}.`);
      }

      const options = Array.isArray(question.options)
        ? question.options.map((option) => ({
            label: String(option.label || "").trim().toUpperCase(),
            text: String(option.text || "").trim(),
          }))
        : [];
      if (
        options.some(
          (option) =>
            !/^[A-H]$/.test(option.label) || !option.text
        ) ||
        new Set(options.map((option) => option.label)).size !== options.length
      ) {
        throw new Error(`MCQ options are invalid for question ${question.questionNumber}.`);
      }
      if (questionType === "mcq" && options.length < 2) {
        throw new Error(`Add at least two answer options for MCQ ${question.questionNumber}.`);
      }

      return {
        questionNumber: String(question.questionNumber || "").trim(),
        question: String(question.question || "").trim(),
        questionType,
        mcqMode: questionType === "mcq" ? mcqMode : null,
        options,
        maxMarks,
        extractionConfidence,
        section: String(question.section || "").trim(),
        markingNotes: Array.isArray(question.markingNotes)
          ? question.markingNotes.map(String)
          : [],
        answerIndex,
        matchConfidence:
          answerIndex === null
            ? 0
            : Math.min(
                1,
                Math.max(
                  0,
                  Number.isFinite(Number(question.matchConfidence))
                    ? Number(question.matchConfidence)
                    : 0.98
                )
              ),
        matchStatus:
          answerIndex === null
            ? "unmatched"
            : question.matchStatus === "low_confidence"
              ? "low_confidence"
              : "matched",
        requiresMatchReview:
          answerIndex === null ||
          question.matchStatus === "low_confidence" ||
          req.body.reviewConfirmed === true
            ? true
            : false,
      };
    });

    if (
      !normalizedQuestions.length ||
      normalizedQuestions.some(
        (question) => !question.questionNumber || !question.question
      )
    ) {
      return res.status(400).json({ message: "Every question needs a number and question text." });
    }
    if (
      req.body.examDetails !== undefined &&
      (!req.body.examDetails ||
        typeof req.body.examDetails !== "object" ||
        Array.isArray(req.body.examDetails))
    ) {
      return res.status(400).json({ message: "Exam details must be an object." });
    }
    const assignedAnswers = normalizedQuestions
      .map((question) => question.answerIndex)
      .filter((answerIndex) => answerIndex !== null);
    if (new Set(assignedAnswers).size !== assignedAnswers.length) {
      return res.status(400).json({
        message: "An extracted answer can only be matched to one question.",
      });
    }

    const answerKeySource = req.body.answerKeySource;
    if (
      answerKeySource !== undefined &&
      !["teacher", "ai"].includes(answerKeySource)
    ) {
      return res.status(400).json({ message: "Invalid answer-key source." });
    }

    let normalizedReferenceAnswers = [];
    if (req.body.referenceAnswers !== undefined) {
      if (!Array.isArray(req.body.referenceAnswers)) {
        return res.status(400).json({ message: "Reference answers must be an array." });
      }
      if (req.body.referenceAnswers.length) {
        normalizedReferenceAnswers = normalizeReferenceAnswers(
          normalizedQuestions,
          req.body.referenceAnswers
        );
      }
    }

    if (
      req.body.answerKeyApproved === true &&
      !hasCompleteReferenceAnswers(
        normalizedQuestions,
        normalizedReferenceAnswers
      )
    ) {
      throw new AnswerKeyValidationError(
        "Provide a non-empty reference answer for every question before approving the answer key."
      );
    }

    const resolvedAnswerKeySource = normalizedReferenceAnswers.length
      ? answerKeySource || "teacher"
      : null;
    if (
      resolvedAnswerKeySource === "ai" &&
      (evaluation.answerKeySource !== "ai" ||
        evaluation.referenceAnswers.length !== normalizedReferenceAnswers.length ||
        evaluation.referenceAnswers.some(
          (reference, index) =>
            reference.question !== normalizedReferenceAnswers[index]?.question ||
              reference.answer !== normalizedReferenceAnswers[index]?.answer ||
              reference.rationale !== normalizedReferenceAnswers[index]?.rationale ||
              reference.confidence !== normalizedReferenceAnswers[index]?.confidence ||
              JSON.stringify(reference.rubric || []) !==
                JSON.stringify(normalizedReferenceAnswers[index]?.rubric || [])
        ))
    ) {
      return res.status(400).json({
        message: "AI-suggested answers cannot be changed while retaining AI attribution.",
      });
    }

    evaluation.questions = normalizedQuestions;
    if (req.body.examDetails) {
      const { examName, subject, durationMinutes, totalMarks, instructions } =
        req.body.examDetails;
      if (
        (examName !== undefined && typeof examName !== "string") ||
        (subject !== undefined && typeof subject !== "string") ||
        (req.body.examDetails.classLevel !== undefined &&
          typeof req.body.examDetails.classLevel !== "string") ||
        (req.body.examDetails.semester !== undefined &&
          typeof req.body.examDetails.semester !== "string") ||
        (req.body.examDetails.examType !== undefined &&
          typeof req.body.examDetails.examType !== "string") ||
        (durationMinutes !== undefined &&
          durationMinutes !== null &&
          (!Number.isFinite(Number(durationMinutes)) ||
            Number(durationMinutes) <= 0)) ||
        (totalMarks !== undefined &&
          totalMarks !== null &&
          (!Number.isFinite(Number(totalMarks)) || Number(totalMarks) <= 0)) ||
        (instructions !== undefined &&
          (!Array.isArray(instructions) ||
            !instructions.every((item) => typeof item === "string")))
      ) {
        return res.status(400).json({ message: "Exam details contain invalid values." });
      }
      evaluation.examDetails = {
        examName: String(examName || "").trim(),
        subject: String(subject || "").trim(),
        classLevel: String(req.body.examDetails.classLevel || "").trim(),
        semester: String(req.body.examDetails.semester || "").trim(),
        examType: String(req.body.examDetails.examType || "").trim(),
        durationMinutes:
          durationMinutes === undefined || durationMinutes === null
            ? null
            : Number(durationMinutes),
        totalMarks:
          totalMarks === undefined || totalMarks === null
            ? null
            : Number(totalMarks),
        instructions: instructions || [],
      };
    }
    evaluation.answers = normalizedAnswers;
    evaluation.extractedAnswers = normalizedAnswers.map((answer) => answer.answer);
    evaluation.referenceAnswers = normalizedReferenceAnswers;
    evaluation.answerKeySource = resolvedAnswerKeySource;
    evaluation.answerKeyStatus = normalizedReferenceAnswers.length
      ? req.body.answerKeyApproved === true
        ? "approved"
        : resolvedAnswerKeySource === "ai"
          ? "suggested"
          : "pending"
      : "pending";
    evaluation.answerKeyApprovedAt =
      evaluation.answerKeyStatus === "approved" ? new Date() : null;
    await evaluation.save();

    return res.json({
      message: "Review changes saved.",
      questions: evaluation.questions,
      answers: evaluation.answers,
      referenceAnswers: evaluation.referenceAnswers,
      answerKeyStatus: evaluation.answerKeyStatus,
      answerKeySource: evaluation.answerKeySource,
    });
  } catch (error) {
    if (error instanceof AnswerKeyValidationError) {
      return res.status(422).json({ message: error.message });
    }
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(422).json({
        message: "Review data is incomplete or invalid.",
        fields: Object.keys(error.errors),
      });
    }
    return res.status(400).json({ message: error.message });
  }
});

router.post("/:id/answer-key/suggest", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found" });
    }
    if (evaluation.status === "evaluated") {
      return res.status(409).json({ message: "An evaluated submission cannot be changed." });
    }
    if (!evaluation.questions.length) {
      return res.status(422).json({
        message: "Extract or enter the questions before requesting an answer-key suggestion.",
      });
    }

    const referenceAnswers = await suggestReferenceAnswers(evaluation.questions);
    evaluation.referenceAnswers = referenceAnswers;
    evaluation.answerKeySource = "ai";
    evaluation.answerKeyStatus = "suggested";
    evaluation.answerKeyApprovedAt = null;
    evaluation.reviewReasons = (evaluation.reviewReasons || []).filter(
      (reason) =>
        !reason.includes("AI model answers could not be generated") &&
        !reason.includes("complete AI model answer and marking rubric")
    );
    await evaluation.save();

    return res.json({
      message: "AI model answers and marking rubrics created. Review the extracted question paper and student answers before evaluation.",
      referenceAnswers: evaluation.referenceAnswers,
      answerKeySource: evaluation.answerKeySource,
      answerKeyStatus: evaluation.answerKeyStatus,
    });
  } catch (error) {
    console.error("Could not suggest an answer key:", getSafeErrorDetails(error));
    if (error instanceof OpenRouterError) {
      return res.status(error.status).json({ message: error.message });
    }
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(422).json({
        message: "The suggested answer key is incomplete or invalid.",
        fields: Object.keys(error.errors),
      });
    }
    return res.status(500).json({
      message: "An unexpected error occurred while creating the answer-key suggestion.",
    });
  }
});

router.post("/:id/evaluate", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found" });
    }
    if (evaluation.status === "evaluated") {
      return res.json({ message: "Evaluation already completed.", evaluation });
    }
    if (req.body.reviewConfirmed !== true) {
      return res.status(400).json({
        message: "Confirm the extracted questions, marks, and answer matches before evaluation.",
      });
    }
    if (
      evaluation.questions.some(
        (question) =>
          ![
            "mcq",
            "very_short_answer",
            "short_answer",
            "long_answer",
            "numerical",
            "programming",
            "descriptive",
            "diagram_based",
          ].includes(question.questionType)
      )
    ) {
      return res.status(422).json({
        message: "Choose a question type for every question before evaluation.",
      });
    }
    if (
      evaluation.questions.some(
        (question) =>
          question.questionType === "mcq" &&
          (!["single", "multiple"].includes(question.mcqMode) ||
            !Array.isArray(question.options) ||
            question.options.length < 2)
      )
    ) {
      return res.status(422).json({
        message: "Every MCQ needs at least two options and a single- or multiple-correct scoring mode.",
      });
    }
    const hasCompleteModelAnswers = hasCompleteReferenceAnswers(
      evaluation.questions,
      evaluation.referenceAnswers
    );
    const teacherKeyNeedsApproval =
      evaluation.answerKeySource !== "ai" &&
      evaluation.answerKeyStatus !== "approved";
    if (!hasCompleteModelAnswers || teacherKeyNeedsApproval) {
      return res.status(422).json({
        message: "Generate AI model answers or provide and approve a teacher answer key before evaluation.",
      });
    }
    if (evaluation.questions.some((question) => !Number.isFinite(question.maxMarks) || question.maxMarks <= 0)) {
      return res.status(422).json({
        message: "Provide a maximum mark for every question. Marks are never inferred when absent.",
      });
    }
    if (
      evaluation.questions.some(
        (question) =>
          question.answerIndex !== null &&
          question.answerIndex >= evaluation.answers.length
      )
    ) {
      return res.status(422).json({ message: "A question has an invalid answer match." });
    }

    const result = await evaluateQuestions(
      evaluation.questions,
      evaluation.answers,
      evaluation.referenceAnswers,
      evaluation.difficulty
    );

    evaluation.evaluationDetails = result.evaluations;
    evaluation.totalAwarded = result.totalAwarded;
    evaluation.totalMaximum = result.totalMaximum;
    evaluation.percentage = result.percentage;
    evaluation.grade = "";
    if (evaluation.answerKeySource === "ai") {
      evaluation.answerKeyStatus = "ai_generated";
      evaluation.answerKeyApprovedAt = null;
    }
    evaluation.attemptedQuestions = evaluation.questions.filter(
      (question) =>
        Number.isInteger(question.answerIndex) &&
        Boolean(evaluation.answers[question.answerIndex]?.answer?.trim())
    ).length;
    evaluation.unattemptedQuestions =
      evaluation.questions.length - evaluation.attemptedQuestions;
    evaluation.correctQuestions = result.evaluations.filter(
      (item) => item.correctness === "correct"
    ).length;
    evaluation.partiallyCorrectQuestions = result.evaluations.filter(
      (item) => item.correctness === "partially_correct"
    ).length;
    evaluation.incorrectQuestions = result.evaluations.filter(
      (item) => item.correctness === "incorrect"
    ).length;
    evaluation.marks = result.evaluations.map((item) => item.marksAwarded);
    evaluation.commentsArray = result.evaluations.map((item) => item.explanation);
    evaluation.insights = {
      positives: result.evaluations.flatMap((item) => item.correctConcepts),
      negatives: result.evaluations.flatMap((item) => item.missingConcepts),
    };
    evaluation.extractedAnswers = evaluation.questions.map((question) =>
      question.answerIndex === null
        ? ""
        : evaluation.answers[question.answerIndex].answer
    );
    evaluation.status = "evaluated";
    const gradingNeedsReview =
      result.evaluations.some((item) => item.confidence < 0.7) ||
      (evaluation.answerKeySource === "ai" &&
        evaluation.referenceAnswers.some(
          (answer) => Number.isFinite(answer.confidence) && answer.confidence < 0.8
        ));
    if (gradingNeedsReview) {
      evaluation.status = "needs_review";
      evaluation.reviewReasons = [
        ...new Set([
          ...(evaluation.reviewReasons || []),
          "One or more AI grading results have low confidence and need teacher verification.",
        ]),
      ];
    } else {
      evaluation.reviewReasons = (evaluation.reviewReasons || []).filter(
        (reason) => !reason.includes("low confidence")
      );
    }
    await evaluation.save();

    return res.json({ message: "Evaluation completed.", evaluation });
  } catch (error) {
    console.error("Question evaluation failed:", getSafeErrorDetails(error));
    if (error instanceof AnswerKeyValidationError) {
      return res.status(422).json({ message: error.message });
    }
    if (error instanceof EvaluationInputError) {
      return res.status(422).json({ message: error.message });
    }
    if (error instanceof OpenRouterError) {
      return res.status(error.status).json({ message: error.message });
    }
    return res.status(500).json({
      message: "An unexpected error occurred while evaluating the answers.",
    });
  }
});

router.patch("/:id/teacher-review", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (!evaluation) {
      return res.status(404).json({ message: "Evaluation not found." });
    }
    if (
      evaluation.status !== "evaluated" &&
      (!evaluation.questions.length ||
        evaluation.evaluationDetails?.length !== evaluation.questions.length)
    ) {
      return res.status(409).json({
        message: "Complete an AI evaluation before adjusting teacher marks.",
      });
    }

    const { marks, approve } = req.body;
    if (
      !Array.isArray(marks) ||
      (approve !== undefined && typeof approve !== "boolean")
    ) {
      return res.status(400).json({ message: "Teacher marks and approval status are invalid." });
    }
    const normalizedMarks = [];
    for (const mark of marks) {
      if (!mark || typeof mark !== "object" || Array.isArray(mark)) {
        return res.status(400).json({ message: "Each teacher mark must be an object." });
      }
      const question = evaluation.questions.find(
        (item) => item.questionNumber === mark.questionNumber
      );
      const awarded = Number(mark.marksAwarded);
      if (
        !question ||
        mark.marksAwarded === "" ||
        mark.marksAwarded === null ||
        mark.marksAwarded === undefined ||
        !Number.isFinite(awarded) ||
        awarded < 0 ||
        awarded > question.maxMarks
      ) {
        return res.status(400).json({
          message: "Teacher marks must refer to a question and stay between zero and its maximum marks.",
        });
      }
      if (normalizedMarks.some((item) => item.questionNumber === mark.questionNumber)) {
        return res.status(400).json({
          message: "A question can only have one teacher mark adjustment.",
        });
      }
      normalizedMarks.push({
        questionNumber: question.questionNumber,
        marksAwarded: awarded,
        feedback:
          mark.feedback === undefined
            ? ""
            : typeof mark.feedback === "string"
              ? mark.feedback.trim()
              : null,
        updatedAt: new Date(),
      });
      if (normalizedMarks[normalizedMarks.length - 1].feedback === null) {
        return res.status(400).json({ message: "Teacher feedback must be text." });
      }
    }

    if (
      approve === true &&
      normalizedMarks.length !== evaluation.questions.length
    ) {
      return res.status(422).json({
        message: "Enter teacher marks for every question before approving the report.",
      });
    }

    evaluation.teacherEvaluationDetails = normalizedMarks;
    evaluation.teacherTotalAwarded =
      normalizedMarks.length === evaluation.questions.length
      ? normalizedMarks.reduce((sum, item) => sum + item.marksAwarded, 0)
      : null;
    evaluation.teacherPercentage =
      evaluation.teacherTotalAwarded === null
        ? null
        : (evaluation.teacherTotalAwarded / evaluation.totalMaximum) * 100;
    const percentage = evaluation.teacherPercentage;
    evaluation.teacherGrade = "";
    evaluation.teacherReviewStatus =
      approve === true ? "approved" : "in_progress";
    if (approve === true) {
      evaluation.status = "evaluated";
      evaluation.reviewReasons = [];
    }
    evaluation.teacherApprovedAt =
      approve === true ? new Date() : null;
    await evaluation.save();

    return res.json({
      message: "Teacher review saved.",
      teacherEvaluationDetails: evaluation.teacherEvaluationDetails,
      teacherTotalAwarded: evaluation.teacherTotalAwarded,
      teacherPercentage: evaluation.teacherPercentage,
      teacherGrade: evaluation.teacherGrade,
      teacherReviewStatus: evaluation.teacherReviewStatus,
      teacherApprovedAt: evaluation.teacherApprovedAt,
    });
  } catch (error) {
    console.error("Could not save teacher review:", getSafeErrorDetails(error));
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(422).json({
        message: "Teacher review contains invalid marks.",
        fields: Object.keys(error.errors),
      });
    }
    return res.status(500).json({ message: "Could not save teacher review." });
  }
});

router.get("/:id/report.pdf", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    if (
      !evaluation ||
      evaluation.evaluationDetails?.length !== evaluation.questions.length ||
      !evaluation.questions.length
    ) {
      return res.status(404).json({ message: "Evaluation results not found." });
    }

    const sourceFiles = evaluation.answerSheetFiles?.length
      ? evaluation.answerSheetFiles
      : evaluation.answerSheetFile?.fileId
        ? [evaluation.answerSheetFile]
        : [];
    if (!sourceFiles.length) {
      return res.status(404).json({ message: "Original answer sheet not found." });
    }

    const sourceBuffers = [];
    for (const file of sourceFiles) {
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
    console.error("Could not generate evaluation PDF:", error);
    return res.status(500).json({ message: "Could not generate the evaluation PDF." });
  }
});

router.get("/:id/original", requireAuth, async (req, res) => {
  try {
    const evaluation = await findOwnedEvaluation(req.params.id, req.userId);
    const isQuestionPaper = req.query.kind === "questionPaper";
    const files = isQuestionPaper
      ? evaluation?.questionPaperFiles || []
      : evaluation?.answerSheetFiles?.length
        ? evaluation.answerSheetFiles
        : evaluation?.answerSheetFile?.fileId
          ? [evaluation.answerSheetFile]
          : [];
    const fileIndex = Number(req.query.file || 0);
    const answerSheetFile = files[fileIndex];

    if (!Number.isInteger(fileIndex) || fileIndex < 0 || !answerSheetFile?.fileId) {
      return res.status(404).json({
        message: isQuestionPaper
          ? "Original question paper not found."
          : "Original answer sheet not found.",
      });
    }

    res.setHeader("Content-Type", answerSheetFile.mimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${answerSheetFile.filename.replace(/["\\\r\n]/g, "_")}"`
    );

    const stream = getDocumentStream(answerSheetFile.fileId);
    stream.on("error", (error) => {
      console.error("Original answer sheet stream failed:", error);
      if (!res.headersSent) {
        res.status(404).json({ message: "Original answer sheet is unavailable." });
      } else {
        res.destroy(error);
      }
    });
    stream.pipe(res);
  } catch (error) {
    console.error("Original answer sheet retrieval failed:", error);
    return res.status(500).json({ message: "Could not retrieve the original answer sheet." });
  }
});

module.exports = router;
