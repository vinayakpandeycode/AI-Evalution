require("dotenv").config();

const {
  OpenRouterError,
  requestJson: requestOpenRouterJson,
} = require("./openRouterClient");
const {
  AnswerKeyValidationError,
  hasCompleteReferenceAnswers,
} = require("./answerKey");
const {
  calculateAttemptableTotals,
  calculateMaximumMarks,
  normalizeQuestionChoiceGroups,
  reconcileChoiceGroupsWithAttemptRules,
  removeRedundantAlternativeAttemptRules,
} = require("./examWorkflow");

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
    "Extract exam details and questions faithfully from English, Hindi, or mixed-language papers. Never invent marks, questions, sections, or attempt rules. Return only JSON.",
    `Extract the examination paper accurately.


QUESTION PAPER STRUCTURE RULES:
1. Read the full paper, including headings, directions, mark labels, and separators. Papers may be in English, Hindi, or both. Preserve question text and labels in the original language.
2. Preserve every visible section name and question number exactly, including labels such as Q1, 1, 1(a), 1(b), 1(i), and 1(ii). Do not renumber or fabricate omitted questions or sections.
3. Extract each separately numbered prompt as one question record. Keep a parent question's subparts distinct records; do not merge their text or mistake subparts for OR alternatives.
4. Assign the same non-empty choiceGroupId only to prompts that are mutually exclusive alternatives, as indicated by OR, OR alternatively, either/or, अथवा, या, or equivalent wording in the paper. Do not infer alternatives from numbering alone.
5. Give each separate OR group a distinct choiceGroupId. When a numbered parent has multiple subparts and the instruction says to attempt only one part, group only those alternative subparts under that parent.
6. Use attemptGroupId only when printed instructions explicitly make multiple compulsory subparts one selectable parent question (for example, all parts of an attempted parent must be answered). Give those required parts the same attemptGroupId. Leave attemptGroupId empty for independently attemptable prompts. Do not use choiceGroupId for compulsory parts.
7. Do not create a section-level attemptRule for a per-question direction such as "attempt any one part" / "किसी एक भाग". This means choosing one alternative within each affected parent question.
8. For a section-level direction such as "attempt any 3 of the following" / "किन्हीं 3 प्रश्नों के उत्तर दीजिए", set attemptAny to 3 and totalQuestions to the number of independently selectable groups in that section. Count each separately numbered subpart independently unless printed instructions explicitly require a parent and its subparts to be attempted together. Count an OR group once, not once per alternative.
9. Recognize compulsory directions ("all questions compulsory", "सभी प्रश्न अनिवार्य") and do not create an attemptRule for them.
10. Create attemptRules only when an explicit instruction selects a subset of questions. Do not infer an instruction from the paper's maximum marks.
11. Preserve printed marks for every separately extracted question and alternative exactly when legible. Put them in both printedMarks and maxMarks. Use null for both when marks are not explicitly visible; never estimate or redistribute marks.
12. Questions that are not alternatives must have choiceGroupId as an empty string. Questions that are not explicitly bundled compulsory parts must have attemptGroupId as an empty string.
13. If grouping, numbering, or marks are genuinely unclear, preserve the visible text and leave the uncertain field empty/null rather than guessing. Add a concise explanation naming the affected question(s) to examDetails.reviewNotes so a teacher can resolve it.

Example for a section selecting three of five independent groups:
   {"section":"Section B","attemptAny":3,"totalQuestions":5}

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
    "reviewNotes": [],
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
      "printedMarks": null,
      "extractionConfidence": 0.0,
      "section": "Section A",
      "choiceGroupId": "",
      "attemptGroupId": "",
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
    typeof examDetails !== "object" ||
    Array.isArray(examDetails) ||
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
        ))) ||
    (examDetails.reviewNotes !== undefined &&
      (!Array.isArray(examDetails.reviewNotes) ||
        !examDetails.reviewNotes.every((note) => typeof note === "string")))
  ) {
    throw new Error("Question extraction returned invalid exam details");
  }

  const rawAttemptRules = examDetails.attemptRules ?? [];

  if (!Array.isArray(rawAttemptRules)) {
    throw new Error("Question extraction returned invalid attempt rules");
  }

  const attemptRulesBySection = new Map();

  for (const rule of rawAttemptRules) {
    if (
      !rule ||
      typeof rule !== "object" ||
      Array.isArray(rule) ||
      typeof rule.section !== "string" ||
      !rule.section.trim() ||
      !Number.isInteger(rule.attemptAny) ||
      !Number.isInteger(rule.totalQuestions) ||
      rule.attemptAny < 1 ||
      rule.totalQuestions < 1
    ) {
      throw new Error("Question extraction returned an invalid attempt rule");
    }

    const section = rule.section.trim();
    const normalizedSection = section
      .toLowerCase()
      .replace(/^section\s+/, "");
    const normalizedRule = {
      section,
      attemptAny: rule.attemptAny,
      totalQuestions: rule.totalQuestions,
    };

    const existingRule = attemptRulesBySection.get(normalizedSection);

    if (existingRule) {
      if (existingRule.attemptAny !== normalizedRule.attemptAny) {
        throw new Error(
          `Question extraction returned conflicting attempt rules for section ${normalizedRule.section}`
        );
      }

      continue;
    }

    attemptRulesBySection.set(normalizedSection, normalizedRule);
  }

  const attemptRules = [...attemptRulesBySection.values()];


  if (
    result.questions.some(
      (question) =>
        !question ||
        typeof question !== "object" ||
        Array.isArray(question) ||
        typeof question.questionNumber !== "string" ||
        !question.questionNumber.trim() ||
        typeof question.question !== "string" ||
        !question.question.trim() ||
        (question.section !== undefined &&
          typeof question.section !== "string") ||
        (question.choiceGroupId !== undefined &&
          typeof question.choiceGroupId !== "string") ||
        (question.attemptGroupId !== undefined &&
          typeof question.attemptGroupId !== "string") ||
        [question.maxMarks, question.printedMarks].some(
          (marks) =>
            marks !== undefined &&
            marks !== null &&
            (typeof marks !== "number" ||
              !Number.isFinite(marks) ||
              marks <= 0)
        ) ||
        (question.maxMarks != null &&
          question.printedMarks != null &&
          Math.abs(question.maxMarks - question.printedMarks) > 0.01) ||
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

  let questions = normalizeQuestionChoiceGroups(
    result.questions.map((question) => ({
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

      maxMarks: question.printedMarks ?? question.maxMarks ?? null,

      printedMarks: question.printedMarks ?? question.maxMarks ?? null,

      extractionConfidence:
        Number.isFinite(question.extractionConfidence)
          ? question.extractionConfidence
          : 0,

      section:
        typeof question.section === "string" ? question.section.trim() : "",

      choiceGroupId: (question.choiceGroupId || "").trim(),

      attemptGroupId: (question.attemptGroupId || "").trim(),

      markingNotes: question.markingNotes || [],
    }))
  );
  const reconciled = reconcileChoiceGroupsWithAttemptRules(
    questions,
    attemptRules
  );
  questions = reconciled.questions;
  const reviewNotes = [
    ...(examDetails.reviewNotes || []),
    ...reconciled.reviewNotes,
  ];
  const validatedAttemptRules = removeRedundantAlternativeAttemptRules(
    questions,
    attemptRules
  );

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
      reviewNotes,
      attemptRules: validatedAttemptRules,
    },
    questions,
  };
}

async function extractQuestions(questionPaperText) {
  return (await extractQuestionPaper(questionPaperText)).questions;
}

async function extractStudentAnswers(answerSheetText) {
  const result = await requestJson(
    "Transcribe and segment student answers. Do not solve or correct them. Return only JSON.",
    `Split this OCR transcript into student answers. Preserve the student's wording and question numbering.
