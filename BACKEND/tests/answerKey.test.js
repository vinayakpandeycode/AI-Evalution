const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hasCompleteReferenceAnswers,
  normalizeReferenceAnswers,
} = require("../utils/answerKey");

const questions = [
  { questionNumber: "1", question: "State the result.", maxMarks: 1 },
];

test("a missing answer key remains pending instead of creating an empty answer", () => {
  assert.equal(hasCompleteReferenceAnswers(questions, []), false);
  assert.throws(
    () => normalizeReferenceAnswers(questions, []),
    /one reference answer for every question/
  );
});

test("teacher answers are normalized to the question and must be non-empty", () => {
  assert.deepEqual(
    normalizeReferenceAnswers(questions, [{ answer: " Four " }]),
    [{ question: "1. State the result.", answer: "Four" }]
  );
  assert.throws(
    () => normalizeReferenceAnswers(questions, [{ answer: "  " }]),
    /non-empty reference answer/
  );
});

test("AI model answers preserve validated confidence and marking rubrics", () => {
  assert.deepEqual(
    normalizeReferenceAnswers(questions, [{
      answer: "Four",
      confidence: 0.94,
      rubric: [
        { criterion: "Correct result", availableMarks: 1 },
      ],
    }]),
    [{
      question: "1. State the result.",
      answer: "Four",
      confidence: 0.94,
      rubric: [{ criterion: "Correct result", availableMarks: 1 }],
    }]
  );
  assert.throws(
    () => normalizeReferenceAnswers(questions, [{
      answer: "Four",
      rubric: [{ criterion: "", availableMarks: 1 }],
    }]),
    /marking rubric/
  );
  assert.throws(
    () => normalizeReferenceAnswers(questions, [{
      answer: "Four",
      confidence: 1.1,
    }]),
    /confidence/
  );
});

test("approved keys must match the current question list exactly", () => {
  assert.equal(
    hasCompleteReferenceAnswers(questions, [
      { question: "1. State the result.", answer: "Four" },
    ]),
    true
  );
  assert.equal(
    hasCompleteReferenceAnswers(questions, [
      { question: "Other question", answer: "Four" },
    ]),
    false
  );
});
