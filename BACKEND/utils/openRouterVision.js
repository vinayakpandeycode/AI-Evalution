
const {
  getVisionModel,
  requestChat,
  verifyModelCapability,
} = require("./openRouterClient");

function getVisionMaxTokens() {
  const configured =
    process.env.OPENROUTER_VISION_MAX_TOKENS ||
    process.env.OPENROUTER_MAX_TOKENS;

  const maxTokens = Number(configured) || 8000;

  if (
    !Number.isInteger(maxTokens) ||
    maxTokens < 1000 ||
    maxTokens > 64000
  ) {
    throw new Error(
      "OPENROUTER_VISION_MAX_TOKENS must be an integer between 1000 and 64000."
    );
  }

  return maxTokens;
}

async function extractImageText(
  buffer,
  mimeType = "image/jpeg"
) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error("Invalid image buffer.");
  }

  if (
    !["image/jpeg", "image/jpg", "image/png"].includes(
      mimeType
    )
  ) {
    throw new Error("Unsupported image MIME type.");
  }

  const model = getVisionModel();

  const supported = await verifyModelCapability(
    model,
    "vision"
  );

  if (!supported) {
    throw new Error(
      "The configured OpenRouter vision model is not listed as supporting image input."
    );
  }

  const imageMimeType =
    mimeType === "image/jpg"
      ? "image/jpeg"
      : mimeType;

  return requestChat({
    model,
    temperature: 0,
    maxTokens: getVisionMaxTokens(),
    timeoutMs: 90000,

    messages: [
      {
        role: "system",
        content:
          "You are a high-accuracy document OCR assistant. " +
          "Transcribe only visibly present text. " +
          "Preserve original wording, question numbering, " +
          "line order, equations, symbols, and page structure. " +
          "Use [unclear] for unreadable spans. " +
          "Never infer, solve, summarize, or complete missing text.",
      },

      {
        role: "user",

        content: [
          {
            type: "text",

            text:
              "Extract all readable text from this document page. " +
              "Preserve headings, question numbers, subquestions, " +
              "mathematical expressions, and original reading order. " +
              "Return only the extracted text.",
          },

          {
            type: "image_url",

            image_url: {
              url: `data:${imageMimeType};base64,${buffer.toString(
                "base64"
              )}`,
            },
          },
        ],
      },
    ],
  });
}

module.exports = {
  extractImageText,
};
