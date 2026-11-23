const {
  getVisionModel,
  requestChat,
  verifyModelCapability,
} = require("./openRouterClient");

async function extractImageText(buffer, mimeType = "image/jpeg") {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error("Invalid image buffer.");
  }
  if (!["image/jpeg", "image/jpg", "image/png"].includes(mimeType)) {
    throw new Error("Unsupported image MIME type.");
  }

  const model = getVisionModel();
  const supported = await verifyModelCapability(model, "vision");
  if (!supported) {
    throw new Error(
      "The configured OpenRouter vision model is not listed as supporting image input."
    );
  }

  const imageMimeType = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
  return requestChat({
    model,
    temperature: 0,
    maxTokens: 6000,
    timeoutMs: 60000,
    messages: [
      {
        role: "system",
        content:
          "Transcribe only visibly present text. Preserve original wording, question numbering, line order, equations, and page structure. Use [unclear] for unreadable spans; never infer or complete missing text.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "Transcribe the readable text from this page. Do not solve, summarize, or add content.",
          },
          {
            type: "image_url",
            image_url: {
              url: `data:${imageMimeType};base64,${buffer.toString("base64")}`,
            },
          },
        ],
      },
    ],
  });
}

module.exports = { extractImageText };
