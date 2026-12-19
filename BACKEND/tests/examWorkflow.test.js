const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MarkDistributionError,
  calculateAttemptableTotals,
  calculateMaximumMarks,
  calculateEvaluationStatistics,
  findUnresolvedAnswers,
  findUnmatchedAnswerIndexes,
  getDistributionStatus,
  normalizeMaximumMarks,
  removeRedundantAlternativeAttemptRules,
  validateConfirmedDistribution,
} = require("../utils/examWorkflow");
const {
  validateProposedMarkDistribution,
} = require("../utils/evaluationEngine");

const questions = [
  { questionNumber: "1(a)", question: "Explain.", maxMarks: null, section: "A" },
  { questionNumber: "1(b)", question: "Calculate.", maxMarks: 3, section: "A" },
  { questionNumber: "2", question: "Describe.", maxMarks: 2, section: "B" },
];

test("marks analysis detects missing or inconsistent printed distributions", () => {
  assert.deepEqual(getDistributionStatus(questions, 10), {
    complete: false,
    total: null,
    matchesMaximum: false,
    maximumMarks: 10,
  });
  assert.equal(
    getDistributionStatus(questions.map((q) => ({ ...q, maxMarks: 2 })), 10)
      .matchesMaximum,
    false
  );
  assert.equal(normalizeMaximumMarks("10"), 10);
  assert.throws(() => normalizeMaximumMarks(0), MarkDistributionError);
});

test("teacher-confirmed distribution must account for every question and total exactly", () => {
  const allocations = [
    { questionNumber: "1(a)", maxMarks: 5 },
    { questionNumber: "1(b)", maxMarks: 3 },
    { questionNumber: "2", maxMarks: 2 },
  ];
  assert.deepEqual(
    validateConfirmedDistribution(questions, allocations, 10).map((q) => q.maxMarks),
    [5, 3, 2]
  );
  assert.throws(
    () => validateConfirmedDistribution(questions, allocations.slice(1), 10),
    /every extracted question/
  );
  assert.throws(
    () =>
      validateConfirmedDistribution(
        questions,
        allocations.map((item) => ({ ...item, maxMarks: 2 })),
        10
      ),
    /configured maximum/
  );
});

test("AI mark proposals require ordered question IDs, positive marks, and exact totals", () => {
  const valid = validateProposedMarkDistribution(
    {
      allocations: [
        { questionNumber: "1(a)", maxMarks: 5 },
        { questionNumber: "1(b)", maxMarks: 3 },
        { questionNumber: "2", maxMarks: 2 },
      ],
    },
    questions,
    10
  );
  assert.deepEqual(valid, [5, 3, 2]);
  assert.throws(
    () =>
      validateProposedMarkDistribution(
        {
          allocations: [
            { questionNumber: "1(a)", maxMarks: 4 },
            { questionNumber: "1(b)", maxMarks: 4 },
            { questionNumber: "2", maxMarks: 2 },
          ],
        },
        questions,
        10
      ),
    /preserve the printed marks/
  );
  assert.throws(
    () =>
      validateProposedMarkDistribution(
        {
          allocations: [
            { questionNumber: "1(a)", maxMarks: 8 },
            { questionNumber: "1(b)", maxMarks: 3 },
            { questionNumber: "2", maxMarks: 2 },
          ],
        },
        questions,
        10
      ),
    /do not add up/
  );
});

test("evaluation statistics calculate section scores and unanswered marks", () => {
  const statistics = calculateEvaluationStatistics(
    questions.map((question, index) => ({ ...question, maxMarks: index + 1, answerIndex: index })),
    [{ answer: "response" }, { answer: "" }, { answer: "response" }],
    [{ marksAwarded: 1 }, { marksAwarded: 0 }, { marksAwarded: 2 }]
  );
  assert.equal(statistics.unansweredMarks, 2);
  assert.equal(statistics.sections[0].section, "A");
  assert.equal(statistics.sections[0].totalAwarded, 1);
  assert.equal(statistics.sections[0].totalMaximum, 3);
  assert.ok(Math.abs(statistics.sections[0].percentage - 100 / 3) < 1e-10);
  assert.equal(statistics.sections[1].section, "B");
  assert.equal(statistics.sections[1].totalAwarded, 2);
  assert.equal(statistics.sections[1].totalMaximum, 3);
  assert.ok(Math.abs(statistics.sections[1].percentage - 200 / 3) < 1e-10);
});

