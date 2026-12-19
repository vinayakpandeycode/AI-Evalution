const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Evaluation = require("../models/Evaluation");
const router = require("../routes/EvaluationRoute");

const ownerId = "507f1f77bcf86cd799439010";

function createEvaluation(referenceAnswers = [], keyOptions = {}) {
  const evaluation = new Evaluation({
    owner: ownerId,
    difficulty: "Medium",
    status: "needs_review",
    workflowStage: "answer_sheet_uploaded",
    maximumMarks: 4,
    markDistributionConfirmedAt: new Date(),
    questionPaperText:
      "Algebra examination. Q1: Solve 2x = 8. Q2: Explain why division by zero is undefined.",
    examDetails: {
      subject: "Mathematics",
      classLevel: "8",
      examName: "Algebra examination",
      attemptRules: [],
    },
    questions: [
      {
        questionNumber: "Q1",
        question: "Solve 2x = 8.",
        questionType: "numerical",
        maxMarks: 2,
        answerIndex: 0,
        matchStatus: "matched",
        requiresMatchReview: false,
      },
      {
        questionNumber: "Q2",
        question: "Explain why division by zero is undefined.",
        questionType: "descriptive",
        maxMarks: 2,
        answerIndex: 1,
        matchStatus: "matched",
        requiresMatchReview: false,
      },
    ],
    answers: [
      {
        questionNumber: "Q1",
        answer: "2x = 8, so x = 4.",
        pageNumber: 1,
        confidence: 0.98,
        teacherVerified: true,
      },
      {
        questionNumber: "Q2",
        answer: "There is no number which multiplied by zero gives a nonzero result.",
        pageNumber: 1,
        confidence: 0.97,
        teacherVerified: true,
      },
    ],
    answerSheetFiles: [
      {
        fileId: new mongoose.Types.ObjectId(),
        filename: "answers.pdf",
        mimeType: "application/pdf",
      },
    ],
    referenceAnswers,
    answerKeySource: keyOptions.source || null,
    answerKeyStatus: keyOptions.status || "pending",
    answerKeyApprovedAt: keyOptions.approvedAt || null,
  });
  return evaluation;
}

function installEvaluationStore(t, evaluation) {
  const originals = {};
  for (const method of ["findOne", "findOneAndUpdate", "updateOne"]) {
    originals[method] = Object.getOwnPropertyDescriptor(Evaluation, method);
  }

  Evaluation.findOne = async (filter) =>
    String(filter._id) === String(evaluation._id) &&
    String(filter.owner) === ownerId
      ? evaluation
      : null;
  Evaluation.findOneAndUpdate = async (filter, update) => {
    if (
      String(filter._id) !== String(evaluation._id) ||
      String(filter.owner) !== ownerId ||
      evaluation.status === "evaluating" ||
      evaluation.status === "evaluated"
    ) {
      return null;
    }
    Object.assign(evaluation, update.$set);
    return evaluation;
  };
  Evaluation.updateOne = async (_filter, update) => {
    Object.assign(evaluation, update.$set);
    return { modifiedCount: 1 };
  };
  evaluation.save = async function save() {
    return this;
  };

  t.after(() => {
    for (const method of Object.keys(originals)) {
      if (originals[method]) {
        Object.defineProperty(Evaluation, method, originals[method]);
      } else {
        delete Evaluation[method];
      }
    }
  });
}

