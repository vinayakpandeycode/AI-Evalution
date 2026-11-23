const { requestJson } = require("./openRouterClient");
const Evaluation = require("../models/Evaluation");

const VALID_DIFFICULTIES = ["Easy", "Medium", "Hard"];

function validateMcqSet(result, count) {
  if (!Array.isArray(result?.questions) || result.questions.length !== count) {
    throw new Error("The generated question count did not match the request.");
  }

  return result.questions.map((question, index) => {
    const options =
      Array.isArray(question?.options) &&
      question.options.every((option) => typeof option === "string")
        ? question.options.map((option) => option.trim())
        : [];
    const correctOption = question?.correctOption;
    const prompt =
      typeof question?.prompt === "string" ? question.prompt.trim() : "";
    const explanation =
      typeof question?.explanation === "string"
        ? question.explanation.trim()
        : "";
    const confidence =
      question?.confidence === undefined ? 0 : question.confidence;

    if (
      !prompt ||
      options.length !== 4 ||
      options.some((option) => !option) ||
      new Set(options.map((option) => option.toLowerCase())).size !== 4 ||
      typeof correctOption !== "number" ||
      !Number.isInteger(correctOption) ||
      correctOption < 0 ||
      correctOption > 3 ||
      !explanation ||
      typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      throw new Error(`Generated question ${index + 1} is incomplete or invalid.`);
    }

    return {
      questionNumber: String(index + 1),
      prompt,
      options,
      correctOption,
      explanation,
      confidence,
    };
  });
}

async function generateMcqs({ subject, topic, difficulty, count }) {
  const result = await requestJson({
    model: process.env.OPENROUTER_MODEL || "openrouter/free",
    temperature: 0.3,
    maxTokens: Math.min(8000, 1200 + count * 500),
    messages: [
      {
        role: "system",
        content:
          "Create accurate educational multiple-choice questions. Never invent uncertain facts. Return only valid JSON with exactly the requested count.",
      },
      {
        role: "user",
        content: `Create ${count} ${difficulty}-difficulty MCQs for subject "${subject}" on topic "${topic}". Return {"questions":[{"prompt":"...","options":["A","B","C","D"],"correctOption":0,"explanation":"...","confidence":0.0}]}. Each question must have exactly four distinct options, one defensible answer, and a concise explanation. If a fact is uncertain, do not include it.`,
      },
    ],
  });
  return validateMcqSet(result, count);
}

async function solveQuestions(questions, subject, detailLevel) {
  const result = await requestJson({
    model: process.env.OPENROUTER_MODEL || "openrouter/free",
    temperature: 0.2,
    maxTokens: Math.min(10000, 800 + questions.length * 700),
    messages: [
      {
        role: "system",
        content:
          "Solve the supplied academic questions accurately. Explain numerical reasoning step by step. If information is insufficient or certainty is low, say so explicitly. Return only valid JSON.",
      },
      {
        role: "user",
        content: `Subject: ${subject || "unspecified"}
Detail level: ${detailLevel}
Return {"solutions":[{"questionNumber":"...","answer":"...","steps":["..."],"confidence":0.0}]} with one solution in input order for each question. Preserve each exact questionNumber. Never fabricate missing data.
Questions: ${JSON.stringify(questions)}`,
      },
    ],
  });

  if (
    !Array.isArray(result?.solutions) ||
    result.solutions.length !== questions.length ||
    result.solutions.some(
      (solution) =>
        !solution ||
        typeof solution !== "object" ||
        Array.isArray(solution)
    )
  ) {
    throw new Error("The solver did not return one result per question.");
  }

  return result.solutions.map((solution, index) => {
    const answer =
      typeof solution.answer === "string" ? solution.answer.trim() : "";
    const steps =
      Array.isArray(solution.steps) &&
      solution.steps.every((step) => typeof step === "string")
        ? solution.steps.map((step) => step.trim()).filter(Boolean)
        : [];
    const confidence = solution.confidence;
    if (
      !answer ||
      !Array.isArray(solution.steps) ||
      !solution.steps.every((step) => typeof step === "string") ||
      typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      throw new Error(`The solution for question ${index + 1} is invalid.`);
    }
    return {
      questionNumber: questions[index].questionNumber,
      question: questions[index].question,
      answer,
      steps,
      confidence,
    };
  });
}

