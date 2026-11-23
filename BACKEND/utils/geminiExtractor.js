require("dotenv").config();

// Important for pdf-parse v2.x in Vercel/serverless environments.
// The worker must be loaded before importing PDFParse.
require("pdf-parse/worker");

const { PDFParse } = require("pdf-parse");
const { extractImageText: extractVisionText } = require("./openRouterVision");
const { OpenRouterError } = require("./openRouterClient");

class DocumentExtractionError extends Error {
  constructor(message, diagnostics = {}) {
    super(message);
    this.name = "DocumentExtractionError";
    this.code = "DOCUMENT_EXTRACTION_FAILED";
    this.pageCount = diagnostics.pageCount ?? null;
    this.extractedCharacterCount = diagnostics.extractedCharacterCount ?? 0;
  }
}

function classifyOcrError(error, documentType) {
  if (error instanceof OpenRouterError && error.code === "empty_response") {
    return new DocumentExtractionError(
      `OCR returned no text for the ${documentType}.`,
      {
        pageCount: error.documentPageCount,
        extractedCharacterCount: error.extractedCharacterCount,
      }
    );
  }
  return error;
}

/**
 * =========================================================
 * PDF TEXT EXTRACTION
 * =========================================================
 *
 * Uses pdf-parse v2.x
 */
async function extractPdfText(buffer) {
  let parser = null;
  let pageCount = 0;
  let extractedCharacterCount = 0;

  try {
    if (!buffer || !Buffer.isBuffer(buffer)) {
      throw new Error("Invalid PDF buffer");
    }

    console.log("📄 Parsing PDF...");

    parser = new PDFParse({
      data: buffer,
    });

    const result = await parser.getText();

    const textPages = result?.pages || [];
    pageCount = Number(result?.total) || textPages.length;
    const pagesNeedingVision = textPages.filter(
      (page) =>
        String(page.text || "")
          .replace(/\s/g, "")
          .length < 8
    );

    console.log(
      `PDF pages: ${textPages.length || result?.total || 0}`
    );

    let renderedPages = new Map();
    if (pagesNeedingVision.length || !textPages.length) {
      const pageNumbers = pagesNeedingVision.length
        ? pagesNeedingVision.map((page) => page.num)
        : undefined;
      const ocrPageCount = pageNumbers?.length || pageCount || 1;

      if (ocrPageCount > 30) {
        throw new Error(
          "Scanned PDFs are limited to 30 pages per upload; split the document and upload all parts."
        );
      }

      console.warn("Rendering scanned PDF pages for vision OCR.");
      const screenshots = await parser.getScreenshot({
        scale: 1.25,
        ...(pageNumbers ? { partial: pageNumbers } : { first: 30 }),
      });

      if (!screenshots.pages?.length) {
        throw new Error("No pages could be rendered from the scanned PDF");
      }

      for (const page of screenshots.pages) {
        const pageNumber = Number(page.pageNumber);
        const pageText = await extractVisionText(
          Buffer.from(page.data),
          "image/png"
        );
        renderedPages.set(pageNumber, pageText);
        extractedCharacterCount += pageText.trim().length;
      }

      if (renderedPages.size !== ocrPageCount) {
        throw new Error(
          "Not all scanned PDF pages could be rendered for OCR"
        );
      }
      if ([...renderedPages.values()].some((pageText) => !pageText.trim())) {
        throw new DocumentExtractionError(
          "OCR returned no text from one or more scanned PDF pages.",
          { pageCount, extractedCharacterCount }
        );
      }
    }

    if (textPages.length) {
      const extracted = textPages
        .map((page) => {
          const pageNumber = Number(page.num);
          const content =
            renderedPages.get(pageNumber) || String(page.text || "").trim();
          return `[Page ${pageNumber}]\n${content}`;
        })
        .join("\n\n");
      extractedCharacterCount = extracted
        .replace(/\[Page \d+\]/g, "")
        .trim().length;
      const hasReadableText =
        textPages.some((page) => String(page.text || "").trim()) ||
        [...renderedPages.values()].some((pageText) => pageText.trim());
      if (!hasReadableText) {
        throw new Error("No readable text could be extracted from the PDF pages");
      }
      return extracted;
    }

    if (renderedPages.size) {
      return [...renderedPages.entries()]
        .sort(([left], [right]) => left - right)
        .map(([pageNumber, content]) => `[Page ${pageNumber}]\n${content}`)
        .join("\n\n");
    }

    const extractedText = String(result?.text || "").trim();
    if (!extractedText) {
      throw new Error("No readable text could be extracted from the PDF");
    }
    extractedCharacterCount = extractedText.length;
    return extractedText;
  } catch (error) {
    if (error instanceof OpenRouterError) {
      error.documentPageCount = pageCount || null;
      error.extractedCharacterCount = extractedCharacterCount;
      console.error("PDF extraction provider failure:", {
        pageCount: error.documentPageCount,
        extractedCharacterCount,
        code: error.code,
      });
      throw error;
    }

    if (error instanceof DocumentExtractionError) {
      console.info("PDF extraction diagnostics:", {
        pageCount: error.pageCount ?? pageCount,
        extractedCharacterCount:
          error.extractedCharacterCount ?? extractedCharacterCount,
        status: "empty",
      });
      throw error;
    }

    console.error("PDF extraction failed:", {
      pageCount,
      extractedCharacterCount,
      error: error.message || "Unknown PDF error",
    });
    throw new DocumentExtractionError(
      `Failed to extract text from PDF: ${
        error.message || "Unknown PDF error"
      }`,
      { pageCount, extractedCharacterCount }
    );
  } finally {
    /**
     * Release PDF parser resources
     */
    if (parser) {
      try {
        await parser.destroy();
      } catch (destroyError) {
        console.error(
          "⚠️ PDF parser cleanup error:",
          destroyError.message || destroyError
        );
      }
    }
  }
}