Return JSON: {"answers":[{"questionNumber":"","answer":"...","pageNumber":1,"confidence":0.0}]}.
Use an empty questionNumber when no label is clearly present. confidence must be 0..1 and reflect transcription certainty. Never invent missing answer text.
Transcript:
${answerSheetText.slice(0, 50000)}`
  );

  if (!Array.isArray(result.answers)) {
    throw new Error("Student answer extraction returned an invalid format");
  }
  if (
    result.answers.some(
      (answer) =>
        !answer ||
        typeof answer !== "object" ||
        Array.isArray(answer) ||
        typeof answer.answer !== "string" ||
        (answer.questionNumber !== undefined &&
          typeof answer.questionNumber !== "string") ||
        !Number.isInteger(answer.pageNumber) ||
        typeof answer.confidence !== "number"
    )
  ) {
    throw new Error("Student answer extraction returned an invalid format");
  }

  const answers = result.answers
    .map((answer) => {
      const pageNumber = answer.pageNumber;
      const confidence = answer.confidence;

      if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        throw new Error("Student answer extraction returned an invalid page number");
      }
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        throw new Error("Student answer extraction returned invalid confidence");
      }

      return {
        questionNumber: String(answer.questionNumber || "").trim(),
        answer: String(answer.answer || "").trim(),
        pageNumber,
        pageNumbers: [pageNumber],
        confidence,
      };
    })
    .filter((answer) => answer.answer || answer.questionNumber);
  return mergeContinuedAnswers(answers);
}

async function suggestReferenceAnswers(questions, examContext = {}) {
  if (!Array.isArray(questions) || !questions.length) {
    throw new Error(
      "Extract questions before requesting an answer-key suggestion."
    );
  }

  return requestInChunks(
    questions,
    questions.length,
    async (batch) => {
      const result = await requestJson(
        "Act as a subject expert and examiner. Independently solve each supplied question using subject knowledge. Do not use student work or invent question text or marks. If a question is ambiguous or cannot be solved confidently, state the uncertainty. Return only JSON.",
        `Independently solve the following exam questions. Use the supplied subject, class, exam, and instruction context to interpret the question accurately. Provide an accurate, detailed, question-specific model answer and marking rubric; do not reuse generic answers across questions. Use formulas, substitutions, calculations, units, and final result for numerical questions; algorithm, logic, syntax, and expected output for programming; key concepts and depth for theory; and criteria for derivations, equations, tables, or diagrams. For MCQs identify the correct option and briefly explain why. Accept equivalent valid methods.

Return JSON: {"answers":[{"questionNumber":"1(a)","answer":"...","rationale":"","confidence":0.0,"rubric":[{"criterion":"...","availableMarks":1}]}]}.

Return exactly one answer per question in the same order. The answer must be non-empty. For an MCQ, answer must be only the correct option label(s); put the explanation in rationale. For other types, provide a complete model answer and use rationale only for additional examiner notes. Confidence must be numeric 0..1. Rubric criteria must be specific and their availableMarks must sum exactly to the printed maximum marks; if maximum marks are not known, use null for availableMarks. Do not include student answers.

Exam context:
${JSON.stringify({
  subject: examContext.subject || "",
  classLevel: examContext.classLevel || "",
  examName: examContext.examName || "",
  examType: examContext.examType || "",
  instructions: examContext.instructions || [],
  questionPaperContext: (examContext.questionPaperContext || "").slice(0, 30000),
})}