test("unreadable OCR is not silently treated as unanswered", () => {
  const questions = [
    { questionNumber: "Q1", answerIndex: null },
    { questionNumber: "Q2", answerIndex: 0 },
  ];
  const answers = [{ answer: "unclear text", confidence: 0.4, teacherVerified: false }];
  assert.deepEqual(
    findUnresolvedAnswers(questions, answers).map((question) => question.questionNumber),
    ["Q1", "Q2"]
  );
  assert.deepEqual(
    findUnresolvedAnswers(questions, answers, ["Q1"])
      .map((question) => question.questionNumber),
    ["Q2"]
  );
  answers[0].teacherVerified = true;
  assert.deepEqual(findUnresolvedAnswers(questions, answers, ["Q1"]), []);
});

test("non-empty unmatched answer segments remain visible for teacher resolution", () => {
  const indexes = findUnmatchedAnswerIndexes(
    [{ questionNumber: "Q1", answerIndex: 0 }],
    [{ answer: "response" }, { answer: "unmatched response" }, { answer: "" }]
  );
  assert.deepEqual(indexes, [1]);
});
test("attempt rules cannot request more questions than were extracted", () => {
  const paper = [
    { questionNumber: "B1", section: "B", maxMarks: 7 },
    { questionNumber: "B2", section: "B", maxMarks: 7 },
  ];

  assert.throws(
    () =>
      getDistributionStatus(paper, 7, [
        { section: "B", attemptAny: 3, totalQuestions: 5 },
      ]),
    /only 2 question groups were extracted/
  );
});

test("confirmed allocations validate against optional attempts and OR groups", () => {
  const paper = [
    { questionNumber: "B1", section: "B", maxMarks: 7 },
    { questionNumber: "B2", section: "B", maxMarks: 7 },
    { questionNumber: "B3", section: "B", maxMarks: 7 },
    { questionNumber: "B4", section: "B", maxMarks: 7 },
    { questionNumber: "B5", section: "B", maxMarks: 7 },
    {
      questionNumber: "C1(a)",
      section: "C",
      choiceGroupId: "C1",
      maxMarks: 7,
    },
    {
      questionNumber: "C1(b)",
      section: "C",
      choiceGroupId: "C1",
      maxMarks: 7,
    },
  ];

  const allocations = paper.map((question) => ({
    questionNumber: question.questionNumber,
    maxMarks: question.maxMarks,
  }));

  const result = validateConfirmedDistribution(
    paper,
    allocations,
    28,
    [{ section: "B", attemptAny: 3, totalQuestions: 5 }]
  );

  assert.equal(result.length, 7);
});
test("OR alternatives count as one question when calculating maximum marks", () => {
  const paper = [
    ...Array.from({ length: 7 }, (_, index) => ({
      questionNumber: `A${index + 1}`,
      section: "A",
      maxMarks: 2,
    })),
    ...Array.from({ length: 5 }, (_, index) => ({
      questionNumber: `B${index + 1}`,
      section: "B",
      maxMarks: 7,
    })),
    ...Array.from({ length: 5 }, (_, index) => [
      {
        questionNumber: `C${index + 1}(a)`,
        section: "C",
        choiceGroupId: `C${index + 1}`,
        maxMarks: 7,
      },
      {
        questionNumber: `C${index + 1}(b)`,
        section: "C",
        choiceGroupId: `C${index + 1}`,
        maxMarks: 7,
      },
    ]).flat(),
  ];

  const status = getDistributionStatus(paper, 70, [
    { section: "B", attemptAny: 3, totalQuestions: 5 },
  ]);

  assert.equal(status.complete, true);
  assert.equal(status.total, 70);
  assert.equal(status.matchesMaximum, true);
});

test("independent OR groups stay separate and the 3-of-5 rule counts question groups", () => {
  const paper = [
    ...Array.from({ length: 5 }, (_, index) => [
      {
        questionNumber: `C${index + 3}(a)`,
        section: "C",
        choiceGroupId: `C${index + 3}`,
        maxMarks: 7,
      },
      {
        questionNumber: `C${index + 3}(b)`,
        section: "C",
        choiceGroupId: `C${index + 3}`,
        maxMarks: 7,
      },
    ]).flat(),
    ...Array.from({ length: 5 }, (_, index) => ({
      questionNumber: `B${index + 1}`,
      section: "B",
      maxMarks: 7,
    })),
  ];
  const attemptRules = [
    { section: "B", attemptAny: 3, totalQuestions: 5 },
  ];
  const distribution = calculateMaximumMarks(paper, attemptRules);
  const totals = calculateAttemptableTotals(
    paper,
    paper.map(() => ({ marksAwarded: 7 })),
    attemptRules
  );

  assert.equal(distribution.total, 56);
  assert.equal(distribution.units.filter((unit) => unit.section === "C").length, 5);
  assert.equal(totals.totalMaximum, 56);
  assert.equal(totals.totalAwarded, 56);
});

