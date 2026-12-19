const {
  calculateAttemptableTotals,
  calculateMaximumMarks,
} = require("./examWorkflow");

class TeacherReviewValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "TeacherReviewValidationError";
  }
}

function normalizeTeacherMarks(
  questions,
  marks,
  approve = false,
  attemptRules = []
) {
  if (!Array.isArray(marks) || typeof approve !== "boolean") {
    throw new TeacherReviewValidationError(
      "Teacher marks and approval status are invalid."
    );
  }

  const normalized = marks.map((mark) => {
    if (!mark || typeof mark !== "object" || Array.isArray(mark)) {
      throw new TeacherReviewValidationError(
        "Each teacher mark must be an object."
      );
    }
    const question = questions.find(
      (item) => item.questionNumber === mark.questionNumber
    );
    const awarded = Number(mark.marksAwarded);
    if (
      !question ||
      mark.marksAwarded === "" ||
      mark.marksAwarded === null ||
      mark.marksAwarded === undefined ||
      !Number.isFinite(awarded) ||
      awarded < 0 ||
      awarded > question.maxMarks
    ) {
      throw new TeacherReviewValidationError(
        "Teacher marks must refer to a question and stay between zero and its maximum marks."
      );
    }
    if (
      marks.filter((item) => item?.questionNumber === mark.questionNumber).length > 1
    ) {
      throw new TeacherReviewValidationError(
        "A question can only have one teacher mark adjustment."
      );
    }
    if (mark.feedback !== undefined && typeof mark.feedback !== "string") {
      throw new TeacherReviewValidationError("Teacher feedback must be text.");
    }
    return {
      questionNumber: question.questionNumber,
      marksAwarded: awarded,
      feedback: mark.feedback?.trim() || "",
      updatedAt: new Date(),
    };
  });

  if (approve && normalized.length !== questions.length) {
    throw new TeacherReviewValidationError(
      "Enter teacher marks for every question before approving the report."
    );
  }
  const maximum = calculateMaximumMarks(questions, attemptRules);
  const totalMaximum = maximum.complete ? maximum.total : null;
  const marksByQuestion = new Map(
    normalized.map((item) => [item.questionNumber, item.marksAwarded])
  );
  const totals =
    normalized.length === questions.length
      ? calculateAttemptableTotals(
          questions,
          questions.map((question) => ({
            marksAwarded: marksByQuestion.get(question.questionNumber) || 0,
          })),
          attemptRules
        )
      : null;
  const totalAwarded = totals?.totalAwarded ?? null;
  return {
    marks: normalized,
    totalAwarded,
    percentage:
      totalAwarded === null || !totalMaximum
        ? null
        : (totalAwarded / totalMaximum) * 100,
    totalMaximum,
  };
}

module.exports = {
  TeacherReviewValidationError,
  normalizeTeacherMarks,
};