/**
 * =========================================================
 * IMAGE OCR USING OPENROUTER VISION
 * =========================================================
 *
 * Supports:
 * - JPG
 * - JPEG
 * - PNG
 */
async function extractImageText(
  buffer,
  mimeType = "image/jpeg"
) {
  try {
    if (!buffer || !Buffer.isBuffer(buffer)) {
      throw new Error("Invalid image buffer");
    }

    if (!process.env.OPENROUTER_API_KEY) {
      throw new Error(
        "OPENROUTER_API_KEY is not configured"
      );
    }

    /**
     * Vision model
     *
     * Priority:
     * 1. OPENROUTER_VISION_MODEL
     * 2. OPENROUTER_MODEL
     * 3. openrouter/free
     */
    const model =
      process.env.OPENROUTER_VISION_MODEL ||
      process.env.OPENROUTER_MODEL ||
      "openrouter/free";

    const base64Image =
      buffer.toString("base64");

    console.log("");
    console.log(
      "================================="
    );
    console.log(
      "👁️ OPENROUTER VISION OCR"
    );
    console.log(
      "================================="
    );

    console.log(
      "🤖 Model:",
      model
    );

    console.log(
      "📦 MIME:",
      mimeType
    );

    console.log(
      "📦 Image size:",
      `${(buffer.length / 1024 / 1024).toFixed(2)} MB`
    );

    /**
     * Abort request after 60 seconds
     * so the application never stays stuck forever.
     */
    const controller =
      new AbortController();

    const timeout = setTimeout(() => {
      console.error(
        "⏰ OpenRouter OCR request timed out after 60 seconds"
      );

      controller.abort();
    }, 60000);

    try {
      console.log(
        "📤 Sending OCR request to OpenRouter..."
      );

      const response = await fetch(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",

          headers: {
            Authorization:
              `Bearer ${process.env.OPENROUTER_API_KEY}`,

            "Content-Type":
              "application/json",

            "HTTP-Referer":
              process.env.FRONTEND_URL ||
              "http://localhost:5173",

            "X-Title":
              "AI-EvaluAIte Document Extractor",
          },

          body: JSON.stringify({
            model,

            messages: [
              {
                role: "system",

                content:
                  "You are a high-accuracy document OCR assistant. " +
                  "Extract only the text that is visibly present in the document image. " +
                  "Preserve question numbers, answer numbers, headings, mathematical expressions, " +
                  "symbols, equations, paragraphs, and the original reading order. " +
                  "Do not solve questions. " +
                  "Do not summarize. " +
                  "Do not add explanations. " +
                  "Do not invent text that is not visible.",
              },

              {
                role: "user",

                content: [
                  {
                    type: "text",

                    text: `
Extract ALL readable text from this document image.

IMPORTANT RULES:

1. Preserve the original order of the content.
2. Preserve question numbering.
3. Preserve answer numbering.
4. Preserve sub-question numbering such as:
   (a), (b), (i), (ii), Q1, Q2, etc.
5. Preserve mathematical equations and symbols as accurately as possible.
6. Preserve headings where visible.
7. Preserve paragraphs and line breaks where practical.
8. Do NOT solve any question.
9. Do NOT summarize the content.
10. Do NOT add information that is not visible.
11. If a word is unclear, do not invent a replacement.
12. Return ONLY the extracted document text.

This document may be a student's handwritten answer copy.
Carefully read the handwriting and maintain the answer sequence.
                    `.trim(),
                  },

                  {
                    type: "image_url",

                    image_url: {
                      url:
                        `data:${mimeType};base64,${base64Image}`,
                    },
                  },
                ],
              },
            ],

            temperature: 0,
          }),

          signal: controller.signal,
        }
      );

      console.log(
        "📥 OpenRouter HTTP status:",
        response.status
      );

      const responseText =
        await response.text();

      console.log(
        "📥 OpenRouter response received."
      );

      let data;

      try {
        data = JSON.parse(
          responseText
        );
      } catch (parseError) {
        console.error(
          "❌ OpenRouter returned invalid JSON:"
        );

        console.error(
          responseText.substring(
            0,
            2000
          )
        );

        throw new Error(
          "OpenRouter returned an invalid response"
        );
      }

      /**
       * API error
       */
      if (!response.ok) {
        console.error(
          "❌ OpenRouter OCR API error:"
        );

        console.error(
          JSON.stringify(
            data,
            null,
            2
          )
        );

        throw new Error(
          data?.error?.message ||
            `OpenRouter request failed with status ${response.status}`
        );
      }

      /**
       * Extract model response
       */
      const text =
        data?.choices?.[0]?.message?.content?.trim();

      if (!text) {
        console.error(
          "❌ OpenRouter returned empty OCR result:"
        );

        console.error(
          JSON.stringify(
            data,
            null,
            2
          )
        );

        throw new Error(
          "OpenRouter returned empty OCR text"
        );
      }

      console.log(
        `📝 Image text extracted: ${text.length} characters`
      );

      console.log(
        "✅ IMAGE OCR COMPLETED"
      );

      console.log(
        "================================="
      );

      return text;
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    /**
     * Request timeout
     */
    if (error.name === "AbortError") {
      console.error(
        "❌ OpenRouter OCR request timed out."
      );

      throw new Error(
        "OCR request timed out after 60 seconds. Please try again."
      );
    }

    console.error(
      "❌ Image OCR error:",
      error.message || error
    );

    throw new Error(
      `Failed to extract text from image: ${
        error.message ||
        "Unknown OCR error"
      }`
    );
  }
}