test("the 70-mark paper totals attemptable marks, not the raw alternative sum", () => {
  const sectionA = Array.from({ length: 7 }, (_, index) => ({
    questionNumber: `A${index + 1}`,
    section: "A",
    maxMarks: 2,
  }));
  const sectionB = Array.from({ length: 5 }, (_, index) => ({
    questionNumber: `B${index + 1}`,
    section: "B",
    maxMarks: 7,
  }));
  const sectionC = Array.from({ length: 5 }, (_, index) => [
    {
      questionNumber: `C${index + 3}(a)`,
      section: "C",
      choiceGroupId: `C${index + 3}`,
      maxMarks: 7,
    },
    {
      questionNumber: `C${index + 3}(b)`,
      section: "C",
      choiceGroupId: `C${index + 3}`,
      maxMarks: 7,
    },
  ]).flat();
  const questions = [...sectionA, ...sectionB, ...sectionC];
  const attemptRules = [
    { section: "B", attemptAny: 3, totalQuestions: 5 },
  ];
  const distribution = calculateMaximumMarks(questions, attemptRules);
  const status = getDistributionStatus(questions, 70, attemptRules);
  const totals = calculateAttemptableTotals(
    questions,
    questions.map((question) => ({ marksAwarded: question.maxMarks })),
    attemptRules
  );
  const proposal = validateProposedMarkDistribution(
    {
      allocations: questions.map((question) => ({
        questionNumber: question.questionNumber,
        maxMarks: question.maxMarks,
      })),
    },
    questions,
    70,
    attemptRules
  );
  const confirmed = validateConfirmedDistribution(
    questions,
    questions.map(({ questionNumber, maxMarks }) => ({
      questionNumber,
      maxMarks,
    })),
    70,
    attemptRules
  );
  const confirmedC7 = confirmed.filter((question) =>
    question.questionNumber.startsWith("C7(")
  );

  assert.equal(questions.reduce((sum, question) => sum + question.maxMarks, 0), 119);
  assert.equal(proposal.length, questions.length);
  assert.equal(confirmedC7[0].choiceGroupId, confirmedC7[1].choiceGroupId);
  assert.equal(distribution.total, 70);
  assert.equal(status.matchesMaximum, true);
  assert.equal(totals.totalMaximum, 70);
  assert.equal(totals.totalAwarded, 70);
});

test("subparts are not treated as OR alternatives based on numbering alone", () => {
  const paper = [
    { questionNumber: "1(a)", section: "A", maxMarks: 3 },
    { questionNumber: "1(b)", section: "A", maxMarks: 4 },
  ];

  const distribution = calculateMaximumMarks(paper);

  assert.equal(distribution.total, 7);
  assert.equal(distribution.units.length, 2);
  assert.equal(distribution.units.every((unit) => !unit.choiceGroupId), true);
});

test("attempt-any counts separately numbered subparts unless instructions group them", () => {
  const paper = Array.from({ length: 7 }, (_, index) => ({
    questionNumber: `3(${String.fromCharCode(97 + index)})`,
    section: "B",
    choiceGroupId: "q3",
    maxMarks: 7,
  }));
  const distribution = calculateMaximumMarks(paper, [
    { section: "B", attemptAny: 5, totalQuestions: 7 },
  ]);

  assert.equal(distribution.units.length, 7);
  assert.equal(distribution.units.every((unit) => !unit.choiceGroupId), true);
  assert.equal(distribution.total, 35);
});

test("attempt rules use extracted group counts and normalize section aliases", () => {
  const paper = Array.from({ length: 5 }, (_, index) => ({
    questionNumber: `B${index + 1}`,
    section: "B",
    maxMarks: 7,
  }));
  const distribution = calculateMaximumMarks(paper, [
    { section: "Section B", attemptAny: 3, totalQuestions: 6 },
  ]);
  const totals = calculateAttemptableTotals(
    paper,
    paper.map(() => ({ marksAwarded: 7 })),
    [{ section: "Section B", attemptAny: 3, totalQuestions: 6 }]
  );

  assert.equal(distribution.total, 21);
  assert.equal(totals.totalMaximum, 21);
  assert.equal(totals.totalAwarded, 21);
});

