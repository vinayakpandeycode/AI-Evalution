const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");

async function createLearningReportPdf(activity) {
  const pdf = await PDFDocument.create();
  let page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const margin = 48;
  let y = 744;
  const newPage = () => {
    page = pdf.addPage([612, 792]);
    y = 744;
  };
  const write = (value, heading = false) => {
    const text = String(value || "")
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, "?");
    const selectedFont = heading ? bold : font;
    const size = heading ? 15 : 10;
    const words = text.split(/\s+/);
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (selectedFont.widthOfTextAtSize(next, size) > 516 && line) {
        if (y < margin + 16) newPage();
        page.drawText(line, {
          x: margin,
          y,
          size,
          font: selectedFont,
          color: rgb(0.1, 0.1, 0.1),
        });
        y -= size + 5;
        line = word;
      } else {
        line = next;
      }
    }
    if (line) {
      if (y < margin + 16) newPage();
      page.drawText(line, {
        x: margin,
        y,
        size,
        font: selectedFont,
        color: rgb(0.1, 0.1, 0.1),
      });
      y -= size + 7;
    }
  };

  write(activity.title, true);
  if (activity.subject) write(`Subject: ${activity.subject}`);
  if (activity.topic) write(`Topic: ${activity.topic}`);
  if (activity.kind === "solver") {
    activity.solutions.forEach((solution) => {
      write(`${solution.questionNumber}. ${solution.question}`, true);
      write(solution.answer);
      solution.steps.forEach((step, index) => write(`${index + 1}. ${step}`));
      write(`Confidence estimate: ${Math.round(solution.confidence * 100)}%`);
    });
  } else if (activity.kind === "study_plan") {
    activity.planDays.forEach((day) => {
      write(`Day ${day.day}: ${day.focus}`, true);
      day.activities.forEach((item) => write(`- ${item}`));
      write(`Status: ${day.completed ? "Completed" : "Not completed"}`);
    });
  } else {
    write(`Questions: ${activity.questions.length}`);
    activity.attempts.forEach((attempt, index) => {
      write(`Attempt ${index + 1}: ${attempt.score}/${attempt.maximum}`);
    });
  }

  return Buffer.from(await pdf.save());
}

module.exports = { createLearningReportPdf };
