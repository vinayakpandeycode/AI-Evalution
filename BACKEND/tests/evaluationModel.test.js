const test = require("node:test");
const assert = require("node:assert/strict");
const Evaluation = require("../models/Evaluation");

test("draft evaluations omit model answers until valid answers are available", () => {
  const evaluation = new Evaluation({
    difficulty: "Medium",
    questions: [
      {
        questionNumber: "1",
        question: "What is 2 + 2?",
      },
    ],
  });

  assert.equal(evaluation.validateSync(), undefined);
  assert.deepEqual(evaluation.referenceAnswers, []);
  assert.equal(evaluation.answerKeyStatus, "pending");

  evaluation.referenceAnswers.push({
    question: "1. What is 2 + 2?",
    answer: "",
  });

  const validationError = evaluation.validateSync();
  assert.equal(
    validationError.errors["referenceAnswers.0.answer"].kind,
    "required"
  );
});

test("teacher-approved answers satisfy the existing required answer schema", () => {
  const evaluation = new Evaluation({
    difficulty: "Medium",
    answerKeyStatus: "approved",
    answerKeySource: "teacher",
    answerKeyApprovedAt: new Date(),
    questions: [
      {
        questionNumber: "1",
        question: "What is 2 + 2?",
      },
    ],
    referenceAnswers: [
      {
        question: "1. What is 2 + 2?",
        answer: "4",
      },
    ],
  });

  assert.equal(evaluation.validateSync(), undefined);
});

test("AI model answers preserve rationale, confidence, and marking rubrics", () => {
  const evaluation = new Evaluation({
    difficulty: "Medium",
    answerKeySource: "ai",
    answerKeyStatus: "suggested",
    questions: [{
      questionNumber: "1",
      question: "What is 2 + 2?",
      maxMarks: 2,
    }],
    referenceAnswers: [{
      question: "1. What is 2 + 2?",
      answer: "4",
      rationale: "Adding two and two gives four.",
      confidence: 0.96,
      rubric: [
        { criterion: "Correct method", availableMarks: 1 },
        { criterion: "Correct result", availableMarks: 1 },
      ],
    }],
  });

  assert.equal(evaluation.validateSync(), undefined);
  assert.equal(evaluation.referenceAnswers[0].rubric.length, 2);
  assert.equal(evaluation.referenceAnswers[0].confidence, 0.96);
});
