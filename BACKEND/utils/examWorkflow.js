const MARK_TOLERANCE = 0.01;

class MarkDistributionError extends Error {
  constructor(message) {
    super(message);
    this.name = "MarkDistributionError";
  }
}

function normalizeMaximumMarks(value) {
  const maximumMarks = Number(value);
  if (!Number.isFinite(maximumMarks) || maximumMarks <= 0 || maximumMarks > 10000) {
    throw new MarkDistributionError(
      "Maximum marks must be a positive number no greater than 10000."
    );
  }
  return maximumMarks;
}

function normalizeSectionName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^section\s+/, "");
}

/**
 * Converts flat questions into independently attemptable units.
 * Questions with the same choiceGroupId form one OR unit; attemptGroupId
 * links required units that must be selected together.
 */
function reconcileChoiceGroupsWithAttemptRules(questions, attemptRules = []) {
  const normalizedQuestions = questions.map((question) => {
    const source =
      typeof question.toObject === "function" ? question.toObject() : question;
    return {
      ...source,
      choiceGroupId:
        typeof source.choiceGroupId === "string"
          ? source.choiceGroupId.trim()
          : "",
      attemptGroupId:
        typeof source.attemptGroupId === "string"
          ? source.attemptGroupId.trim()
          : "",
    };
  });

  const reviewNotes = [];
  for (const rule of attemptRules) {
    const sectionQuestions = normalizedQuestions.filter(
      (question) =>
        normalizeSectionName(question.section) ===
        normalizeSectionName(rule?.section)
    );
    if (
      sectionQuestions.length !== Number(rule?.totalQuestions) ||
      sectionQuestions.some((question) => question.attemptGroupId)
    ) {
      continue;
    }

    const groupKeys = new Set();
    sectionQuestions.forEach((question, index) => {
      const choiceGroupId = question.choiceGroupId;
      groupKeys.add(choiceGroupId ? `choice:${choiceGroupId}` : `question:${index}`);
    });
    if (groupKeys.size >= Number(rule.totalQuestions)) continue;

    sectionQuestions.forEach((question) => {
      question.choiceGroupId = "";
    });
    reviewNotes.push(
      `The extracted OR groups in ${rule.section} conflicted with its ${rule.totalQuestions}-question attempt rule. The separately numbered prompts are counted independently; please review their relationships.`
    );
  }

  return { questions: normalizedQuestions, reviewNotes };
}

function normalizeQuestionChoiceGroups(questions, attemptRules = []) {
  return reconcileChoiceGroupsWithAttemptRules(questions, attemptRules)
    .questions;
}

function buildQuestionUnits(questions, attemptRules = []) {
  const unitsByKey = new Map();
  const sectionsByChoiceGroup = new Map();
  const normalizedQuestions = normalizeQuestionChoiceGroups(
    questions,
    attemptRules
  );

  normalizedQuestions.forEach((normalizedQuestion, index) => {
    const question = questions[index];
    const section = String(question.section || "Unsectioned").trim() || "Unsectioned";
    const choiceGroupId = normalizedQuestion.choiceGroupId;
    const normalizedSection = normalizeSectionName(section);

    if (choiceGroupId) {
      const previousSection = sectionsByChoiceGroup.get(choiceGroupId);
      if (previousSection && previousSection !== normalizedSection) {
        throw new MarkDistributionError(
          `OR alternatives in choice group ${choiceGroupId} must be in the same section.`
        );
      }
      sectionsByChoiceGroup.set(choiceGroupId, normalizedSection);
    }

    const key = choiceGroupId
      ? `${normalizedSection}::choice::${choiceGroupId}`
      : `${normalizedSection}::question::${index}`;

    if (!unitsByKey.has(key)) {
      unitsByKey.set(key, {
        section,
        choiceGroupId: choiceGroupId || null,
        questions: [],
      });
    }

    unitsByKey.get(key).questions.push(question);
  });

  return [...unitsByKey.values()].map((unit) => {
    const marks = unit.questions.map((question) => question.maxMarks);

    if (marks.some((value) => !Number.isFinite(value) || value <= 0)) {
      return { ...unit, maxMarks: null };
    }

    if (
      unit.choiceGroupId &&
      marks.some((value) => Math.abs(value - marks[0]) > MARK_TOLERANCE)
    ) {
      throw new MarkDistributionError(
        `OR alternatives in choice group ${unit.choiceGroupId} must have equal maximum marks.`
      );
    }

    return { ...unit, maxMarks: marks[0] };
  });
}

