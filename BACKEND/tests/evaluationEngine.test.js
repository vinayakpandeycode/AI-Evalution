const test = require("node:test");
const assert = require("node:assert/strict");
const {
  matchAnswers,
  validateSemanticMatchResult,
  mergeContinuedAnswers,
  normalizeQuestionNumber,
  extractQuestionPaper,
  evaluateQuestions,
  suggestReferenceAnswers,
  validateReferenceAnswerResult,
  gradeMcqQuestion,
  normalizeMcqSelection,
  isReliableForAutomaticEvaluation,
  EvaluationInputError,
  validateEvaluationResult,
  getStructuredOutputMaxTokens,
  proposeMarkDistribution,
} = require("../utils/evaluationEngine");
const { AnswerKeyValidationError } = require("../utils/answerKey");
const { getDistributionStatus } = require("../utils/examWorkflow");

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

test("MCQ answer-key suggestions must select only valid option labels", () => {
  const question = {
    questionNumber: "Q1",
    question: "Choose the result.",
    questionType: "mcq",
    mcqMode: "single",
    options: [
      { label: "A", text: "Two" },
      { label: "B", text: "Four" },
    ],
    maxMarks: 1,
  };
  const suggestion = (answer) => ({
    answers: [{
      questionNumber: "Q1",
      answer,
      confidence: 0.9,
      rubric: [{ criterion: "Correct option", availableMarks: 1 }],
    }],
  });

  assert.equal(
    validateReferenceAnswerResult(suggestion("B"), [question])[0].answer,
    "B"
  );
  assert.throws(
    () => validateReferenceAnswerResult(suggestion("C"), [question]),
    /invalid MCQ option/
  );
  assert.throws(
    () => validateReferenceAnswerResult(suggestion("A, B"), [question]),
    /invalid MCQ option/
  );
});

test("retries model-answer batches as single questions when the provider omits an answer", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  });
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  let completionRequests = 0;
  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    completionRequests += 1;
    let response;
    if (completionRequests === 1) {
      response = { answers: [{
          questionNumber: "Q1",
          answer: "Answer one.",
          confidence: 0.9,
          rubric: [{ criterion: "Correct answer", availableMarks: 1 }],
        }] };
    } else if (completionRequests === 2) {
      response = { answers: [] };
    } else if (completionRequests === 3) {
      response = { answers: [{
          questionNumber: "Q1",
          answer: "Answer one.",
          confidence: 0.9,
          rubric: [{ criterion: "Correct answer", availableMarks: 1 }],
        }] };
    } else {
      response = {
        questionNumber: "Q2",
        answer: "Answer two.",
        confidence: 0.9,
        rubric: [{ criterion: "Correct answer", availableMarks: 1 }],
      };
    }
    return new Response(
      JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: { content: JSON.stringify(response) },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const results = await suggestReferenceAnswers([
    { questionNumber: "Q1", question: "First?", maxMarks: 1 },
    { questionNumber: "Q2", question: "Second?", maxMarks: 1 },
  ]);
  assert.equal(results.length, 2);
  assert.match(results[0].question, /^Q1\./);
  assert.match(results[1].question, /^Q2\./);
  assert.equal(completionRequests, 4);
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

test("evaluation totals apply OR groups and section attempt rules", async () => {
  const questions = [
    ...Array.from({ length: 5 }, (_, index) => ({
      questionNumber: `B${index + 1}`,
      question: "Choose an answer.",
      questionType: "mcq",
      mcqMode: "single",
      options: [{ label: "A", text: "One" }, { label: "B", text: "Two" }],
      maxMarks: 7,
      section: "B",
      answerIndex: 0,
    })),
    {
      questionNumber: "C3(a)",
      question: "Choose an answer.",
      questionType: "mcq",
      mcqMode: "single",
      options: [{ label: "A", text: "One" }, { label: "B", text: "Two" }],
      maxMarks: 7,
      section: "C",
      choiceGroupId: "C3",
      answerIndex: 0,
    },
    {
      questionNumber: "C3(b)",
      question: "Choose an answer.",
      questionType: "mcq",
      mcqMode: "single",
      options: [{ label: "A", text: "One" }, { label: "B", text: "Two" }],
      maxMarks: 7,
      section: "C",
      choiceGroupId: "C3",
      answerIndex: 0,
    },
  ];
  const result = await evaluateQuestions(
    questions,
    [{ answer: "A", pageNumber: 1 }],
    questions.map((question) => ({
      question: `${question.questionNumber}. ${question.question}`,
      answer: "A",
    })),
    "Medium",
    [{ section: "B", attemptAny: 3, totalQuestions: 5 }]
  );

  assert.equal(result.totalMaximum, 28);
  assert.equal(result.totalAwarded, 28);
  assert.equal(result.percentage, 100);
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

test("semantic alternative answers are graded against the rubric, not exact phrasing", async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  let gradingPrompt = "";
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const request = JSON.parse(options.body);
    gradingPrompt = request.messages[1].content;
    return new Response(
      JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              evaluations: [{
                marksAwarded: 2,
                rubricBreakdown: [{
                  criterion: "Correct result",
                  availableMarks: 2,
                  awardedMarks: 2,
                }],
                correctConcepts: ["Gives the correct result in equivalent wording."],
                missingConcepts: [],
                mistakes: [],
                idealAnswer: "2 + 2 = 4.",
                explanation: "The answer is semantically correct.",
                improvementSuggestions: [],
                confidence: 0.94,
                annotations: [],
              }],
            }),
          },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  });

  const result = await evaluateQuestions(
    [{
      questionNumber: "Q1",
      question: "What is two plus two?",
      questionType: "short_answer",
      maxMarks: 2,
      answerIndex: 0,
    }],
    [{ answer: "Four", pageNumber: 1 }],
    [{
      question: "Q1. What is two plus two?",
      answer: "2 + 2 = 4.",
      rubric: [{ criterion: "Correct result", availableMarks: 2 }],
    }],
    "Medium"
  );
  assert.equal(result.evaluations[0].marksAwarded, 2);
  assert.match(gradingPrompt, /accept equivalent correct alternatives/i);
});

