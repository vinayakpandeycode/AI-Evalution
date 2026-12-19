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

test("exam structure review notes persist for teacher review", () => {
  const note = "Confirm whether question 3 parts are independently attemptable.";
  const evaluation = new Evaluation({
    difficulty: "Medium",
    examDetails: { reviewNotes: [note] },
  });

  assert.equal(evaluation.validateSync(), undefined);
  assert.deepEqual(evaluation.examDetails.reviewNotes, [note]);
});

test("required subpart attempt groups persist on extracted questions", () => {
  const evaluation = new Evaluation({
    difficulty: "Medium",
    questions: [
      {
        questionNumber: "Q2(a)",
        question: "First required part.",
        maxMarks: 3,
        attemptGroupId: "q2",
      },
    ],
  });

  assert.equal(evaluation.validateSync(), undefined);
  assert.equal(evaluation.questions[0].attemptGroupId, "q2");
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

test("legacy evaluations retain a compatible default workflow", () => {
  const evaluation = new Evaluation({ difficulty: "Easy" });
  assert.equal(evaluation.validateSync(), undefined);
  assert.equal(evaluation.workflowStage, "legacy");
  assert.equal(evaluation.maximumMarks, null);
});

test("evaluations can persist an in-progress claim for duplicate-request protection", () => {
  const evaluation = new Evaluation({
    difficulty: "Easy",
    status: "evaluating",
  });

  assert.equal(evaluation.validateSync(), undefined);
  assert.equal(evaluation.status, "evaluating");
});

test("AI results and teacher overrides are stored independently", () => {
  const evaluation = new Evaluation({
    difficulty: "Easy",
    questions: [{ questionNumber: "1", question: "Explain.", maxMarks: 2 }],
    evaluationDetails: [{ questionNumber: "1", marksAwarded: 1 }],
    totalAwarded: 1,
    teacherEvaluationDetails: [{ questionNumber: "1", marksAwarded: 2 }],
    teacherTotalAwarded: 2,
  });
  assert.equal(evaluation.validateSync(), undefined);
  assert.equal(evaluation.evaluationDetails[0].marksAwarded, 1);
  assert.equal(evaluation.teacherEvaluationDetails[0].marksAwarded, 2);
});