function buildAttemptGroups(questions, attemptRules = []) {
  const groupsByKey = new Map();
  const sectionsByGroupId = new Map();
  const units = buildQuestionUnits(questions, attemptRules);

  units.forEach((unit, index) => {
    const attemptGroupIds = new Set(
      unit.questions.map((question) =>
        typeof question.attemptGroupId === "string"
          ? question.attemptGroupId.trim()
          : ""
      )
    );
    if (attemptGroupIds.size > 1) {
      throw new MarkDistributionError(
        `OR alternatives in choice group ${unit.choiceGroupId} must belong to the same required-question group.`
      );
    }

    const attemptGroupId = [...attemptGroupIds][0] || "";
    const sectionKey = normalizeSectionName(unit.section);
    if (attemptGroupId) {
      const previousSection = sectionsByGroupId.get(attemptGroupId);
      if (previousSection && previousSection !== sectionKey) {
        throw new MarkDistributionError(
          `Required question group ${attemptGroupId} must be in the same section.`
        );
      }
      sectionsByGroupId.set(attemptGroupId, sectionKey);
    }

    const key = attemptGroupId
      ? `${sectionKey}::attempt::${attemptGroupId}`
      : `${sectionKey}::unit::${index}`;
    if (!groupsByKey.has(key)) {
      groupsByKey.set(key, {
        section: unit.section,
        attemptGroupId: attemptGroupId || null,
        units: [],
        questions: [],
        maxMarks: 0,
      });
    }

    const group = groupsByKey.get(key);
    group.units.push(unit);
    group.questions.push(...unit.questions);
    group.maxMarks += unit.maxMarks;
  });

  return [...groupsByKey.values()];
}

function removeRedundantAlternativeAttemptRules(questions, attemptRules = []) {
  const unitsBySection = new Map();
  for (const group of buildAttemptGroups(questions, attemptRules)) {
    if (!unitsBySection.has(group.section)) {
      unitsBySection.set(group.section, []);
    }
    unitsBySection.get(group.section).push(group);
  }

  return attemptRules.filter((rule) => {
    const section = normalizeSectionName(rule?.section);
    const sectionUnits = [...unitsBySection.entries()].find(
      ([name]) => normalizeSectionName(name) === section
    )?.[1];

    return !(
      rule?.attemptAny === 1 &&
      Number(rule.totalQuestions) === sectionUnits?.length &&
      sectionUnits.length > 1 &&
      sectionUnits.every(
        (group) =>
          group.units.length === 1 &&
          group.units[0].choiceGroupId &&
          group.units[0].questions.length > 1
      )
    );
  });
}

/**
 * Calculates the maximum possible marks after applying explicit attempt rules.
 *
 * attemptRules example:
 * [{ section: "B", attemptAny: 3, totalQuestions: 5 }]
 *
 * Without attemptRules or choiceGroupId, legacy all-questions-required
 * behaviour is preserved.
 */