async function getLearningInsights(owner) {
  const evaluations = await Evaluation.find({
    owner,
    status: "evaluated",
  })
    .sort({ createdAt: -1 })
    .limit(100)
    .select("questions evaluationDetails totalAwarded totalMaximum percentage createdAt");

  return summarizeEvaluationHistory(evaluations);
}

function summarizeEvaluationHistory(evaluations) {
  const weakAreas = new Map();
  const strengths = new Map();

  evaluations.forEach((evaluation) => {
    (evaluation.evaluationDetails || []).forEach((detail, index) => {
      const question = evaluation.questions[index];
      (detail.missingConcepts || []).forEach((concept) => {
        const label = String(concept).trim();
        if (!label) return;
        const key = label.toLowerCase();
        const entry = weakAreas.get(key) || {
          topic: label,
          occurrences: 0,
          associatedQuestions: [],
        };
        entry.occurrences += 1;
        entry.associatedQuestions.push(
          question?.questionNumber || detail.questionNumber
        );
        weakAreas.set(key, entry);
      });
      (detail.correctConcepts || []).forEach((concept) => {
        const label = String(concept).trim();
        if (!label) return;
        const key = label.toLowerCase();
        const entry = strengths.get(key) || { topic: label, occurrences: 0 };
        entry.occurrences += 1;
        strengths.set(key, entry);
      });
    });
  });

  return {
    dataAvailable: evaluations.length > 0,
    evaluationCount: evaluations.length,
    weakAreas: [...weakAreas.values()].sort(
      (left, right) => right.occurrences - left.occurrences
    ),
    strengths: [...strengths.values()].sort(
      (left, right) => right.occurrences - left.occurrences
    ),
    performance: evaluations.map((evaluation) => ({
      date: evaluation.createdAt,
      awarded: evaluation.totalAwarded,
      maximum: evaluation.totalMaximum,
      percentage: evaluation.percentage,
    })),
  };
}

function scoreAnswers(questions, answers) {
  if (
    !Array.isArray(answers) ||
    answers.length !== questions.length ||
    answers.some(
      (answer) =>
        !Number.isInteger(answer) ||
        answer < -1 ||
        answer > 3
    )
  ) {
    throw new Error("Submit one valid option or -1 for unanswered per question.");
  }
  const correct = answers.map(
    (answer, index) => answer === questions[index].correctOption
  );
  return {
    correct,
    score: correct.filter(Boolean).length,
    maximum: questions.length,
    review: questions.map((question, index) => ({
      questionNumber: question.questionNumber,
      prompt: question.prompt,
      options: question.options,
      selectedOption: answers[index],
      correctOption: question.correctOption,
      isCorrect: correct[index],
      explanation: question.explanation,
    })),
  };
}

async function generateStudyPlan(insights) {
  const result = await requestJson({
    model: process.env.OPENROUTER_MODEL || "openrouter/free",
    temperature: 0.3,
    maxTokens: 3000,
    messages: [
      {
        role: "system",
        content:
          "Create a practical study plan using only the supplied evidence. Do not invent student history or unsupported weak areas. Return only JSON.",
      },
      {
        role: "user",
        content: `Create a 7-day plan based only on these actual evaluation weak areas: ${JSON.stringify(insights.weakAreas)}. Return {"days":[{"day":1,"focus":"...","activities":["..."]}]}. Return exactly 7 days. Every day must focus on a supplied weak area and have at least one actionable activity.`,
      },
    ],
  });

  if (!Array.isArray(result?.days) || result.days.length !== 7) {
    throw new Error("The generated study plan must contain exactly 7 days.");
  }
  const allowedTopics = insights.weakAreas.map((entry) =>
    entry.topic.toLowerCase()
  );
  return result.days.map((day, index) => {
    const focus = String(day.focus || "").trim();
    const activities = Array.isArray(day.activities)
      ? day.activities.map((activity) => String(activity).trim()).filter(Boolean)
      : [];
    if (
      Number(day.day) !== index + 1 ||
      !focus ||
      !activities.length ||
      !allowedTopics.some((topic) => focus.toLowerCase().includes(topic))
    ) {
      throw new Error(`Study plan day ${index + 1} is unsupported or incomplete.`);
    }
    return { day: index + 1, focus, activities };
  });
}

module.exports = {
  VALID_DIFFICULTIES,
  generateMcqs,
  getLearningInsights,
  generateStudyPlan,
  solveQuestions,
  scoreAnswers,
  summarizeEvaluationHistory,
  validateMcqSet,
};