test("proposes and validates a complete mark distribution for the workflow route", async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  let proposalPrompt = "";
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const request = JSON.parse(options.body);
    proposalPrompt = request.messages[1].content;
    return new Response(
      JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              allocations: [
                { questionNumber: "Q1", maxMarks: 3 },
                { questionNumber: "Q2", maxMarks: 2 },
              ],
            }),
          },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  });

  const questions = [
    { questionNumber: "Q1", question: "Explain.", maxMarks: null },
    { questionNumber: "Q2", question: "Calculate.", maxMarks: 2 },
  ];
  assert.deepEqual(await proposeMarkDistribution(questions, 5), [3, 2]);
  assert.match(proposalPrompt, /maximum must equal 5/);
  assert.match(proposalPrompt, /"questionNumber":"Q1"/);
});

test("question extraction repairs false parent-wide OR groups and preserves independent OR pairs", async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  const sectionA = Array.from({ length: 4 }, (_, index) => ({
    questionNumber: String(index + 1),
    question: "Section A question.",
    maxMarks: 5,
    section: "Section A",
  }));
  const sectionB = Array.from({ length: 7 }, (_, index) => ({
    questionNumber: `3-${String.fromCharCode(97 + index)}`,
    question: "Independently attemptable subpart.",
    maxMarks: 6,
    section: "B",
    choiceGroupId: "q3",
  }));
  const sectionC = Array.from({ length: 5 }, (_, index) => [
    {
      questionNumber: `${index + 4}-a`,
      question: "First alternative.",
      maxMarks: 10,
      section: "Part C",
      choiceGroupId: `q${index + 4}`,
    },
    {
      questionNumber: `${index + 4}-b`,
      question: "Second alternative.",
      maxMarks: 10,
      section: "Part C",
      choiceGroupId: `q${index + 4}`,
    },
  ]).flat();
  const questions = [...sectionA, ...sectionB, ...sectionC];
  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              examDetails: {
                reviewNotes: [],
                attemptRules: [
                  { section: "Section B", attemptAny: 5, totalQuestions: 7 },
                  { section: "Part C", attemptAny: 1, totalQuestions: 5 },
                ],
              },
              questions,
            }),
          },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  });

  const extraction = await extractQuestionPaper("Paper text");
  assert.deepEqual(extraction.examDetails.attemptRules, [
    { section: "Section B", attemptAny: 5, totalQuestions: 7 },
  ]);
  assert.equal(extraction.questions.length, 21);
  assert.equal(
    extraction.examDetails.reviewNotes.some((note) =>
      note.includes("conflicted with its 7-question attempt rule")
    ),
    true
  );
  assert.deepEqual(
    extraction.questions
      .filter((question) => question.section === "B")
      .map((question) => question.choiceGroupId),
    Array(7).fill("")
  );
  assert.deepEqual(
    new Set(
      extraction.questions
        .filter((question) => question.section === "Part C")
        .map((question) => question.choiceGroupId)
    ),
    new Set(["q4", "q5", "q6", "q7", "q8"])
  );
  assert.equal(
    getDistributionStatus(
      extraction.questions,
      100,
      extraction.examDetails.attemptRules
    ).total,
    100
  );
});