function calculateMaximumMarks(questions, attemptRules = []) {
  if (!Array.isArray(questions) || questions.length === 0) {
    return { complete: false, total: null, units: [] };
  }

  if (!Array.isArray(attemptRules)) {
    throw new MarkDistributionError("Attempt rules must be an array.");
  }

  const effectiveAttemptRules = removeRedundantAlternativeAttemptRules(
    questions,
    attemptRules
  );
  const units = buildQuestionUnits(questions, attemptRules);

  if (units.some((unit) => unit.maxMarks === null)) {
    return { complete: false, total: null, units };
  }
  const attemptGroups = buildAttemptGroups(questions, attemptRules);

  const rulesBySection = new Map();

  for (const rule of effectiveAttemptRules) {
    const section = String(rule?.section || "").trim();
    const normalizedSection = normalizeSectionName(section);
    const attemptAny = Number(rule?.attemptAny);
    const totalQuestions =
      rule?.totalQuestions == null ? null : Number(rule.totalQuestions);

    if (
      !section ||
      !normalizedSection ||
      !Number.isInteger(attemptAny) ||
      attemptAny <= 0 ||
      (totalQuestions !== null &&
        (!Number.isInteger(totalQuestions) || totalQuestions <= 0)) ||
      rulesBySection.has(normalizedSection)
    ) {
      throw new MarkDistributionError(
        "An attempt rule has an invalid section, attempt count, or duplicate section."
      );
    }

    rulesBySection.set(normalizedSection, { attemptAny, totalQuestions });
  }

  const sections = new Map();
  for (const group of attemptGroups) {
    const normalizedSection = normalizeSectionName(group.section);
    if (!sections.has(normalizedSection)) {
      sections.set(normalizedSection, { name: group.section, groups: [] });
    }
    sections.get(normalizedSection).groups.push(group);
  }

  for (const [normalizedSection, rule] of rulesBySection) {
    const section = sections.get(normalizedSection);
    const sectionGroups = section?.groups;

    if (!sectionGroups || rule.attemptAny > sectionGroups.length) {
      throw new MarkDistributionError(
        `Attempt rule for section ${section?.name || normalizedSection} requests ${rule.attemptAny} questions, but only ${sectionGroups?.length || 0} question groups were extracted.`
      );
    }
  }

  let total = 0;

  for (const [normalizedSection, section] of sections) {
    const rule = rulesBySection.get(normalizedSection);
    const sectionGroups = section.groups;

    if (!rule) {
      total += sectionGroups.reduce((sum, group) => sum + group.maxMarks, 0);
      continue;
    }

    const highestMarks = sectionGroups
      .map((group) => group.maxMarks)
      .sort((a, b) => b - a)
      .slice(0, rule.attemptAny);

    total += highestMarks.reduce((sum, marks) => sum + marks, 0);
  }

  return { complete: true, total, units, attemptGroups };
}

function calculateAttemptableTotals(questions, evaluations, attemptRules = []) {
  const distribution = calculateMaximumMarks(questions, attemptRules);
  if (!distribution.complete) {
    return { complete: false, totalAwarded: null, totalMaximum: null };
  }

  const rulesBySection = new Map(
    removeRedundantAlternativeAttemptRules(questions, attemptRules).map((rule) => [
      normalizeSectionName(rule.section),
      rule,
    ])
  );
  const sections = new Map();
  for (const group of distribution.attemptGroups) {
    const normalizedSection = normalizeSectionName(group.section);
    if (!sections.has(normalizedSection)) {
      sections.set(normalizedSection, []);
    }
    sections.get(normalizedSection).push(group);
  }

  let totalAwarded = 0;
  for (const [normalizedSection, sectionGroups] of sections) {
    const candidates = sectionGroups.map((group) => {
      const marksAwarded = group.units.reduce((sum, unit) => {
        const alternatives = unit.questions.map((question) => {
          const index = questions.indexOf(question);
          return Number(evaluations[index]?.marksAwarded || 0);
        });
        return sum + Math.max(...alternatives);
      }, 0);
      return { marksAwarded };
    });
    const rule = rulesBySection.get(normalizedSection);
    const selected = rule
      ? candidates
          .sort((left, right) => right.marksAwarded - left.marksAwarded)
          .slice(0, rule.attemptAny)
      : candidates;

    totalAwarded += selected.reduce(
      (sum, candidate) => sum + candidate.marksAwarded,
      0
    );
  }

  return {
    complete: true,
    totalAwarded,
    totalMaximum: distribution.total,
  };
}

function getDistributionStatus(questions, maximumMarks, attemptRules = []) {
  const configuredMaximum = normalizeMaximumMarks(maximumMarks);
  const distribution = calculateMaximumMarks(questions, attemptRules);
  const complete = distribution.complete;
  const total = complete ? distribution.total : null;

  return {
    complete,
    total,
    matchesMaximum:
      complete && Math.abs(total - configuredMaximum) <= MARK_TOLERANCE,
    maximumMarks: configuredMaximum,
  };
}

