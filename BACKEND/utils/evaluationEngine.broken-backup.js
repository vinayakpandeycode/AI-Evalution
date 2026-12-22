
async function suggestReferenceAnswers(questions) {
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
        `Independently solve the following exam questions. Provide an accurate, detailed model answer and question-specific marking rubric. Use formulas, substitutions, calculations, units, and final result for numerical questions; algorithm, logic, syntax, and expected output for programming; key concepts and depth for theory; and criteria for derivations, equations, tables, or diagrams. For MCQs identify the correct option and briefly explain why. Accept equivalent valid methods.

Return JSON: {"answers":[{"questionNumber":"1(a)","answer":"...","rationale":"","confidence":0.0,"rubric":[{"criterion":"...","availableMarks":1}]}]}.

Return exactly one answer per question in the same order. The answer must be non-empty. For an MCQ, answer must be only the correct option label(s); put the explanation in rationale. For other types, provide a complete model answer and use rationale only for additional examiner notes. Confidence must be numeric 0..1. Rubric criteria must be specific and their availableMarks must sum exactly to the printed maximum marks; if maximum marks are not known, use null for availableMarks. Do not include student answers.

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
module.exports = {
  EvaluationInputError,
  getStructuredOutputMaxTokens,
  requestJson,
  requestInChunks,
  extractQuestionPaper,
  normalizeQuestionNumber,
  mergeContinuedAnswers,
  matchAnswers,
  validateSemanticMatchResult,
  validateReferenceAnswerResult,
  suggestReferenceAnswers,
  normalizeMcqSelection,
  gradeMcqQuestion,
  isReliableForAutomaticEvaluation,
  validateEvaluationResult,
  evaluateQuestions,
};