/**
 * =========================================================
 * MAIN DOCUMENT EXTRACTOR
 * =========================================================
 *
 * Supported:
 *
 * application/pdf
 * image/jpeg
 * image/jpg
 * image/png
 */
async function extractDocumentText(
  buffer,
  mimeType
) {
  if (!buffer) {
    throw new Error(
      "Document buffer is missing"
    );
  }

  if (!mimeType) {
    throw new Error(
      "Document MIME type is missing"
    );
  }

  console.log("");
  console.log(
    "🔍 Extracting document..."
  );

  console.log(
    "📦 MIME type:",
    mimeType
  );

  console.log(
    "📦 Buffer size:",
    `${(buffer.length / 1024 / 1024).toFixed(2)} MB`
  );

  /**
   * =======================================================
   * PDF
   * =======================================================
   */
  if (
    mimeType === "application/pdf"
  ) {
    return await extractPdfText(
      buffer
    );
  }

  /**
   * =======================================================
   * JPEG
   * =======================================================
   */
  if (
    mimeType === "image/jpeg"
  ) {
    return await extractVisionText(
      buffer,
      "image/jpeg"
    );
  }

  /**
   * =======================================================
   * JPG
   * =======================================================
   */
  if (
    mimeType === "image/jpg"
  ) {
    return await extractVisionText(
      buffer,
      "image/jpeg"
    );
  }

  /**
   * =======================================================
   * PNG
   * =======================================================
   */
  if (
    mimeType === "image/png"
  ) {
    return await extractVisionText(
      buffer,
      "image/png"
    );
  }

  /**
   * =======================================================
   * UNSUPPORTED
   * =======================================================
   */
  throw new Error(
    `Unsupported file type: ${mimeType}. ` +
      "Supported formats are PDF, JPG, JPEG, and PNG."
  );
}

/**
 * =========================================================
 * EXPORTS
 * =========================================================
 */
module.exports = {
  extractDocumentText,
  extractPdfText,
  extractImageText: extractVisionText,
  DocumentExtractionError,
  classifyOcrError,
};