function validateConfirmedDistribution(
  questions,
  proposedQuestions,
  maximumMarks,
  attemptRules = []
) {
  const configuredMaximum = normalizeMaximumMarks(maximumMarks);

  if (
    !Array.isArray(proposedQuestions) ||
    proposedQuestions.length !== questions.length
  ) {
    throw new MarkDistributionError(
      "Confirm a mark allocation for every extracted question."
    );
  }

  let normalized = questions.map((question, index) => {
    const proposal = proposedQuestions[index];

    if (
      !proposal ||
      String(proposal.questionNumber || "").trim() !== question.questionNumber
    ) {
      throw new MarkDistributionError(
        "Question numbers and their mark allocations must remain in the extracted order."
      );
    }

    const maxMarks = Number(proposal.maxMarks);

    if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
      throw new MarkDistributionError(
        `Enter a positive maximum mark for question ${question.questionNumber}.`
      );
    }

    const source =
      typeof question.toObject === "function" ? question.toObject() : question;

    return { ...source, maxMarks };
  });

  normalized = normalizeQuestionChoiceGroups(normalized, attemptRules);
  const distribution = calculateMaximumMarks(normalized, attemptRules);

  if (!distribution.complete) {
    throw new MarkDistributionError(
      "Confirm a positive mark allocation for every question."
    );
  }

  if (Math.abs(distribution.total - configuredMaximum) > MARK_TOLERANCE) {
    throw new MarkDistributionError(
      `The confirmed question marks total ${distribution.total}, but the configured maximum is ${configuredMaximum}.`
    );
  }

  return normalized;
}

function calculateEvaluationStatistics(questions, answers, evaluations) {
  const sections = new Map();
  let unansweredMarks = 0;

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    const result = evaluations[index];
    const section = question.section || "Unsectioned";
    const summary = sections.get(section) || {
      section,
      totalAwarded: 0,
      totalMaximum: 0,
      questions: 0,
    };

    summary.totalAwarded += result.marksAwarded;
    summary.totalMaximum += question.maxMarks;
    summary.questions += 1;
    sections.set(section, summary);

    const answer =
      Number.isInteger(question.answerIndex) &&
      answers[question.answerIndex]?.answer?.trim();

    if (!answer) unansweredMarks += question.maxMarks;
  }

  return {
    sections: [...sections.values()].map((section) => ({
      ...section,
      percentage: section.totalMaximum
        ? (section.totalAwarded / section.totalMaximum) * 100
        : 0,
    })),
    unansweredMarks,
  };
}

function findUnresolvedAnswers(questions, answers, unansweredConfirmed = []) {
  const confirmed = new Set(unansweredConfirmed.map(String));

  return questions.filter((question) => {
    const answer =
      Number.isInteger(question.answerIndex) && answers[question.answerIndex];

    if (answer?.answer?.trim()) {
      return Number(answer.confidence) < 0.75 && answer.teacherVerified !== true;
    }

    return !confirmed.has(question.questionNumber);
  });
}

function findUnmatchedAnswerIndexes(questions, answers) {
  const assigned = new Set(
    questions
      .map((question) => question.answerIndex)
      .filter(Number.isInteger)
  );

  return answers
    .map((answer, index) =>
      answer?.answer?.trim() && !assigned.has(index) ? index : null
    )
    .filter(Number.isInteger);
}

module.exports = {
  MARK_TOLERANCE,
  MarkDistributionError,
  normalizeSectionName,
  reconcileChoiceGroupsWithAttemptRules,
  normalizeQuestionChoiceGroups,
  buildQuestionUnits,
  buildAttemptGroups,
  calculateMaximumMarks,
  calculateAttemptableTotals,
  calculateEvaluationStatistics,
  findUnresolvedAnswers,
  findUnmatchedAnswerIndexes,
  getDistributionStatus,
  removeRedundantAlternativeAttemptRules,
  normalizeMaximumMarks,
  validateConfirmedDistribution,
};
