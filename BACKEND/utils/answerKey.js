class AnswerKeyValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "AnswerKeyValidationError";
  }
}

function normalizeReferenceAnswers(questions, referenceAnswers) {
  if (
    !Array.isArray(referenceAnswers) ||
    referenceAnswers.length !== questions.length
  ) {
    throw new AnswerKeyValidationError(
      "Provide one reference answer for every question."
    );
  }

  return questions.map((question, index) => {
    const answer = referenceAnswers[index]?.answer;
    if (typeof answer !== "string" || !answer.trim()) {
      throw new AnswerKeyValidationError(
        `Provide a non-empty reference answer for question ${question.questionNumber}.`
      );
    }

    const normalized = {
      question: `${question.questionNumber}. ${question.question}`,
      answer: answer.trim(),
    };
    if (typeof referenceAnswers[index]?.rationale === "string") {
      normalized.rationale = referenceAnswers[index].rationale.trim();
    }
    const confidence = referenceAnswers[index]?.confidence;
    if (
      confidence !== undefined &&
      (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    ) {
      throw new AnswerKeyValidationError(
        `The model-answer confidence for question ${question.questionNumber} is invalid.`
      );
    }
    if (confidence !== undefined) {
      normalized.confidence = confidence;
    }

    const rubric = referenceAnswers[index]?.rubric;
    if (rubric !== undefined) {
      if (
        !Array.isArray(rubric) ||
        rubric.some(
          (criterion) =>
            !criterion ||
            typeof criterion.criterion !== "string" ||
            !criterion.criterion.trim() ||
            criterion.availableMarks === undefined ||
            (criterion.availableMarks !== null &&
              (!Number.isFinite(criterion.availableMarks) ||
                criterion.availableMarks < 0))
        )
      ) {
        throw new AnswerKeyValidationError(
          `The marking rubric for question ${question.questionNumber} is invalid.`
        );
      }
      normalized.rubric = rubric.map((criterion) => ({
        criterion: criterion.criterion.trim(),
        availableMarks: criterion.availableMarks ?? null,
      }));
    }
    return normalized;
  });
}

function hasCompleteReferenceAnswers(questions, referenceAnswers) {
  return (
    Array.isArray(questions) &&
    questions.length > 0 &&
    Array.isArray(referenceAnswers) &&
    referenceAnswers.length === questions.length &&
    questions.every(
      (question, index) =>
        referenceAnswers[index]?.question ===
          `${question.questionNumber}. ${question.question}` &&
        typeof referenceAnswers[index]?.answer === "string" &&
        referenceAnswers[index].answer.trim()
    )
  );
}

module.exports = {
  AnswerKeyValidationError,
  hasCompleteReferenceAnswers,
  normalizeReferenceAnswers,
};
