const test = require("node:test");
const assert = require("node:assert/strict");
const {
  matchAnswers,
  validateSemanticMatchResult,
  mergeContinuedAnswers,
  normalizeQuestionNumber,
  evaluateQuestions,
  validateReferenceAnswerResult,
  gradeMcqQuestion,
  normalizeMcqSelection,
  isReliableForAutomaticEvaluation,
  EvaluationInputError,
  validateEvaluationResult,
} = require("../utils/evaluationEngine");
const { AnswerKeyValidationError } = require("../utils/answerKey");

test("normalizes common question numbering variants", () => {
  assert.equal(normalizeQuestionNumber("Question 1(a)"), "1a");
  assert.equal(normalizeQuestionNumber("Q 2 - b"), "2b");
  assert.equal(normalizeQuestionNumber("3>"), "3");
});

test("merges explicitly numbered continuation segments on adjacent pages", () => {
  assert.deepEqual(
    mergeContinuedAnswers([
      {
        questionNumber: "Q1(b)",
        answer: "First page",
        pageNumber: 2,
        pageNumbers: [2],
        confidence: 0.9,
      },
      {
        questionNumber: "1(b)",
        answer: "Continued",
        pageNumber: 3,
        pageNumbers: [3],
        confidence: 0.7,
      },
    ]),
    [
      {
        questionNumber: "Q1(b)",
        answer: "First page\nContinued",
        pageNumber: 2,
        pageNumbers: [2, 3],
        confidence: 0.7,
      },
    ]
  );
});

test("matches only uniquely numbered answers and leaves missing matches for review", () => {
  const questions = [
    { questionNumber: "Q1(a)" },
    { questionNumber: "Q2" },
    { questionNumber: "Q3" },
  ];
  const answers = [
    { questionNumber: "1(a)", answer: "First answer" },
    { questionNumber: "Q1(a)", answer: "Duplicate" },
    { questionNumber: "Question 2", answer: "Second answer" },
  ];

  assert.deepEqual(matchAnswers(questions, answers), [
    { answerIndex: null, matchConfidence: 0, status: "unmatched", requiresReview: true },
    { answerIndex: 2, matchConfidence: 0.98, status: "matched", requiresReview: false },
    { answerIndex: null, matchConfidence: 0, status: "unmatched", requiresReview: true },
  ]);

  assert.deepEqual(
    matchAnswers(
      [{ questionNumber: "3>" }],
      [{ questionNumber: "3", answer: "Sample answer" }]
    ),
    [{
      answerIndex: 0,
      matchConfidence: 0.98,
      status: "matched",
      requiresReview: false,
    }]
  );
});

test("validates semantic matches and rejects duplicated student answer use", () => {
  const valid = validateSemanticMatchResult(
    {
      matches: [
        { questionIndex: 2, answerIndex: 1, confidence: 0.88 },
        { questionIndex: 3, answerIndex: null, confidence: 0.93 },
      ],
    },
    [2, 3],
    [1, 4]
  );
  assert.equal(valid[0].answerIndex, 1);
  assert.equal(valid[1].answerIndex, null);

  assert.throws(
    () => validateSemanticMatchResult(
      {
        matches: [
          { questionIndex: 2, answerIndex: 1, confidence: 0.9 },
          { questionIndex: 3, answerIndex: 1, confidence: 0.9 },
        ],
      },
      [2, 3],
      [1, 4]
    ),
    /invalid or duplicate/
  );
});

test("evaluation rejects a missing answer key before making an AI request", async () => {
  await assert.rejects(
    evaluateQuestions(
      [{
        questionNumber: "Q1",
        question: "Question",
        questionType: "short_answer",
        maxMarks: 1,
      }],
      [],
      [],
      "Medium"
    ),
    AnswerKeyValidationError
  );
});

test("validates generated model answers and exact per-question rubric allocation", () => {
  const questions = [{
    questionNumber: "Q1",
    question: "State the result.",
    maxMarks: 2,
  }];
  const valid = validateReferenceAnswerResult(
    {
      answers: [{
        questionNumber: "1",
        answer: "The result is 4.",
        rationale: "Adding two and two gives four.",
        confidence: 0.94,
        rubric: [
          { criterion: "Correct operation", availableMarks: 1 },
          { criterion: "Correct result", availableMarks: 1 },
        ],
      }],
    },
    questions
  );
  assert.equal(valid[0].answer, "The result is 4.");
  assert.equal(valid[0].rubric.length, 2);

  assert.throws(
    () => validateReferenceAnswerResult(
      {
        answers: [{
          questionNumber: "Q1",
          answer: "The result is 4.",
          confidence: 0.94,
          rubric: [{ criterion: "Correct result", availableMarks: 1 }],
        }],
      },
      questions
    ),
    /does not match the maximum marks/
  );
});

