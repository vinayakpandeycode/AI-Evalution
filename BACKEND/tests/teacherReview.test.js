const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeTeacherMarks,
  TeacherReviewValidationError,
} = require("../utils/teacherReview");

const questions = [
  { questionNumber: "1", maxMarks: 2 },
  { questionNumber: "2", maxMarks: 3 },
];

test("teacher mark overrides remain separate and calculate their own total", () => {
  const result = normalizeTeacherMarks(
    questions,
    [
      { questionNumber: "1", marksAwarded: 1, feedback: "partial credit" },
      { questionNumber: "2", marksAwarded: 2 },
    ],
    true
  );
  assert.equal(result.totalAwarded, 3);
  assert.equal(result.percentage, 60);
  assert.equal(result.marks[0].feedback, "partial credit");
});

test("teacher review rejects marks outside question limits and incomplete approvals", () => {
  assert.throws(
    () =>
      normalizeTeacherMarks(
        questions,
        [
          { questionNumber: "1", marksAwarded: 3 },
          { questionNumber: "2", marksAwarded: 2 },
        ],
        true
      ),
    TeacherReviewValidationError
  );
  assert.throws(
    () => normalizeTeacherMarks(questions, [{ questionNumber: "1", marksAwarded: 1 }], true),
    /every question/
  );
});

test("teacher review totals count each OR group once and respect section attempt rules", () => {
  const questions = [
    ...Array.from({ length: 5 }, (_, index) => ({
      questionNumber: `B${index + 1}`,
      section: "B",
      maxMarks: 7,
    })),
    {
      questionNumber: "C3(a)",
      section: "C",
      choiceGroupId: "C3",
      maxMarks: 7,
    },
    {
      questionNumber: "C3(b)",
      section: "C",
      choiceGroupId: "C3",
      maxMarks: 7,
    },
  ];
  const result = normalizeTeacherMarks(
    questions,
    questions.map((question) => ({
      questionNumber: question.questionNumber,
      marksAwarded: question.maxMarks,
    })),
    true,
    [{ section: "B", attemptAny: 3, totalQuestions: 5 }]
  );

  assert.equal(result.totalMaximum, 28);
  assert.equal(result.totalAwarded, 28);
  assert.equal(result.percentage, 100);
});