Questions:
${JSON.stringify(
          batch.map((question) => ({
            questionNumber: question.questionNumber,
            question: question.question,
            questionType: question.questionType,
            mcqMode: question.mcqMode,
            options: question.options || [],
            maxMarks: question.maxMarks,
            markingNotes: question.markingNotes || [],
          }))
        )}`
      );

      const normalizedResult =
        batch.length === 1 &&
        result &&
        !Array.isArray(result.answers) &&
        typeof result.questionNumber === "string"
          ? { answers: [result] }
          : result;

      return validateReferenceAnswerResult(normalizedResult, batch);
    }
  );
}
function validateReferenceAnswerResult(result, questions) {
  if (
    !result ||
    !Array.isArray(result.answers) ||
    result.answers.length !== questions.length
  ) {
    throw new OpenRouterError(
      "OpenRouter did not return one suggested answer per question.",
      502,
      "invalid_answer_key"
    );
  }

  return questions.map((question, index) => {
    const suggested = result.answers[index];
    if (
      !suggested ||
      typeof suggested.questionNumber !== "string" ||
      normalizeQuestionNumber(suggested.questionNumber) !==
        normalizeQuestionNumber(question.questionNumber) ||
      typeof suggested.answer !== "string" ||
      !suggested.answer.trim() ||
      (suggested.rationale !== undefined &&
        typeof suggested.rationale !== "string") ||
      typeof suggested.confidence !== "number" ||
      !Number.isFinite(suggested.confidence) ||
      suggested.confidence < 0 ||
      suggested.confidence > 1 ||
      !Array.isArray(suggested.rubric) ||
      !suggested.rubric.length ||
      suggested.rubric.some(
        (criterion) =>
          !criterion ||
          typeof criterion.criterion !== "string" ||
          !criterion.criterion.trim() ||
          (criterion.availableMarks !== null &&
            (!Number.isFinite(criterion.availableMarks) ||
              criterion.availableMarks < 0))
      )
    ) {
      throw new OpenRouterError(
        `OpenRouter returned an invalid answer-key suggestion for question ${question.questionNumber}.`,
        502,
        "invalid_answer_key"
      );
    }

    if (question.questionType === "mcq") {
      const optionLabels = new Set(
        (question.options || []).map((option) =>
          String(option.label || "").trim().toUpperCase()
        )
      );
      const selections = suggested.answer
        .trim()
        .toUpperCase()
        .split(/\s*(?:,|;|\band\b)\s*/i);
      if (
        !["single", "multiple"].includes(question.mcqMode) ||
        optionLabels.size < 2 ||
        selections.some((selection) => !optionLabels.has(selection)) ||
        new Set(selections).size !== selections.length ||
        (question.mcqMode === "single" && selections.length !== 1)
      ) {
        throw new OpenRouterError(
          `OpenRouter returned an invalid MCQ option for question ${question.questionNumber}.`,
          502,
          "invalid_answer_key"
        );
      }
    }

    const rubric = suggested.rubric.map((criterion) => ({
      criterion: criterion.criterion.trim(),
      availableMarks: criterion.availableMarks,
    }));
    if (
      Number.isFinite(question.maxMarks) &&
      Math.abs(
        rubric.reduce((total, criterion) => total + Number(criterion.availableMarks), 0) -
          question.maxMarks
      ) > 0.01
    ) {
      throw new OpenRouterError(
        `OpenRouter returned a rubric that does not match the maximum marks for question ${question.questionNumber}.`,
        502,
        "invalid_answer_key"
      );
    }

    return {
      question: `${question.questionNumber}. ${question.question}`,
      answer: suggested.answer.trim(),
      rationale: suggested.rationale?.trim() || "",
      confidence: suggested.confidence,
      rubric,
    };
  });
}

function normalizeQuestionNumber(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/^question\s*/i, "")
    .replace(/^q\s*/i, "")
    .replace(/[^a-z0-9]/g, "");
}

function mergeContinuedAnswers(answers) {
  const merged = [];
  for (const answer of answers) {
    const key = normalizeQuestionNumber(answer.questionNumber);
    const previous = merged[merged.length - 1];
    const previousKey = normalizeQuestionNumber(previous?.questionNumber);
    if (
      key &&
      key === previousKey &&
      answer.pageNumber > previous.pageNumber &&
      answer.pageNumber <= Math.max(...previous.pageNumbers) + 1
    ) {
      previous.answer = `${previous.answer}\n${answer.answer}`.trim();
      previous.pageNumbers = [
        ...new Set([...previous.pageNumbers, ...answer.pageNumbers]),
      ];
      previous.confidence = Math.min(previous.confidence, answer.confidence);
    } else {
      merged.push({ ...answer, pageNumbers: answer.pageNumbers || [answer.pageNumber] });
    }
  }
  return merged;
}

function matchAnswers(questions, answers) {
  const unused = new Set(answers.map((_, index) => index));

  return questions.map((question) => {
    const key = normalizeQuestionNumber(question.questionNumber);
    if (!key) {
      return {
        answerIndex: null,
        matchConfidence: 0,
        status: "unmatched",
        requiresReview: true,
      };
    }

    const exactMatches = answers
      .map((answer, index) => ({ answer, index }))
      .filter(
        ({ answer, index }) =>
          unused.has(index) &&
          normalizeQuestionNumber(answer.questionNumber) === key
      );

    if (exactMatches.length === 1) {
      unused.delete(exactMatches[0].index);
      return {
        answerIndex: exactMatches[0].index,
        matchConfidence: 0.98,
        status: "matched",
        requiresReview: false,
      };
    }

    const candidates = answers
      .map((answer, index) => ({ answer, index }))
      .filter(({ answer, index }) => unused.has(index) && answer.answer)
      .map(({ answer, index }) => {
        const answerKey = normalizeQuestionNumber(answer.questionNumber);
        if (answerKey && (answerKey.includes(key) || key.includes(answerKey))) {
          return { index, confidence: 0.65 };
        }

        const questionTerms = new Set(
          String(question.question)
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((term) => term.length > 4)
        );
        const answerTerms = new Set(
          String(answer.answer)
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((term) => term.length > 4)
        );
        if (!questionTerms.size || !answerTerms.size) {
          return { index, confidence: 0 };
        }

        let overlap = 0;
        questionTerms.forEach((term) => {
          if (answerTerms.has(term)) overlap += 1;
        });
        const similarity =
          overlap / Math.max(questionTerms.size, answerTerms.size);
        return {
          index,
          confidence: similarity >= 0.2 ? similarity : 0,
        };
      })
      .filter((candidate) => candidate.confidence >= 0.55)
      .sort((left, right) => right.confidence - left.confidence);

    if (candidates.length === 1) {
      unused.delete(candidates[0].index);
      return {
        answerIndex: candidates[0].index,
        matchConfidence: candidates[0].confidence,
        status: "low_confidence",
        requiresReview: true,
      };
    }

    return {
      answerIndex: null,
      matchConfidence: 0,
      status: "unmatched",
      requiresReview: true,
    };
  });
}

function validateSemanticMatchResult(result, questionIndexes, answerIndexes) {
  if (!Array.isArray(result?.matches) || result.matches.length !== questionIndexes.length) {
    throw new OpenRouterError(
      "OpenRouter returned an incomplete answer-matching result.",
      502,
      "invalid_answer_matches"
    );
  }

  const seenQuestions = new Set();
  const seenAnswers = new Set();
  return result.matches.map((match) => {
    if (
      !match ||
      !Number.isInteger(match.questionIndex) ||
      !questionIndexes.includes(match.questionIndex) ||
      seenQuestions.has(match.questionIndex) ||
      !Number.isFinite(match.confidence) ||
      match.confidence < 0 ||
      match.confidence > 1 ||
      (match.answerIndex !== null &&
        (!Number.isInteger(match.answerIndex) ||
          !answerIndexes.includes(match.answerIndex) ||
          seenAnswers.has(match.answerIndex)))
    ) {
      throw new OpenRouterError(
        "OpenRouter returned an invalid or duplicate answer match.",
        502,
        "invalid_answer_matches"
      );
    }

    seenQuestions.add(match.questionIndex);
    if (match.answerIndex !== null) seenAnswers.add(match.answerIndex);
    return {
      questionIndex: match.questionIndex,
      answerIndex: match.answerIndex,
      confidence: match.confidence,
    };
  });
}

async function matchAnswersWithAI(questions, answers) {
  const matches = matchAnswers(questions, answers);
  const questionIndexes = matches
    .map((match, index) => match.matchConfidence < 0.95 ? index : null)
    .filter(Number.isInteger);
  if (!questionIndexes.length) return matches;

  const lockedAnswerIndexes = new Set(
    matches
      .map((match, index) =>
        match.matchConfidence >= 0.95 ? match.answerIndex : null
      )
      .filter(Number.isInteger)
  );
  const answerIndexes = answers
    .map((_, index) => index)
    .filter((index) => !lockedAnswerIndexes.has(index));
  if (!answerIndexes.length) return matches;

  const result = await requestJson(
    "Match student answer segments to questions using semantic meaning and context. Never invent answer content. Return only JSON.",
    `Match each listed question to at most one answer segment. Use semantics, sub-question context, and answer content, not numbering alone. If a match is uncertain or no answer exists, return answerIndex null and a low confidence. Do not reuse answer segments.
