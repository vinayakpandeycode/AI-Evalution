const test = require("node:test");
const assert = require("node:assert/strict");
const {
  scoreAnswers,
  summarizeEvaluationHistory,
  validateMcqSet,
} = require("../utils/studyEngine");
const { isSupportedDocumentBuffer } = require("../utils/documentValidation");

test("validates generated MCQs have four unique options and one indexed answer", () => {
  const questions = validateMcqSet(
    {
      questions: [
        {
          prompt: "What is 2 + 2?",
          options: ["3", "4", "5", "6"],
          correctOption: 1,
          explanation: "Adding two and two gives four.",
          confidence: 0.9,
        },
      ],
    },
    1
  );
  assert.equal(questions[0].correctOption, 1);
  assert.throws(
    () =>
      validateMcqSet(
        {
          questions: [
            {
              prompt: "Choose",
              options: ["A", "A", "C", "D"],
              correctOption: 0,
              explanation: "Duplicate distractor.",
            },
          ],
        },
        1
      ),
    /incomplete or invalid/
  );
});

test("scores a practice test and rejects malformed answer submissions", () => {
  const result = scoreAnswers(
    [
      {
        questionNumber: "1",
        prompt: "First",
        options: ["A", "B", "C", "D"],
        correctOption: 2,
        explanation: "C is correct.",
      },
      {
        questionNumber: "2",
        prompt: "Second",
        options: ["A", "B", "C", "D"],
        correctOption: 0,
        explanation: "A is correct.",
      },
    ],
    [2, -1]
  );
  assert.equal(result.score, 1);
  assert.equal(result.maximum, 2);
  assert.deepEqual(result.correct, [true, false]);
  assert.throws(() => scoreAnswers([{ correctOption: 0 }], [4]), /valid option/);
});

test("learning insights only include concepts present in actual evaluation results", () => {
  const insights = summarizeEvaluationHistory([
    {
      questions: [{ questionNumber: "2" }],
      evaluationDetails: [
        {
          questionNumber: "2",
          missingConcepts: ["Cell division", "Cell division"],
          correctConcepts: ["DNA replication"],
        },
      ],
      totalAwarded: 4,
      totalMaximum: 8,
      percentage: 50,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  ]);
  assert.equal(insights.dataAvailable, true);
  assert.deepEqual(insights.weakAreas[0], {
    topic: "Cell division",
    occurrences: 2,
    associatedQuestions: ["2", "2"],
  });
  assert.equal(insights.strengths[0].topic, "DNA replication");
  assert.equal(summarizeEvaluationHistory([]).dataAvailable, false);
});

test("document validation rejects MIME spoofing and accepts supported signatures", () => {
  assert.equal(
    isSupportedDocumentBuffer(Buffer.from("%PDF-1.7"), "application/pdf"),
    true
  );
  assert.equal(
    isSupportedDocumentBuffer(Buffer.from("not a pdf"), "application/pdf"),
    false
  );
  assert.equal(
    isSupportedDocumentBuffer(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "image/png"
    ),
    true
  );
});
