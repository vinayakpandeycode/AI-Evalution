const test = require("node:test");
const assert = require("node:assert/strict");
const { PDFDocument } = require("pdf-lib");
const { createEvaluationPdf } = require("../utils/pdfReport");
const { createLearningReportPdf } = require("../utils/learningReport");

test("evaluation PDF preserves the original and appends review notes", async () => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const sourceBuffer = Buffer.from(await source.save());
  const report = await createEvaluationPdf(
    {
      _id: "sample",
      totalAwarded: 1,
      totalMaximum: 2,
      percentage: 50,
      difficulty: "Easy",
      questions: [
        {
          questionNumber: "Q1",
          question: "What is 2 + 2?",
          maxMarks: 2,
          answerIndex: 0,
        },
      ],
      answers: [{ answer: "4" }],
      evaluationDetails: [
        {
          marksAwarded: 1,
          idealAnswer: "2 + 2 = 4.",
          explanation: "Show the calculation.",
          rubricBreakdown: [{ criterion: "Reasoning", awardedMarks: 1, availableMarks: 2 }],
          mistakes: [],
          missingConcepts: [],
          improvementSuggestions: [],
          annotations: [
            {
              type: "comment",
              pageNumber: 1,
              location: "page",
              text: "Question-level comment",
            },
          ],
        },
      ],
    },
    [{ mimeType: "application/pdf", buffer: sourceBuffer }]
  );
  const parsed = await PDFDocument.load(report);
  assert.equal(parsed.getPageCount(), 2);
});

test("learning report creates additional pages instead of overwriting text", async () => {
  const pdf = await createLearningReportPdf({
    title: "Long question paper solution",
    kind: "solver",
    subject: "Mathematics",
    solutions: Array.from({ length: 30 }, (_, index) => ({
      questionNumber: `Q${index + 1}`,
      question: "Explain the operation and its result.",
      answer: "The result follows from applying the stated operation.",
      steps: Array.from(
        { length: 4 },
        (_, step) => `Detailed step ${step + 1} for this question.`
      ),
      confidence: 0.9,
    })),
  });
  const parsed = await PDFDocument.load(pdf);
  assert.ok(parsed.getPageCount() > 1);
});