test("configured OpenRouter output limit is validated and oversized evaluations split for retry", async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  const originalMaxTokens = process.env.OPENROUTER_MAX_TOKENS;
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  process.env.OPENROUTER_MAX_TOKENS = "14000";
  let completionRequests = 0;
  let configuredMaxTokens;

  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    completionRequests += 1;
    const request = JSON.parse(options.body);
    configuredMaxTokens = request.max_tokens;
    if (completionRequests === 1) {
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "length", message: { content: "" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const marker = "Questions and answers:\n";
    const batch = JSON.parse(
      request.messages[1].content.slice(
        request.messages[1].content.lastIndexOf(marker) + marker.length
      )
    );
    return new Response(
      JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              evaluations: batch.map((item) => ({
                marksAwarded: item.maxMarks,
                rubricBreakdown: item.referenceRubric.map((criterion) => ({
                  criterion: criterion.criterion,
                  availableMarks: criterion.availableMarks,
                  awardedMarks: criterion.availableMarks,
                })),
                correctConcepts: ["Equivalent answer is correct."],
                missingConcepts: [],
                mistakes: [],
                idealAnswer: item.approvedReferenceAnswer,
                explanation: "Scored against the question rubric.",
                improvementSuggestions: [],
                confidence: 0.9,
                annotations: [],
              })),
            }),
          },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
    if (originalMaxTokens === undefined) delete process.env.OPENROUTER_MAX_TOKENS;
    else process.env.OPENROUTER_MAX_TOKENS = originalMaxTokens;
  });

  assert.equal(getStructuredOutputMaxTokens(), 14000);
  process.env.OPENROUTER_MAX_TOKENS = "not-a-number";
  assert.throws(
    () => getStructuredOutputMaxTokens(),
    (error) => error.code === "invalid_configuration"
  );
  process.env.OPENROUTER_MAX_TOKENS = "14000";

  const questions = ["Q1", "Q2"].map((questionNumber) => ({
    questionNumber,
    question: `Explain ${questionNumber}.`,
    questionType: "short_answer",
    maxMarks: 1,
    answerIndex: questionNumber === "Q1" ? 0 : 1,
  }));
  const result = await evaluateQuestions(
    questions,
    [{ answer: "Answer one" }, { answer: "Answer two" }],
    questions.map((question) => ({
      question: `${question.questionNumber}. ${question.question}`,
      answer: "Model answer.",
      rubric: [{ criterion: "Correct concept", availableMarks: 1 }],
    })),
    "Medium"
  );
  assert.equal(result.totalAwarded, 2);
  assert.equal(completionRequests, 3);
  assert.equal(configuredMaxTokens, 14000);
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