Return JSON: {"matches":[{"questionIndex":0,"answerIndex":0,"confidence":0.0}]}.
Return one match for every listed questionIndex exactly once. Indexes refer to the supplied original lists.
Questions: ${JSON.stringify(questionIndexes.map((questionIndex) => ({
      questionIndex,
      questionNumber: questions[questionIndex].questionNumber,
      question: questions[questionIndex].question,
      type: questions[questionIndex].questionType,
    })))}
Answers: ${JSON.stringify(answerIndexes.map((answerIndex) => ({
      answerIndex,
      questionNumber: answers[answerIndex].questionNumber,
      answer: answers[answerIndex].answer,
      pages: answers[answerIndex].pageNumbers || [answers[answerIndex].pageNumber],
    })))}`
  );
  const proposals = validateSemanticMatchResult(
    result,
    questionIndexes,
    answerIndexes
  );
  proposals.forEach((proposal) => {
    if (proposal.confidence < 0.75) return;
    matches[proposal.questionIndex] = {
      answerIndex: proposal.answerIndex,
      matchConfidence: proposal.confidence,
      status:
        proposal.answerIndex === null
          ? "unmatched"
          : proposal.confidence >= 0.95
            ? "matched"
            : "low_confidence",
      requiresReview:
        proposal.answerIndex === null || proposal.confidence < 0.95,
    };
  });
  return matches;
}

function validateEvaluationResult(result, questions) {
  if (
    !Array.isArray(result?.evaluations) ||
    result.evaluations.length !== questions.length
  ) {
    throw new Error("AI evaluation did not return one result per question");
  }

  return result.evaluations.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(
        `AI returned an invalid evaluation for question ${questions[index].questionNumber}`
      );
    }
    const maxMarks = questions[index].maxMarks;
    const marksAwarded = item.marksAwarded;

    if (
      !Number.isFinite(maxMarks) ||
      typeof item.marksAwarded !== "number" ||
      !Number.isFinite(marksAwarded) ||
      marksAwarded < 0 ||
      marksAwarded > maxMarks
    ) {
      throw new Error(
        `AI returned invalid marks for question ${questions[index].questionNumber}`
      );
    }

    const rubricBreakdown = Array.isArray(item.rubricBreakdown)
      ? item.rubricBreakdown
      : [];
    if (!rubricBreakdown.length) {
      throw new Error(
        `AI omitted the marking breakdown for question ${questions[index].questionNumber}`
      );
    }

    const rubricTotal = rubricBreakdown.reduce((total, criterion) => {
      if (
        !criterion ||
        typeof criterion.criterion !== "string" ||
        !criterion.criterion.trim()
      ) {
        throw new Error(
          `AI returned an invalid rubric criterion for question ${questions[index].questionNumber}`
        );
      }
      const availableMarks = criterion.availableMarks;
      const awardedMarks = criterion.awardedMarks;

      if (
        typeof availableMarks !== "number" ||
        typeof awardedMarks !== "number" ||
        !Number.isFinite(availableMarks) ||
        !Number.isFinite(awardedMarks) ||
        availableMarks < 0 ||
        awardedMarks < 0 ||
        awardedMarks > availableMarks
      ) {
        throw new Error(
          `AI returned an invalid rubric criterion for question ${questions[index].questionNumber}`
        );
      }

      return total + awardedMarks;
    }, 0);
    const availableTotal = rubricBreakdown.reduce(
      (total, criterion) => total + Number(criterion.availableMarks),
      0
    );

    if (
      Math.abs(availableTotal - maxMarks) > 0.01 ||
      rubricTotal > maxMarks ||
      Math.abs(rubricTotal - marksAwarded) > 0.01
    ) {
      throw new Error(
        `AI marks do not reconcile with the rubric for question ${questions[index].questionNumber}`
      );
    }

    if (
      !Array.isArray(item.correctConcepts) ||
      !Array.isArray(item.missingConcepts) ||
      !Array.isArray(item.mistakes) ||
      !Array.isArray(item.improvementSuggestions) ||
      item.improvementSuggestions.some(
        (suggestion) => typeof suggestion !== "string"
      ) ||
      !Array.isArray(item.annotations) ||
      typeof item.idealAnswer !== "string" ||
      !item.idealAnswer.trim() ||
      typeof item.explanation !== "string" ||
      !item.explanation.trim() ||
      typeof item.confidence !== "number" ||
      !Number.isFinite(item.confidence) ||
      item.confidence < 0 ||
      item.confidence > 1
    ) {
      throw new Error(
        `AI returned incomplete feedback for question ${questions[index].questionNumber}`
      );
    }

    const mistakes = item.mistakes;
    const marksDeducted = mistakes.reduce((total, mistake) => {
      const deduction = mistake?.marksDeducted;
      if (
        !mistake ||
        typeof mistake !== "object" ||
        typeof mistake.category !== "string" ||
        typeof mistake.whatIsWrong !== "string" ||
        typeof deduction !== "number" ||
        !Number.isFinite(deduction) ||
        deduction < 0
      ) {
        throw new Error(
          `AI returned an invalid deduction for question ${questions[index].questionNumber}`
        );
      }
      return total + deduction;
    }, 0);

    if (
      item.annotations.some(
        (annotation) =>
          !annotation ||
          typeof annotation !== "object" ||
          !["tick", "cross", "underline", "highlight", "comment"].includes(
            annotation.type
          ) ||
          (typeof annotation.text !== "string" &&
            typeof annotation.explanation !== "string")
      )
    ) {
      throw new Error(
        `AI returned an invalid annotation for question ${questions[index].questionNumber}`
      );
    }

    if (marksDeducted > maxMarks - marksAwarded + 0.01) {
      throw new Error(
        `AI deductions exceed the lost marks for question ${questions[index].questionNumber}`
      );
    }

    return {
      questionNumber: questions[index].questionNumber,
      marksAwarded,
      correctness: correctnessFromMarks(marksAwarded, maxMarks),
      rubricBreakdown,
      correctConcepts: item.correctConcepts.map((concept) => {
        if (typeof concept !== "string") {
          throw new Error("AI returned an invalid correct concept.");
        }
        return concept;
      }),
      missingConcepts: item.missingConcepts.map((concept) => {
        if (typeof concept !== "string") {
          throw new Error("AI returned an invalid missing concept.");
        }
        return concept;
      }),
      mistakes,
      idealAnswer: item.idealAnswer,
      explanation: item.explanation,
      improvementSuggestions: item.improvementSuggestions,
      confidence: item.confidence,
      annotations: item.annotations.map((annotation) => {
        return {
          type: annotation.type,
          pageNumber: Number.isInteger(Number(annotation.pageNumber))
            ? Math.max(1, Number(annotation.pageNumber))
            : null,
          text: annotation.text || "",
          explanation: annotation.explanation || "",
          location: "page",
        };
      }),
    };
  });
}

function normalizeMcqText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s.,;:!?]+/g, " ")
    .trim();
}

function extractMcqOptions(questionText, explicitOptions = []) {
  const options = new Map();
  explicitOptions.forEach((option) => {
    const label = String(option.label || "").trim().toUpperCase();
    const text = normalizeMcqText(option.text);
    if (/^[A-H]$/.test(label) && text) options.set(label, text);
  });
  const optionPattern =
    /(?:^|\s)(?:\(([A-H])\)|([A-H])[.)])\s*([\s\S]*?)(?=\s+(?:\([A-H]\)|[A-H][.)])\s*|$)/gi;
  for (const match of String(questionText || "").matchAll(optionPattern)) {
    const label = (match[1] || match[2]).toUpperCase();
    const text = normalizeMcqText(match[3]);
    if (text && !options.has(label)) options.set(label, text);
  }
  return options;
}

function normalizeMcqSelection(value, options, mode) {
  if (mode !== "multiple") return normalizeMcqAnswer(value, options);

  const selections = String(value || "")
    .split(/\s*(?:,|;|\band\b)\s*/i)
    .map((selection) => normalizeMcqAnswer(selection, options))
    .filter(Boolean);
  if (!selections.length) return "";
  return [...new Set(selections)].sort().join("|");
}

function normalizeMcqAnswer(value, options) {
  const answer = String(value || "").trim();
  if (!answer) return "";

  const labelPhrase = answer.match(
    /^(?:the\s+)?(?:correct\s+)?(?:option|answer|choice)\s+([A-H])\b/i
  );
  if (labelPhrase) return `choice:${labelPhrase[1].toUpperCase()}`;

  const labeledAnswer = answer.match(
    /^(?:(?:option|answer|choice)\s*)?\(?([A-H])\)?(?:[.)\-:]\s*(.*))?$/i
  );
  if (labeledAnswer) {
    const label = labeledAnswer[1].toUpperCase();
    const remainder = normalizeMcqText(labeledAnswer[2]);
    if (!remainder || !options.has(label) || options.get(label) === remainder) {
      return `choice:${label}`;
    }
    return `text:${remainder}`;
  }

  const normalized = normalizeMcqText(answer);
  for (const [label, optionText] of options) {
    if (optionText === normalized) return `choice:${label}`;
  }
  return `text:${normalized}`;
}

function gradeMcqQuestion(question, studentAnswer, referenceAnswer) {
  const options = extractMcqOptions(question.question, question.options);
  const normalizedStudentAnswer = normalizeMcqSelection(
    studentAnswer,
    options,
    question.mcqMode
  );
  const normalizedReferenceAnswer = normalizeMcqSelection(
    referenceAnswer.answer,
    options,
    question.mcqMode
  );
  const isCorrect =
    Boolean(normalizedStudentAnswer) &&
    normalizedStudentAnswer === normalizedReferenceAnswer;
  const marksAwarded = isCorrect ? question.maxMarks : 0;
  const missingConcepts = isCorrect
    ? []
    : [`Correct option: ${referenceAnswer.answer}`];

  return {
    questionNumber: question.questionNumber,
    marksAwarded,
    correctness: isCorrect ? "correct" : "incorrect",
    rubricBreakdown: [
      {
        criterion: "Correct option",
        availableMarks: question.maxMarks,
        awardedMarks: marksAwarded,
      },
    ],
    correctConcepts: isCorrect ? ["Selected the correct option."] : [],
    missingConcepts,
    mistakes: isCorrect
      ? []
      : [
          {
            category: "Incorrect MCQ selection",
            studentStatement: studentAnswer || "No answer provided.",
            whatIsWrong: "The selected option does not match the approved answer.",
            correctExplanation: `Approved answer: ${referenceAnswer.answer}`,
            marksDeducted: question.maxMarks,
            improvement: "Review the question and the approved answer key.",
          },
        ],
    idealAnswer: referenceAnswer.rationale
      ? `${referenceAnswer.answer}\n\nExplanation: ${referenceAnswer.rationale}`
      : referenceAnswer.answer,
    explanation: isCorrect
      ? "The selected option matches the approved answer."
      : "The selected option does not match the approved answer.",
    improvementSuggestions: isCorrect
      ? []
      : ["Review the question and the approved answer key."],
    confidence: 1,
    annotations: [],
  };
}

function correctnessFromMarks(marksAwarded, maxMarks) {
  if (marksAwarded >= maxMarks - 0.01) return "correct";
  return marksAwarded === 0 ? "incorrect" : "partially_correct";
}

function validateProposedMarkDistribution(
  result,
  questions,
  maximumMarks,
  attemptRules = []
) {
  if (
    !Array.isArray(questions) ||
    !Array.isArray(result?.allocations) ||
    result.allocations.length !== questions.length
  ) {
    throw new Error(
      "AI must return a mark allocation for every extracted question."
    );
  }
  if (!Number.isFinite(maximumMarks) || maximumMarks <= 0) {
    throw new Error("Maximum marks must be a positive finite number.");
  }

  const allocations = result.allocations.map((allocation, index) => {
    if (
      !allocation ||
      typeof allocation.questionNumber !== "string" ||
      allocation.questionNumber.trim() !== questions[index].questionNumber
    ) {
      throw new Error(
        "AI mark allocations must match the extracted question order."
      );
    }
    if (
      typeof allocation.maxMarks !== "number" ||
      !Number.isFinite(allocation.maxMarks) ||
      allocation.maxMarks <= 0
    ) {
      throw new Error(
        `AI must assign positive finite marks to question ${questions[index].questionNumber}.`
      );
    }
    const printedMarks =
      questions[index].printedMarks ?? questions[index].maxMarks;
    if (
      Number.isFinite(printedMarks) &&
      Math.abs(allocation.maxMarks - printedMarks) > 0.01
    ) {
      throw new Error(
        `AI must preserve the printed marks for question ${questions[index].questionNumber}.`
      );
    }
    return allocation.maxMarks;
  });

  const distribution = calculateMaximumMarks(
    questions.map((question, index) => ({
      ...question,
      maxMarks: allocations[index],
    })),
    attemptRules
  );
  if (
    !distribution.complete ||
    Math.abs(distribution.total - maximumMarks) > 0.01
  ) {
    throw new Error(
      `AI mark allocations total ${distribution.total} and do not add up to the configured maximum of ${maximumMarks}.`
    );
  }

  return allocations;
}

async function proposeMarkDistribution(questions, maximumMarks, attemptRules = []) {
  const result = await requestJson(
    "You are an examiner proposing a fair mark distribution. Use the printed marks when available and do not invent or alter question content. Return only JSON.",
    `Propose a positive maximum-mark allocation for every question below. Preserve each questionNumber exactly and return allocations in the same order. After counting only one alternative for each choiceGroupId and applying these attempt rules, the maximum must equal ${maximumMarks}: ${JSON.stringify(attemptRules)}. Alternatives with the same choiceGroupId must receive equal marks.