test("MCQ grading matches option text or label and awards zero for an incorrect selection", () => {
  const question = {
    questionNumber: "Q1",
    questionType: "mcq",
    mcqMode: "single",
    question: "Choose the correct result:\nA) 3\nB) 4\nC) 5",
    maxMarks: 2,
  };
  const reference = {
    question: "Q1. Choose the correct result:\nA) 3\nB) 4\nC) 5",
    answer: "B",
  };

  assert.equal(gradeMcqQuestion(question, "4", reference).correctness, "correct");
  assert.equal(gradeMcqQuestion(question, "4", reference).marksAwarded, 2);
  assert.equal(gradeMcqQuestion(question, "A", reference).correctness, "incorrect");
  assert.equal(gradeMcqQuestion(question, "A", reference).marksAwarded, 0);
  assert.equal(gradeMcqQuestion(question, "", reference).marksAwarded, 0);
});

test("MCQ-only evaluations use the approved key without an OpenRouter request", async () => {
  const questions = [
    {
      questionNumber: "Q1",
      questionType: "mcq",
      mcqMode: "single",
      question: "Choose the correct result:\nA) 3\nB) 4",
      maxMarks: 2,
      answerIndex: 0,
    },
  ];
  const result = await evaluateQuestions(
    questions,
    [{ answer: "B", pageNumber: 1 }],
    [{ question: "Q1. Choose the correct result:\nA) 3\nB) 4", answer: "4" }],
    "Medium"
  );

  assert.equal(result.evaluations[0].correctness, "correct");
  assert.equal(result.totalAwarded, 2);
  assert.equal(result.totalMaximum, 2);
});

test("blank student answers always receive zero without an AI grading request", async () => {
  const result = await evaluateQuestions(
    [{
      questionNumber: "Q1",
      question: "Explain the process.",
      questionType: "short_answer",
      maxMarks: 3,
      answerIndex: 0,
    }],
    [{ answer: "", pageNumber: 1 }],
    [{
      question: "Q1. Explain the process.",
      answer: "Detailed model answer",
      rubric: [
        { criterion: "First key idea", availableMarks: 1 },
        { criterion: "Second key idea", availableMarks: 2 },
      ],
    }],
    "Medium"
  );

  assert.equal(result.evaluations[0].marksAwarded, 0);
  assert.equal(result.evaluations[0].correctness, "incorrect");
  assert.equal(result.totalAwarded, 0);
  assert.deepEqual(
    result.evaluations[0].rubricBreakdown.map((criterion) => criterion.awardedMarks),
    [0, 0]
  );
});

test("multiple-correct MCQs require the exact set of approved choices", () => {
  const options = new Map([
    ["A", "red"],
    ["B", "green"],
    ["C", "blue"],
  ]);
  assert.equal(normalizeMcqSelection("A and C", options, "multiple"), "choice:A|choice:C");
  assert.equal(normalizeMcqSelection("C, A, A", options, "multiple"), "choice:A|choice:C");

  const question = {
    questionNumber: "Q2",
    questionType: "mcq",
    mcqMode: "multiple",
    question: "Choose all primary colors.",
    options: [
      { label: "A", text: "Red" },
      { label: "B", text: "Green" },
      { label: "C", text: "Blue" },
    ],
    maxMarks: 3,
  };
  const reference = { answer: "A, C" };
  assert.equal(gradeMcqQuestion(question, "A and C", reference).correctness, "correct");
  assert.equal(gradeMcqQuestion(question, "A", reference).marksAwarded, 0);
});

