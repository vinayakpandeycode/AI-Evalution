const test = require("node:test");
const assert = require("node:assert/strict");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const {
  DocumentExtractionError,
  classifyOcrError,
  extractPdfText,
} = require("../utils/geminiExtractor");
const { OpenRouterError } = require("../utils/openRouterClient");

test("extracts embedded text from a text-based PDF", async () => {
  const document = await PDFDocument.create();
  const page = document.addPage();
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText("Question: State the result of two plus two.", {
    x: 40,
    y: 700,
    font,
    size: 12,
  });

  const text = await extractPdfText(Buffer.from(await document.save()));
  assert.match(text, /State the result of two plus two/);
});

test("classifies an unreadable PDF as a document extraction failure", async () => {
  await assert.rejects(
    extractPdfText(Buffer.from("not a PDF")),
    (error) => error instanceof DocumentExtractionError
  );
});

test("classifies an empty OCR response as insufficient document content", () => {
  const error = classifyOcrError(
    new OpenRouterError("OpenRouter returned no text.", 502, "empty_response"),
    "question paper"
  );
  assert.ok(error instanceof DocumentExtractionError);
  assert.match(error.message, /OCR returned no text for the question paper/);

  const providerFailure = new OpenRouterError(
    "OpenRouter is unavailable.",
    502,
    "provider_error"
  );
  assert.equal(classifyOcrError(providerFailure, "question paper"), providerFailure);
});