Return JSON: {"allocations":[{"questionNumber":"1(a)","maxMarks":2}]}.
Questions:
${JSON.stringify(
      questions.map((question) => ({
        questionNumber: question.questionNumber,
        question: question.question,
        section: question.section,
        choiceGroupId: question.choiceGroupId || "",
        attemptGroupId: question.attemptGroupId || "",
        printedMarks: question.printedMarks ?? question.maxMarks,
      }))
    )}`
  );

  try {
    return validateProposedMarkDistribution(
      result,
      questions,
      maximumMarks,
      attemptRules
    );
  } catch (error) {
    throw new OpenRouterError(
      `OpenRouter returned an invalid proposed mark distribution: ${error.message}`,
      502,
      "invalid_answer_key"
    );
  }
}

function isReliableForAutomaticEvaluation(questions, answers, referenceAnswers) {
  if (!Array.isArray(questions) || !questions.length || !Array.isArray(answers)) {
    return false;
  }

  return questions.every((question, index) => {
    const answerIndex = question.answerIndex;
    const answer = Number.isInteger(answerIndex) ? answers[answerIndex] : null;
    const reference = referenceAnswers?.[index];
    return (
      questionTypes.includes(question.questionType) &&
      typeof question.question === "string" &&
      question.question.trim().length > 0 &&
      Number.isFinite(question.maxMarks) &&
      question.maxMarks > 0 &&
      Number.isFinite(question.extractionConfidence) &&
      question.extractionConfidence >= 0.95 &&
      answer &&
      typeof answer.answer === "string" &&
      Number.isFinite(answer.confidence) &&
      answer.confidence >= 0.98 &&
      Number.isFinite(question.matchConfidence) &&
      question.matchConfidence >= 0.95 &&
      (!referenceAnswers ||
        (typeof reference?.answer === "string" &&
          reference.answer.trim() &&
          Number.isFinite(reference.confidence) &&
          reference.confidence >= 0.8)) &&
      (question.questionType !== "mcq" ||
        (["single", "multiple"].includes(question.mcqMode) &&
          Array.isArray(question.options) &&
          question.options.length >= 2))
    );
  });
}

async function evaluateQuestions(
  questions,
  answers,
  referenceAnswers,
  difficulty,
  attemptRules = []
) {
  if (
    questions.some(
      (question) =>
        !questionTypes.includes(question.questionType)
    )
  ) {
    throw new EvaluationInputError(
      "Choose a question type for every question before grading."
    );
  }
  if (
    questions.some(
      (question) =>
        question.questionType === "mcq" &&
        !["single", "multiple"].includes(question.mcqMode)
    )
  ) {
    throw new EvaluationInputError(
      "Choose single-correct or multiple-correct mode for every MCQ."
    );
  }
  if (!hasCompleteReferenceAnswers(questions, referenceAnswers)) {
    throw new AnswerKeyValidationError(
      "Evaluation requires an approved non-empty reference answer for every question."
    );
  }

  const joined = questions.map((question, index) => {
    const answer =
      Number.isInteger(question.answerIndex) &&
      answers[question.answerIndex]
        ? answers[question.answerIndex].answer
        : "";
    const referenceAnswer = referenceAnswers[index];
    return {
      questionNumber: question.questionNumber,
      question: question.question,
      questionType: question.questionType,
      mcqMode: question.mcqMode,
      options: question.options || [],
      maxMarks: question.maxMarks,
      approvedReferenceAnswer: referenceAnswer.rationale
        ? `${referenceAnswer.answer}\n\nExplanation: ${referenceAnswer.rationale}`
        : referenceAnswer.answer,
      referenceRubric: referenceAnswer.rubric || [],
      studentAnswer: answer,
      markingNotes: question.markingNotes || [],
    };
  });

  const evaluations = new Array(questions.length);
  const aiQuestionIndexes = [];
  questions.forEach((question, index) => {
    if (!joined[index].studentAnswer.trim()) {
      const rubric = joined[index].referenceRubric.length
        ? joined[index].referenceRubric.map((criterion) => ({
            criterion: criterion.criterion,
            availableMarks: criterion.availableMarks ?? 0,
            awardedMarks: 0,
          }))
        : [{
            criterion: "No answer provided",
            availableMarks: question.maxMarks,
            awardedMarks: 0,
          }];
      evaluations[index] = {
        questionNumber: question.questionNumber,
        marksAwarded: 0,
        correctness: "incorrect",
        rubricBreakdown: rubric,
        correctConcepts: [],
        missingConcepts: ["No answer was provided."],
        mistakes: [],
        idealAnswer: referenceAnswers[index].answer,
        explanation: "No answer was provided; no marks were awarded.",
        improvementSuggestions: ["Attempt every question and show your reasoning."],
        confidence: 1,
        annotations: [],
      };
    } else if (question.questionType === "mcq") {
      evaluations[index] = gradeMcqQuestion(
        question,
        joined[index].studentAnswer,
        referenceAnswers[index]
      );
    } else {
      aiQuestionIndexes.push(index);
    }
  });

  if (aiQuestionIndexes.length) {
    const aiQuestionItems = aiQuestionIndexes.map((questionIndex) => ({
      questionIndex,
      question: questions[questionIndex],
      joined: joined[questionIndex],
    }));
    const indexedEvaluations = await requestInChunks(
      aiQuestionItems,
      aiQuestionItems.length,
      async (batch) => {
        const result = await requestJson(
          "You are a fair examiner. The teacher-approved reference answer is the grading authority. Award partial marks using the stated maximum marks and question-specific rubric. Accept equivalent wording and sound alternative methods. Do not reward unsupported claims or keyword overlap alone. Return only JSON.",
          `Evaluate each student answer separately against its approved model answer and question-specific reference rubric.