test("automatic evaluation is withheld when marks, answer matches, or OCR confidence need review", () => {
  const questions = [{
    questionNumber: "Q1",
    question: "Explain the result.",
    questionType: "short_answer",
    maxMarks: 2,
    extractionConfidence: 0.97,
    answerIndex: 0,
    matchConfidence: 0.98,
  }];
  const answers = [{
    questionNumber: "Q1",
    answer: "A student answer",
    confidence: 0.99,
  }];
  assert.equal(isReliableForAutomaticEvaluation(questions, answers), true);
  assert.equal(
    isReliableForAutomaticEvaluation(questions, answers, [
      { answer: "Model answer", confidence: 0.8 },
    ]),
    true
  );
  assert.equal(
    isReliableForAutomaticEvaluation(questions, answers, [
      { answer: "Model answer", confidence: 0.79 },
    ]),
    false
  );

  assert.equal(
    isReliableForAutomaticEvaluation(
      questions,
      [{ ...answers[0], answer: "" }],
      [{ answer: "Model answer", confidence: 0.9 }]
    ),
    true
  );

  assert.equal(
    isReliableForAutomaticEvaluation(
      [{ ...questions[0], maxMarks: null }],
      answers
    ),
    false
  );
  assert.equal(
    isReliableForAutomaticEvaluation(
      [{ ...questions[0], answerIndex: null }],
      answers
    ),
    false
  );
  assert.equal(
    isReliableForAutomaticEvaluation(
      questions,
      [{ ...answers[0], confidence: 0.97 }]
    ),
    false
  );
  assert.equal(
    isReliableForAutomaticEvaluation(
      [{ ...questions[0], extractionConfidence: 0.94 }],
      answers
    ),
    false
  );
});

test("short and long answers receive correctness labels from validated rubric marks", () => {
  const makeResult = (marksAwarded, availableMarks) => ({
    marksAwarded,
    rubricBreakdown: [
      { criterion: "Required criteria", availableMarks, awardedMarks: marksAwarded },
    ],
    correctConcepts: [],
    missingConcepts: [],
    mistakes: [],
    idealAnswer: "Approved answer",
    explanation: "Reviewed against the approved answer.",
    improvementSuggestions: [],
    confidence: 0.9,
    annotations: [],
  });

  const evaluations = validateEvaluationResult(
    {
      evaluations: [makeResult(1, 2), makeResult(0, 4)],
    },
    [
      { questionNumber: "Q1", questionType: "short_answer", maxMarks: 2 },
      { questionNumber: "Q2", questionType: "long_answer", maxMarks: 4 },
    ]
  );

  assert.equal(evaluations[0].correctness, "partially_correct");
  assert.equal(evaluations[1].correctness, "incorrect");
});

test("evaluation requires an explicit question type before any provider request", async () => {
  await assert.rejects(
    evaluateQuestions(
      [{ questionNumber: "Q1", question: "Question", maxMarks: 1 }],
      [],
      [{ question: "Q1. Question", answer: "Answer" }],
      "Medium"
    ),
    EvaluationInputError
  );
});

test("rejects AI marks that exceed maximum or do not reconcile with the rubric", () => {
  const questions = [{ questionNumber: "Q1", maxMarks: 2 }];

  assert.throws(
    () =>
      validateEvaluationResult(
        {
          evaluations: [
            {
              marksAwarded: 3,
              rubricBreakdown: [
                { criterion: "Correctness", availableMarks: 2, awardedMarks: 3 },
              ],
            },
          ],
        },
        questions
      ),
    /invalid marks/
  );

  assert.throws(
    () =>
      validateEvaluationResult(
        {
          evaluations: [
            {
              marksAwarded: 1,
              rubricBreakdown: [
                { criterion: "Correctness", availableMarks: 2, awardedMarks: 2 },
              ],
            },
          ],
        },
        questions
      ),
    /do not reconcile/
  );
});

test("keeps all annotations at question/page level unless verified boxes exist", () => {
  const [evaluation] = validateEvaluationResult(
    {
      evaluations: [
        {
          marksAwarded: 1,
          rubricBreakdown: [
            { criterion: "Reasoning", availableMarks: 2, awardedMarks: 1 },
          ],
          correctConcepts: ["Identifies the operation"],
          missingConcepts: ["Shows intermediate calculation"],
          mistakes: [],
          idealAnswer: "2 + 2 = 4.",
          explanation: "The result is correct but the working is incomplete.",
          improvementSuggestions: ["Show the calculation."],
          confidence: 0.9,
          annotations: [
            {
              type: "highlight",
              pageNumber: 1,
              text: "Working",
              explanation: "Incomplete explanation.",
              x: 0.2,
              y: 0.4,
              width: 0.3,
              height: 0.1,
            },
          ],
        },
      ],
    },
    [{ questionNumber: "Q1", maxMarks: 2 }]
  );
  assert.equal(evaluation.annotations[0].location, "page");
  assert.equal(Object.hasOwn(evaluation.annotations[0], "x"), false);
});
