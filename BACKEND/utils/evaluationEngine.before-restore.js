require("dotenv").config();

const {
  OpenRouterError,
  requestJson: requestOpenRouterJson,
} = require("./openRouterClient");
const {
  AnswerKeyValidationError,
  hasCompleteReferenceAnswers,
} = require("./answerKey");

class EvaluationInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "EvaluationInputError";
  }
}

function getStructuredOutputMaxTokens() {
  const configured = process.env.OPENROUTER_MAX_TOKENS?.trim();
  if (!configured) return 12000;
  const maxTokens = Number(configured);
  if (!Number.isInteger(maxTokens) || maxTokens < 1000 || maxTokens > 64000) {
    throw new OpenRouterError(
      "OPENROUTER_MAX_TOKENS must be an integer between 1000 and 64000.",
      500,
      "invalid_configuration"
    );
  }
  return maxTokens;
}

async function requestJson(systemPrompt, userPrompt, options = {}) {
  return requestOpenRouterJson({
    model: options.model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: options.temperature ?? 0.1,
    maxTokens: options.maxTokens ?? getStructuredOutputMaxTokens(),
    timeoutMs: options.timeoutMs ?? 90000,
  });
}

async function requestInChunks(items, batchSize, requestBatch) {
  const requestWithSplitFallback = async (batch, retryInvalidResponse = true) => {
    try {
      return await requestBatch(batch);
    } catch (error) {
      if (!(error instanceof OpenRouterError)) {
        throw error;
      }
      if (
        ["truncated_response", "invalid_answer_key"].includes(error.code) &&
        batch.length >= 2
      ) {
        const midpoint = Math.ceil(batch.length / 2);
        const firstHalf = await requestWithSplitFallback(batch.slice(0, midpoint));
        const secondHalf = await requestWithSplitFallback(batch.slice(midpoint));
        return [...firstHalf, ...secondHalf];
      }
      if (
        error.code === "invalid_answer_key" &&
        batch.length === 1 &&
        retryInvalidResponse
      ) {
        return requestWithSplitFallback(batch, false);
      }
      throw error;
    }
  };

  const results = [];
  for (let index = 0; index < items.length; index += batchSize) {
    results.push(
      ...(await requestWithSplitFallback(items.slice(index, index + batchSize)))
    );
  }
  return results;
}

const questionTypes = [
  "mcq",
  "very_short_answer",
  "short_answer",
  "long_answer",
  "numerical",
  "programming",
  "descriptive",
  "diagram_based",
];