function getHandler(method, path) {
  const layer = router.stack.find(
    (item) =>
      item.route?.path === path && item.route.methods[method.toLowerCase()]
  );
  assert.ok(layer, `${method} ${path} route exists`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function callRoute(method, path, evaluation, body = {}) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
  await getHandler(method, path)(
    {
      params: { id: String(evaluation._id) },
      userId: ownerId,
      body,
    },
    res
  );
  return res;
}

function installOpenRouter(t, { getFailQuestion } = {}) {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  const prompts = [];
  process.env.OPENROUTER_API_KEY = "workflow-test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "openrouter/free",
              architecture: { modality: "text->text" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const request = JSON.parse(options.body);
    const userPrompt = request.messages[1].content;
    prompts.push(userPrompt);
    let result;

    if (userPrompt.includes("Questions and answers:")) {
      const marker = "Questions and answers:\n";
      const submitted = JSON.parse(
        userPrompt.slice(userPrompt.lastIndexOf(marker) + marker.length)
      );
      assert.equal(submitted.length, 2);
      assert.match(submitted[0].studentAnswer, /x = 4/);
      assert.match(submitted[1].studentAnswer, /multiplied by zero/);
      result = {
        evaluations: submitted.map((item, index) => {
          const marksAwarded = index === 0 ? 2 : 1;
          return {
            marksAwarded,
            rubricBreakdown: [
              {
                criterion: "Question-specific correct reasoning",
                availableMarks: item.maxMarks,
                awardedMarks: marksAwarded,
              },
            ],
            correctConcepts: ["A relevant mathematical concept."],
            missingConcepts: index === 0 ? [] : ["A supporting example."],
            mistakes: [],
            idealAnswer: item.approvedReferenceAnswer,
            explanation: "Marks reflect the demonstrated reasoning.",
            improvementSuggestions: ["Show each reasoning step clearly."],
            confidence: 0.9,
            annotations: [],
          };
        }),
      };
    } else {
      const marker = "\nQuestions:\n";
      const questions = JSON.parse(
        userPrompt.slice(userPrompt.lastIndexOf(marker) + marker.length)
      );
      const question = questions[0];
      if (question.questionNumber === getFailQuestion?.()) {
        return new Response(
          JSON.stringify({ error: { message: "simulated provider failure" } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      assert.match(userPrompt, /Algebra examination/);
      assert.match(userPrompt, /questionPaperContext/);
      assert.match(userPrompt, /Q1: Solve 2x = 8/);
      result = {
        answers: [
          {
            questionNumber: question.questionNumber,
            answer:
              question.questionNumber === "Q1"
                ? "Divide both sides by 2 to obtain x = 4."
                : "Division by zero is undefined because no quotient can satisfy multiplication by zero for a nonzero dividend.",
            rationale: "Derived specifically from the supplied question.",
            confidence: 0.94,
            rubric: [
              {
                criterion: "Question-specific correct method and explanation",
                availableMarks: question.maxMarks,
              },
            ],
          },
        ],
      };
    }

    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(result) },
          },
        ],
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
  return prompts;
}

function reviewPayload(evaluation) {
  return {
    questions: evaluation.questions.map((question) => question.toObject()),
    answers: evaluation.answers.map((answer) => answer.toObject()),
    examDetails: evaluation.examDetails,
    referenceAnswers: evaluation.questions.map((question) => ({
      question: `${question.questionNumber}. ${question.question}`,
      answer: "",
    })),
    answerKeySource: "teacher",
    answerKeyApproved: false,
  };
}

test("Confirm & Evaluate generates and persists missing answers before grading extracted responses", async (t) => {
  const evaluation = createEvaluation();
  installEvaluationStore(t, evaluation);
  const prompts = installOpenRouter(t);

  const savedReview = await callRoute(
    "PATCH",
    "/:id/review",
    evaluation,
    reviewPayload(evaluation)
  );
  assert.equal(savedReview.statusCode, 200);
  assert.equal(evaluation.referenceAnswers.length, 0);

  const generated = await callRoute(
    "POST",
    "/:id/answer-key/suggest",
    evaluation
  );
  assert.equal(generated.statusCode, 200);
  assert.equal(generated.body.failedQuestions.length, 0);
  assert.equal(evaluation.answerKeySource, "ai");
  assert.equal(evaluation.answerKeyStatus, "ai_generated");
  assert.deepEqual(
    evaluation.referenceAnswers.map((reference) => reference.question),
    [
      "Q1. Solve 2x = 8.",
      "Q2. Explain why division by zero is undefined.",
    ]
  );
  assert.ok(prompts.some((prompt) => prompt.includes("subject")));

  const result = await callRoute("POST", "/:id/evaluate", evaluation, {
    reviewConfirmed: true,
    unansweredConfirmed: [],
  });
  assert.equal(result.statusCode, 200);
  assert.equal(evaluation.status, "evaluated");
  assert.equal(evaluation.totalAwarded, 3);
  assert.equal(evaluation.totalMaximum, 4);
  assert.equal(evaluation.evaluationDetails.length, 2);
  assert.equal(evaluation.evaluationDetails[0].marksAwarded, 2);
  assert.equal(evaluation.evaluationDetails[1].marksAwarded, 1);

  const retrieved = await callRoute("GET", "/:id", evaluation);
  assert.equal(retrieved.body.evaluation.status, "evaluated");
  assert.equal(retrieved.body.evaluation.evaluationDetails.length, 2);
  assert.equal(retrieved.body.evaluation.evaluationDetails[1].marksAwarded, 1);
});

test("answer-key generation preserves existing answers and generates only missing questions", async (t) => {
  const existingAnswer = {
    question: "Q1. Solve 2x = 8.",
    answer: "Teacher answer: x equals four.",
  };
  const evaluation = createEvaluation([existingAnswer]);
  installEvaluationStore(t, evaluation);
  const prompts = installOpenRouter(t);

  const generated = await callRoute(
    "POST",
    "/:id/answer-key/suggest",
    evaluation
  );
  assert.equal(generated.statusCode, 200);
  assert.equal(evaluation.referenceAnswers.length, 2);
  assert.equal(evaluation.referenceAnswers[0].answer, existingAnswer.answer);
  assert.equal(evaluation.referenceAnswers[1].question, "Q2. Explain why division by zero is undefined.");
  assert.equal(evaluation.answerKeyStatus, "ai_generated");
  assert.equal(
    prompts.filter((prompt) => prompt.includes("\nQuestions:\n")).length,
    1
  );
});

test("approved teacher answers evaluate directly without answer-key generation", async (t) => {
  const evaluation = createEvaluation(
    [
      {
        question: "Q1. Solve 2x = 8.",
        answer: "x = 4",
      },
      {
        question: "Q2. Explain why division by zero is undefined.",
        answer: "Division by zero has no defined quotient.",
      },
    ],
    {
      source: "teacher",
      status: "approved",
      approvedAt: new Date(),
    }
  );
  installEvaluationStore(t, evaluation);
  const prompts = installOpenRouter(t);

  const result = await callRoute("POST", "/:id/evaluate", evaluation, {
    reviewConfirmed: true,
    unansweredConfirmed: [],
  });
  assert.equal(result.statusCode, 200);
  assert.equal(evaluation.status, "evaluated");
  assert.equal(
    prompts.filter((prompt) => prompt.includes("\nQuestions:\n")).length,
    0
  );
});

test("provider failures identify a question and retry persists its answer", async (t) => {
  const evaluation = createEvaluation();
  installEvaluationStore(t, evaluation);
  let failQuestion = "Q2";
  const prompts = installOpenRouter(t, {
    getFailQuestion: () => failQuestion,
  });

  const failed = await callRoute(
    "POST",
    "/:id/answer-key/suggest",
    evaluation
  );
  assert.equal(failed.statusCode, 200);
  assert.deepEqual(
    failed.body.failedQuestions.map((item) => item.questionNumber),
    ["Q2"]
  );
  assert.equal(evaluation.referenceAnswers.length, 1);
  assert.equal(evaluation.answerKeyStatus, "pending");

  failQuestion = null;
  const retried = await callRoute(
    "POST",
    "/:id/answer-key/suggest",
    evaluation,
    { questionNumbers: ["Q2"] }
  );
  assert.equal(retried.statusCode, 200);
  assert.equal(retried.body.failedQuestions.length, 0);
  assert.equal(evaluation.referenceAnswers.length, 2);
  assert.equal(evaluation.answerKeyStatus, "ai_generated");
  assert.ok(prompts.length >= 2);
});