Difficulty: ${difficulty}
For very_short_answer and short_answer, check required concepts and accept equivalent wording. For long_answer and descriptive, assess completeness, structure, reasoning, and technical correctness. For numerical, assess formula selection, substitution, calculation steps, and final answer, awarding step-wise partial marks. For programming, assess logic, algorithm, syntax, output, and edge cases, awarding credit for correct logic despite minor syntax errors. For diagram_based, assess visible labels and required concepts; do not claim to verify details that OCR cannot read. Do not deduct subject marks for minor grammar/spelling errors. Do not replace an approved reference answer with a new answer. Set idealAnswer to the supplied approvedReferenceAnswer.
For diagrams, only grade structure and labels when they are actually represented in the extracted answer; if the diagram cannot be interpreted from the provided content, state that it needs teacher review and do not infer missing visual details.
Use referenceRubric as the planned marking points; accept equivalent correct alternatives and adjust only when the question requires. Never invent student content. Return exactly one evaluation per provided question in this shape:
{"evaluations":[{"marksAwarded":0,"rubricBreakdown":[{"criterion":"","availableMarks":0,"awardedMarks":0}],"correctConcepts":[],"missingConcepts":[],"mistakes":[{"category":"","studentStatement":"","whatIsWrong":"","correctExplanation":"","marksDeducted":0,"improvement":""}],"idealAnswer":"","explanation":"","improvementSuggestions":[],"confidence":0.0,"annotations":[{"type":"tick|cross|underline|highlight|comment","pageNumber":1,"text":"","explanation":""}]}]}.
Each rubric's availableMarks must sum exactly to that question's maximum and awardedMarks must sum to marksAwarded. Each question's awarded marks and each deduction must be bounded by that question's maximum. Do not return coordinates; verified OCR bounding boxes are not available, so use only page-level comments. Mark unanswered questions zero.
Questions and answers:
${JSON.stringify(batch.map((item) => item.joined))}`
        );

        let batchEvaluations;
        try {
          batchEvaluations = validateEvaluationResult(
            result,
            batch.map((item) => item.question)
          );
        } catch (error) {
          throw new OpenRouterError(
            `OpenRouter returned an invalid evaluation: ${error.message}`,
            502,
            "invalid_answer_key"
          );
        }

        return batchEvaluations.map((evaluation, index) => ({
          questionIndex: batch[index].questionIndex,
          evaluation,
        }));
      }
    );

    indexedEvaluations.forEach(({ questionIndex, evaluation }) => {
      evaluation.idealAnswer = joined[questionIndex].approvedReferenceAnswer;
      const answerIndex = questions[questionIndex].answerIndex;
      const answerPage =
        Number.isInteger(answerIndex) && answers[answerIndex]
          ? answers[answerIndex].pageNumber
          : null;

      evaluation.annotations = evaluation.annotations.map((annotation) => ({
        ...annotation,
        pageNumber: answerPage,
        location: "page",
      }));
      evaluations[questionIndex] = evaluation;
    });
  }

  const totals = calculateAttemptableTotals(
    questions,
    evaluations,
    attemptRules
  );

  return {
    evaluations,
    totalAwarded: totals.totalAwarded,
    totalMaximum: totals.totalMaximum,
    percentage: totals.totalMaximum
      ? (totals.totalAwarded / totals.totalMaximum) * 100
      : 0,
  };
}

module.exports = {
  getStructuredOutputMaxTokens,
  extractQuestionPaper,
  extractQuestions,
  extractStudentAnswers,
  suggestReferenceAnswers,
  validateReferenceAnswerResult,
  matchAnswers,
  matchAnswersWithAI,
  validateSemanticMatchResult,
  normalizeQuestionNumber,
  mergeContinuedAnswers,
  evaluateQuestions,
  extractMcqOptions,
  normalizeMcqAnswer,
  normalizeMcqSelection,
  gradeMcqQuestion,
  correctnessFromMarks,
  isReliableForAutomaticEvaluation,
  EvaluationInputError,
  validateEvaluationResult,
  validateProposedMarkDistribution,
  proposeMarkDistribution,
};
