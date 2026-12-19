const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;

function safeText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, "?");
}

function wrapText(value, font, fontSize, maxWidth) {
  const words = safeText(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line) lines.push(line);
  return lines;
}

async function createEvaluationPdf(evaluation, sourceBuffers) {
  const output = await PDFDocument.create();
  const regular = await output.embedFont(StandardFonts.Helvetica);
  const bold = await output.embedFont(StandardFonts.HelveticaBold);

  for (const source of sourceBuffers) {
    if (source.mimeType === "application/pdf") {
      const sourcePdf = await PDFDocument.load(source.buffer);
      const pages = await output.copyPages(
        sourcePdf,
        sourcePdf.getPageIndices()
      );
      pages.forEach((page) => output.addPage(page));
    } else if (source.mimeType === "image/jpeg" || source.mimeType === "image/jpg") {
      const image = await output.embedJpg(source.buffer);
      const page = output.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      const scale = Math.min(
        (PAGE_WIDTH - MARGIN * 2) / image.width,
        (PAGE_HEIGHT - MARGIN * 2) / image.height
      );
      const width = image.width * scale;
      const height = image.height * scale;
      page.drawImage(image, {
        x: (PAGE_WIDTH - width) / 2,
        y: (PAGE_HEIGHT - height) / 2,
        width,
        height,
      });
    } else if (source.mimeType === "image/png") {
      const image = await output.embedPng(source.buffer);
      const page = output.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      const scale = Math.min(
        (PAGE_WIDTH - MARGIN * 2) / image.width,
        (PAGE_HEIGHT - MARGIN * 2) / image.height
      );
      const width = image.width * scale;
      const height = image.height * scale;
      page.drawImage(image, {
        x: (PAGE_WIDTH - width) / 2,
        y: (PAGE_HEIGHT - height) / 2,
        width,
        height,
      });
    } else {
      throw new Error(`Unsupported stored document type: ${source.mimeType}`);
    }
  }

  let page;
  let y;
  const createPage = () => {
    page = output.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = PAGE_HEIGHT - MARGIN;
  };
  const writeParagraph = (value, { heading = false, indent = 0 } = {}) => {
    const font = heading ? bold : regular;
    const fontSize = heading ? 13 : 10;
    const lineHeight = fontSize + 5;
    const lines = wrapText(
      value,
      font,
      fontSize,
      PAGE_WIDTH - MARGIN * 2 - indent
    );

    for (const line of lines.length ? lines : [""]) {
      if (y < MARGIN + lineHeight) createPage();
      page.drawText(line, {
        x: MARGIN + indent,
        y,
        size: fontSize,
        font,
        color: heading ? rgb(0.65, 0.12, 0.12) : rgb(0.12, 0.12, 0.12),
      });
      y -= lineHeight;
    }
    y -= heading ? 4 : 2;
  };

  createPage();
  writeParagraph("AI-EvaluAIte - Examiner Review", { heading: true });
  writeParagraph(
    evaluation.answerKeyStatus === "ai_generated"
      ? "Provisional AI evaluation using an AI-generated, unapproved answer key. A teacher must verify it."
      : "AI-generated estimate. Please verify before relying on this result."
  );
  writeParagraph(
    `Total: ${evaluation.totalAwarded} / ${evaluation.totalMaximum} (${Number(evaluation.percentage).toFixed(1)}%)`
  );
  writeParagraph(`Grade: ${evaluation.grade || "Not assigned"}`);
  writeParagraph(
    `Attempted: ${evaluation.attemptedQuestions || 0}; unanswered: ${evaluation.unattemptedQuestions || 0}; correct: ${evaluation.correctQuestions || 0}; partial: ${evaluation.partiallyCorrectQuestions || 0}; incorrect: ${evaluation.incorrectQuestions || 0}`
  );
  if (Number.isFinite(evaluation.unansweredMarks)) {
    writeParagraph(`Maximum marks for confirmed unanswered questions: ${evaluation.unansweredMarks}`);
  }
  if (evaluation.sectionStatistics?.length) {
    writeParagraph("Section-wise results", { heading: true });
    evaluation.sectionStatistics.forEach((section) => {
      writeParagraph(
        `${section.section}: ${section.totalAwarded}/${section.totalMaximum} (${Number(section.percentage || 0).toFixed(1)}%)`
      );
    });
  }
  if (evaluation.teacherReviewStatus === "approved") {
    writeParagraph(
      `Teacher-approved total: ${evaluation.teacherTotalAwarded} / ${evaluation.totalMaximum} (${Number(evaluation.teacherPercentage).toFixed(1)}%, grade ${evaluation.teacherGrade})`
    );
  }
  if (evaluation.examDetails?.examName || evaluation.examDetails?.subject) {
    writeParagraph(
      `Exam: ${evaluation.examDetails.examName || "Unnamed"}; subject: ${evaluation.examDetails.subject || "Unspecified"}`
    );
  }
  writeParagraph(`Difficulty: ${evaluation.difficulty}`);
  writeParagraph("Question-wise evaluation", { heading: true });

  evaluation.questions.forEach((question, index) => {
    const result = evaluation.evaluationDetails[index];
    const answer =
      Number.isInteger(question.answerIndex) &&
      evaluation.answers[question.answerIndex]
        ? evaluation.answers[question.answerIndex].answer
        : question.answerStatus === "unanswered"
          ? "Teacher-confirmed unanswered"
          : "No readable answer extracted — teacher review required";

    writeParagraph(
      `${question.questionNumber} (${result.marksAwarded}/${question.maxMarks}): ${question.question}`,
      { heading: true }
    );
    writeParagraph(
      `Type: ${question.questionType || "Unspecified"}; Result: ${result.correctness || "Not classified"}`,
      { indent: 10 }
    );
    writeParagraph(`Student answer: ${answer}`, { indent: 10 });
    const modelAnswer = evaluation.referenceAnswers?.[index];
    if (modelAnswer?.rationale) {
      writeParagraph(`Model-answer explanation: ${modelAnswer.rationale}`, {
        indent: 10,
      });
    }
    if (modelAnswer?.rubric?.length) {
      writeParagraph("AI model marking points:", { indent: 10 });
      modelAnswer.rubric.forEach((criterion) => {
        writeParagraph(
          `- ${criterion.criterion}${Number.isFinite(criterion.availableMarks) ? ` (${criterion.availableMarks} marks)` : ""}`,
          { indent: 20 }
        );
      });
    }
    writeParagraph(
      `${evaluation.answerKeyStatus === "ai_generated" ? "AI-generated answer key (not teacher-approved)" : "Approved reference answer"}: ${result.idealAnswer}`,
      { indent: 10 }
    );
    writeParagraph(`Examiner feedback: ${result.explanation}`, { indent: 10 });
    const teacherResult = evaluation.teacherEvaluationDetails?.find(
      (item) => item.questionNumber === question.questionNumber
    );
    if (teacherResult) {
      writeParagraph(
        `Teacher mark: ${teacherResult.marksAwarded}/${question.maxMarks}; feedback: ${teacherResult.feedback || "None"}`,
        { indent: 10 }
      );
    }

    if (result.rubricBreakdown.length) {
      writeParagraph("Rubric:", { indent: 10 });
      result.rubricBreakdown.forEach((criterion) => {
        writeParagraph(
          `- ${criterion.criterion || "Criterion"}: ${criterion.awardedMarks}/${criterion.availableMarks}`,
          { indent: 20 }
        );
      });
    }

    if (result.mistakes.length) {
      writeParagraph("Mistakes and deductions:", { indent: 10 });
      result.mistakes.forEach((mistake) => {
        writeParagraph(
          `- ${mistake.category || "Issue"}: ${mistake.whatIsWrong || mistake.explanation || ""} (deducted ${mistake.marksDeducted || 0})`,
          { indent: 20 }
        );
      });
    }

    if (result.missingConcepts.length) {
      writeParagraph(`Missing concepts: ${result.missingConcepts.join("; ")}`, {
        indent: 10,
      });
    }
    if (result.correctConcepts?.length) {
      writeParagraph(`Correct concepts demonstrated: ${result.correctConcepts.join("; ")}`, {
        indent: 10,
      });
    }
    writeParagraph(
      `AI grading confidence: ${(Number(result.confidence || 0) * 100).toFixed(0)}%; teacher review: ${evaluation.teacherReviewStatus || "pending"}`,
      { indent: 10 }
    );
    if (result.improvementSuggestions.length) {
      writeParagraph(
        `Improvement: ${result.improvementSuggestions.join("; ")}`,
        { indent: 10 }
      );
    }
    if (result.annotations.length) {
      writeParagraph("Page-level examiner annotations:", { indent: 10 });
      result.annotations.forEach((annotation) => {
        writeParagraph(
          `- Page ${annotation.pageNumber || "unknown"}: ${annotation.text} ${annotation.explanation}`,
          { indent: 20 }
        );
      });
    }
    y -= 8;
  });

  return Buffer.from(await output.save());
}

module.exports = { createEvaluationPdf };
