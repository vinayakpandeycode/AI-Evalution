
const mongoose = require("mongoose");

const EvaluationSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },

    status: {
      type: String,
      enum: ["needs_review", "evaluating", "evaluated"],
      default: "needs_review",
    },

    workflowStage: {
      type: String,
      enum: [
        "legacy",
        "paper_analysis",
        "marking_scheme_review",
        "marking_scheme_confirmed",
        "answer_sheet_uploaded",
      ],
      default: "legacy",
    },

    maximumMarks: { type: Number, min: 0, default: null },
    markDistributionConfirmedAt: { type: Date, default: null },

    sectionStatistics: [{ type: mongoose.Schema.Types.Mixed }],
    unansweredMarks: { type: Number, min: 0, default: null },
    reviewReasons: [{ type: String }],

    answerKeyStatus: {
      type: String,
      enum: ["pending", "suggested", "ai_generated", "approved"],
      default: "pending",
    },

    answerKeySource: {
      type: String,
      enum: ["teacher", "ai"],
      default: null,
    },

    answerKeyApprovedAt: { type: Date, default: null },

    // Exam information and optional attempt rules.
    examDetails: {
      examName: { type: String, default: "" },
      subject: { type: String, default: "" },
      classLevel: { type: String, default: "" },
      semester: { type: String, default: "" },
      examType: { type: String, default: "" },
      durationMinutes: { type: Number, default: null },
      totalMarks: { type: Number, default: null },
      instructions: [{ type: String }],
      reviewNotes: [{ type: String }],

      // Example: Section B - attempt any 3 out of 5.
      attemptRules: [
        {
          _id: false,
          section: { type: String, required: true },
          attemptAny: { type: Number, required: true, min: 1 },
          totalQuestions: { type: Number, required: true, min: 1 },
        },
      ],
    },

    studentDetails: {
      name: { type: String, default: "" },
      studentId: { type: String, default: "" },
    },

    questionPaperText: { type: String, default: "" },
    answerCopyText: { type: String, default: "" },

    questions: [
      {
        _id: false,

        questionNumber: { type: String, required: true },
        question: { type: String, required: true },

        questionType: {
          type: String,
          enum: [
            "mcq",
            "very_short_answer",
            "short_answer",
            "long_answer",
            "numerical",
            "programming",
            "descriptive",
            "diagram_based",
          ],
          default: null,
        },

        mcqMode: {
          type: String,
          enum: ["single", "multiple"],
          default: null,
        },

        options: [
          {
            _id: false,
            label: { type: String, required: true },
            text: { type: String, required: true },
          },
        ],

        maxMarks: { type: Number, default: null },
        printedMarks: { type: Number, default: null },

        extractionConfidence: {
          type: Number,
          min: 0,
          max: 1,
          default: 0,
        },

        section: { type: String, default: "" },

        // Same ID identifies alternative questions connected by OR.
        // Example: Q3(a) and Q3(b) both use "Q3".
        choiceGroupId: { type: String, default: "" },
        // Same ID links required subparts selected as one attemptable question.
        attemptGroupId: { type: String, default: "" },

        markingNotes: [{ type: String }],

        answerIndex: { type: Number, default: null },

        answerStatus: {
          type: String,
          enum: ["unknown", "answered", "unanswered"],
          default: "unknown",
        },

        matchConfidence: {
          type: Number,
          min: 0,
          max: 1,
          default: 0,
        },

        matchStatus: {
          type: String,
          enum: ["matched", "low_confidence", "unmatched"],
          default: "unmatched",
        },

        requiresMatchReview: {
          type: Boolean,
          default: true,
        },
      },
    ],

    answers: [
      {
        _id: false,
        questionNumber: { type: String, default: "" },
        answer: { type: String, default: "" },
        pageNumber: { type: Number, default: 1 },
        pageNumbers: [{ type: Number }],
        confidence: { type: Number, min: 0, max: 1, default: 0 },
        teacherVerified: { type: Boolean, default: false },
      },
    ],

    answerSheetFile: {
      fileId: { type: mongoose.Schema.Types.ObjectId, default: null },
      filename: { type: String, default: "" },
      mimeType: { type: String, default: "" },
    },

    questionPaperFiles: [
      {
        _id: false,
        fileId: {
          type: mongoose.Schema.Types.ObjectId,
          required: true,
        },
        filename: { type: String, required: true },
        mimeType: { type: String, required: true },
      },
    ],

    answerSheetFiles: [
      {
        _id: false,
        fileId: {
          type: mongoose.Schema.Types.ObjectId,
          required: true,
        },
        filename: { type: String, required: true },
        mimeType: { type: String, required: true },
      },
    ],

    evaluationDetails: [
      {
        _id: false,
        questionNumber: { type: String, required: true },
        marksAwarded: { type: Number, required: true, min: 0 },

        correctness: {
          type: String,
          enum: ["correct", "incorrect", "partially_correct"],
          default: "partially_correct",
        },

        rubricBreakdown: [{ type: mongoose.Schema.Types.Mixed }],
        correctConcepts: [{ type: String }],
        missingConcepts: [{ type: String }],
        mistakes: [{ type: mongoose.Schema.Types.Mixed }],
        idealAnswer: { type: String, default: "" },
        explanation: { type: String, default: "" },
        improvementSuggestions: [{ type: String }],

        confidence: {
          type: Number,
          min: 0,
          max: 1,
          default: 0,
        },

        annotations: [{ type: mongoose.Schema.Types.Mixed }],
      },
    ],

    totalAwarded: { type: Number, default: null },
    totalMaximum: { type: Number, default: null },
    percentage: { type: Number, default: null },
    grade: { type: String, default: "" },

    attemptedQuestions: { type: Number, default: 0 },
    unattemptedQuestions: { type: Number, default: 0 },
    correctQuestions: { type: Number, default: 0 },
    partiallyCorrectQuestions: { type: Number, default: 0 },
    incorrectQuestions: { type: Number, default: 0 },

    teacherReviewStatus: {
      type: String,
      enum: ["pending", "in_progress", "approved"],
      default: "pending",
    },

    teacherEvaluationDetails: [
      {
        _id: false,
        questionNumber: { type: String, required: true },
        marksAwarded: { type: Number, required: true, min: 0 },
        feedback: { type: String, default: "" },
        updatedAt: { type: Date, default: Date.now },
      },
    ],

    teacherTotalAwarded: { type: Number, default: null },
    teacherPercentage: { type: Number, default: null },
    teacherGrade: { type: String, default: "" },
    teacherApprovedAt: { type: Date, default: null },

    referenceAnswers: [
      {
        question: { type: String, required: true },
        answer: { type: String, required: true },
        rationale: { type: String, default: "" },

        confidence: {
          type: Number,
          min: 0,
          max: 1,
          default: 0,
        },

        rubric: [
          {
            _id: false,
            criterion: { type: String, required: true },
            availableMarks: { type: Number, default: null },
          },
        ],
      },
    ],

    extractedAnswers: [{ type: String }],

    difficulty: {
      type: String,
      required: true,
      enum: ["Easy", "Medium", "Tough"],
    },

    marks: [{ type: Number }],
    commentsArray: [{ type: String }],

    insights: {
      positives: [{ type: String }],
      negatives: [{ type: String }],
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Evaluation", EvaluationSchema);