test("compulsory subparts keep their marks and form one explicit attempt group", () => {
  const paper = [
    {
      questionNumber: "Q2(i)",
      section: "B",
      attemptGroupId: "q2",
      maxMarks: 3,
    },
    {
      questionNumber: "Q2(ii)",
      section: "B",
      attemptGroupId: "q2",
      maxMarks: 4,
    },
    { questionNumber: "3-a", section: "B", maxMarks: 5 },
  ];
  const rules = [{ section: "Section B", attemptAny: 1, totalQuestions: 2 }];
  const distribution = calculateMaximumMarks(paper, rules);
  const totals = calculateAttemptableTotals(
    paper,
    [
      { marksAwarded: 2 },
      { marksAwarded: 4 },
      { marksAwarded: 5 },
    ],
    rules
  );

  assert.equal(distribution.attemptGroups.length, 2);
  assert.equal(distribution.attemptGroups[0].maxMarks, 7);
  assert.equal(distribution.total, 7);
  assert.equal(totals.totalAwarded, 6);
  assert.equal(totals.totalMaximum, 7);
});

test("redundant section-level attempt-one rule is removed when every question is its own OR group", () => {
  const sectionC = Array.from({ length: 5 }, (_, index) => [
    {
      questionNumber: `Q${index + 3}(a)`,
      section: "C",
      choiceGroupId: `Q${index + 3}`,
      maxMarks: 7,
    },
    {
      questionNumber: `Q${index + 3}(b)`,
      section: "C",
      choiceGroupId: `Q${index + 3}`,
      maxMarks: 7,
    },
  ]).flat();
  const attemptRules = [
    { section: "C", attemptAny: 1, totalQuestions: 5 },
  ];

  assert.deepEqual(
    removeRedundantAlternativeAttemptRules(sectionC, attemptRules),
    []
  );
  assert.equal(getDistributionStatus(sectionC, 35, attemptRules).total, 35);
});

test("rejects an OR group whose alternatives have different maximum marks", () => {
  const paper = [
    {
      questionNumber: "Q1(a)",
      section: "A",
      choiceGroupId: "Q1",
      maxMarks: 5,
    },
    {
      questionNumber: "Q1(b)",
      section: "A",
      choiceGroupId: "Q1",
      maxMarks: 7,
    },
  ];

  assert.throws(
    () => getDistributionStatus(paper, 5),
    /must have equal maximum marks/
  );
});

test("rejects an OR group split across different sections", () => {
  const paper = [
    { questionNumber: "Q1(a)", section: "A", choiceGroupId: "Q1", maxMarks: 5 },
    { questionNumber: "Q1(b)", section: "B", choiceGroupId: "Q1", maxMarks: 5 },
  ];

  assert.throws(
    () => getDistributionStatus(paper, 5),
    /must be in the same section/
  );
});

test("attempt rules cannot request more questions than were extracted", () => {
  const paper = [
    { questionNumber: "B1", section: "B", maxMarks: 7 },
    { questionNumber: "B2", section: "B", maxMarks: 7 },
  ];

  assert.throws(
    () =>
      getDistributionStatus(paper, 7, [
        { section: "B", attemptAny: 3, totalQuestions: 5 },
      ]),
    /only 2 question groups were extracted/
  );
});

test("confirmed allocations validate against optional attempts and OR groups", () => {
  const paper = [
    { questionNumber: "B1", section: "B", maxMarks: 7 },
    { questionNumber: "B2", section: "B", maxMarks: 7 },
    { questionNumber: "B3", section: "B", maxMarks: 7 },
    { questionNumber: "B4", section: "B", maxMarks: 7 },
    { questionNumber: "B5", section: "B", maxMarks: 7 },
    {
      questionNumber: "C1(a)",
      section: "C",
      choiceGroupId: "C1",
      maxMarks: 7,
    },
    {
      questionNumber: "C1(b)",
      section: "C",
      choiceGroupId: "C1",
      maxMarks: 7,
    },
  ];

  const allocations = paper.map((question) => ({
    questionNumber: question.questionNumber,
    maxMarks: question.maxMarks,
  }));

  const result = validateConfirmedDistribution(
    paper,
    allocations,
    28,
    [{ section: "B", attemptAny: 3, totalQuestions: 5 }]
  );

  assert.equal(result.length, 7);
});