async function extractQuestionPaper(questionPaperText) {
  const result = await requestJson(
    "Extract exam details and questions faithfully. Never invent marks, questions, or attempt rules. Return only JSON.",
    `Extract the examination paper accurately.

IMPORTANT EXAM STRUCTURE RULES:
1. Extract every question and sub-question separately.
2. Preserve section names and question numbering exactly.
3. If two or more questions are alternatives connected by "OR", assign them the SAME choiceGroupId.
4. Use a unique choiceGroupId for each independent OR group.
5. Questions that are not alternatives must have choiceGroupId as an empty string.
6. If a section says "Attempt any 3 out of 5", create an attemptRule for that section:
   {"section":"Section B","attemptAny":3,"totalQuestions":5}
7. Create attemptRules ONLY when the paper explicitly specifies an attempt-any rule.
8. Do not interpret an OR pair as an attempt-any rule.
9. For an OR pair, both alternatives must remain separate questions but share the same choiceGroupId.
10. Preserve printed marks for each alternative.
11. Never invent marks, question content, or attempt instructions.
12. If a rule or grouping is unclear, do not guess. Leave it ungrouped and let the teacher review it.

Return JSON in this structure:
{
  "examDetails": {
    "examName": "",
    "subject": "",
    "classLevel": "",
    "semester": "",
    "examType": "",
    "durationMinutes": null,
    "totalMarks": null,
    "instructions": [],
    "attemptRules": [
      {
        "section": "Section B",
        "attemptAny": 3,
        "totalQuestions": 5
      }
    ]
  },
  "questions": [
    {
      "questionNumber": "1(a)",
      "question": "...",
      "questionType": null,
      "mcqMode": null,
      "options": [],
      "maxMarks": null,
      "extractionConfidence": 0.0,
      "section": "Section A",
      "choiceGroupId": "",
      "markingNotes": []
    }
  ]
}

questionType must be one of ${questionTypes.join(", ")} or null.
Use mcq only when choices are printed.
Set mcqMode to single or multiple only when clear.
Extract options as {"label":"A","text":"..."}.
Preserve options in the question text too.
Only set marks when explicitly printed.
Set extractionConfidence between 0 and 1.
Do not solve questions or infer missing marks.

Question paper:
${questionPaperText.slice(0, 50000)}`
  );

  if (!Array.isArray(result?.questions) || !result.questions.length) {
    throw new Error("No structured questions could be extracted");
  }

  const examDetails = result.examDetails || {};

  if (
    (examDetails.examName !== undefined &&
      typeof examDetails.examName !== "string") ||
    (examDetails.subject !== undefined &&
      typeof examDetails.subject !== "string") ||
    (examDetails.classLevel !== undefined &&
      typeof examDetails.classLevel !== "string") ||
    (examDetails.semester !== undefined &&
      typeof examDetails.semester !== "string") ||
    (examDetails.examType !== undefined &&
      typeof examDetails.examType !== "string") ||
    (examDetails.durationMinutes != null &&
      (typeof examDetails.durationMinutes !== "number" ||
        !Number.isFinite(examDetails.durationMinutes) ||
        examDetails.durationMinutes <= 0)) ||
    (examDetails.totalMarks != null &&
      (typeof examDetails.totalMarks !== "number" ||
        !Number.isFinite(examDetails.totalMarks) ||
        examDetails.totalMarks <= 0)) ||
    (examDetails.instructions !== undefined &&
      (!Array.isArray(examDetails.instructions) ||
        !examDetails.instructions.every(
          (instruction) => typeof instruction === "string"
        )))
  ) {
    throw new Error("Question extraction returned invalid exam details");
  }

  const rawAttemptRules = examDetails.attemptRules ?? [];

  if (!Array.isArray(rawAttemptRules)) {
    throw new Error("Question extraction returned invalid attempt rules");
  }

  const attemptRules = rawAttemptRules.map((rule) => {
    if (
      !rule ||
      typeof rule !== "object" ||
      Array.isArray(rule) ||
      typeof rule.section !== "string" ||
      !rule.section.trim() ||
      !Number.isInteger(rule.attemptAny) ||
      !Number.isInteger(rule.totalQuestions) ||
      rule.attemptAny < 1 ||
      rule.totalQuestions < 1 ||
      rule.attemptAny > rule.totalQuestions
    ) {
      throw new Error("Question extraction returned an invalid attempt rule");
    }

    return {
      section: rule.section.trim(),
      attemptAny: rule.attemptAny,
      totalQuestions: rule.totalQuestions,
    };
  });

  const attemptRuleSections = attemptRules.map(
    (rule) => rule.section.toLowerCase()
  );

  if (new Set(attemptRuleSections).size !== attemptRuleSections.length) {
    throw new Error("Question extraction returned duplicate section attempt rules");
  }

  if (
    result.questions.some(
      (question) =>
        !question ||
        typeof question !== "object" ||
        Array.isArray(question) ||
        (question.questionNumber !== undefined &&
          typeof question.questionNumber !== "string") ||
        (question.question !== undefined &&
          typeof question.question !== "string") ||
        (question.section !== undefined &&
          typeof question.section !== "string") ||
        (question.choiceGroupId !== undefined &&
          typeof question.choiceGroupId !== "string") ||
        (question.maxMarks !== undefined &&
          question.maxMarks !== null &&
          (typeof question.maxMarks !== "number" ||
            !Number.isFinite(question.maxMarks))) ||
        (question.extractionConfidence !== undefined &&
          (typeof question.extractionConfidence !== "number" ||
            !Number.isFinite(question.extractionConfidence) ||
            question.extractionConfidence < 0 ||
            question.extractionConfidence > 1)) ||
        (question.questionType !== undefined &&
          question.questionType !== null &&
          !questionTypes.includes(question.questionType)) ||
        (question.mcqMode !== undefined &&
          question.mcqMode !== null &&
          !["single", "multiple"].includes(question.mcqMode)) ||
        (question.options !== undefined &&
          (!Array.isArray(question.options) ||
            question.options.some(
              (option) =>
                !option ||
                typeof option.label !== "string" ||
                typeof option.text !== "string"
            ))) ||
        (question.markingNotes !== undefined &&
          (!Array.isArray(question.markingNotes) ||
            !question.markingNotes.every(
              (note) => typeof note === "string"
            )))
    )
  ) {
    throw new Error("Question extraction returned invalid question data");
  }

  const questions = result.questions.map((question) => ({
    questionNumber: question.questionNumber.trim(),
    question: question.question.trim(),

    questionType: questionTypes.includes(question.questionType)
      ? question.questionType
      : null,

    mcqMode: ["single", "multiple"].includes(question.mcqMode)
      ? question.mcqMode
      : null,

    options: (question.options || [])
      .map((option) => ({
        label: option.label.trim(),
        text: option.text.trim(),
      }))
      .filter((option) => option.label && option.text),

    maxMarks:
      typeof question.maxMarks === "number"
        ? question.maxMarks
        : null,

    extractionConfidence:
      Number.isFinite(question.extractionConfidence)
        ? question.extractionConfidence
        : 0,

    section: question.section.trim(),

    choiceGroupId: (question.choiceGroupId || "").trim(),

    markingNotes: question.markingNotes || [],
  }));

  if (
    questions.some(
      (question) =>
        !question.questionNumber ||
        !question.question ||
        (question.maxMarks !== null &&
          (!Number.isFinite(question.maxMarks) ||
            question.maxMarks <= 0))
    )
  ) {
    throw new Error("Question extraction returned invalid question data");
  }

  return {
    examDetails: {
      examName: String(examDetails.examName || "").trim(),
      subject: String(examDetails.subject || "").trim(),
      classLevel: String(examDetails.classLevel || "").trim(),
      semester: String(examDetails.semester || "").trim(),
      examType: String(examDetails.examType || "").trim(),
      durationMinutes: examDetails.durationMinutes ?? null,
      totalMarks: examDetails.totalMarks ?? null,
      instructions: examDetails.instructions || [],
      attemptRules,
    },
    questions,
  };
}
