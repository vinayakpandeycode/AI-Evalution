require("dotenv").config();

const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODELS_URL = "https://openrouter.ai/api/v1/models";

class OpenRouterError extends Error {
  constructor(message, status = 502, code = "provider_error") {
    super(message);
    this.name = "OpenRouterError";
    this.status = status;
    this.code = code;
  }
}

function getApiKey() {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) {
    throw new OpenRouterError(
      "OPENROUTER_API_KEY is not configured on the backend.",
      503,
      "missing_credentials"
    );
  }
  return key;
}

function getTextModel() {
  return process.env.OPENROUTER_MODEL?.trim() || "openrouter/free";
}

function getVisionModel() {
  return (
    process.env.OPENROUTER_VISION_MODEL?.trim() ||
    "particle-ai/particle-1:free"
  );
}

function extractMessageText(content) {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  return "";
}

async function requestChat({
  messages,
  model = getTextModel(),
  temperature = 0.1,
  maxTokens = 4000,
  responseFormat,
  timeoutMs = 60000,
}) {
  const apiKey = getApiKey();
  const textSupported = await verifyModelCapability(model, "text");
  if (!textSupported) {
    throw new OpenRouterError(
      "The configured OpenRouter model is not listed as supporting text input.",
      503,
      "unsupported_text_model"
    );
  }
  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const requestBody = {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
      };
      if (responseFormat) requestBody.response_format = responseFormat;

      const response = await fetch(API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer":
            process.env.CLIENT_URL ||
            process.env.FRONTEND_URL ||
            "http://localhost:5173",
          "X-Title": "AI-EvaluAIte",
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new OpenRouterError(
          "OpenRouter returned a malformed response.",
          502,
          "malformed_provider_response"
        );
      }

      if (!response.ok) {
        const status =
          response.status === 401 || response.status === 403
            ? 503
            : response.status === 429
              ? 503
              : 502;
        const message =
          response.status === 401 || response.status === 403
            ? "OpenRouter rejected the backend credentials or model access."
            : response.status === 429
              ? "OpenRouter rate limit or quota was reached."
              : `OpenRouter request failed with status ${response.status}.`;
        throw new OpenRouterError(message, status, `http_${response.status}`);
      }

      const choice = payload?.choices?.[0];
      const text = extractMessageText(choice?.message?.content);
      if (choice?.finish_reason === "length") {
        throw new OpenRouterError(
          "OpenRouter response was truncated by the token limit.",
          502,
          "truncated_response"
        );
      }
      if (!text) {
        throw new OpenRouterError(
          "OpenRouter returned an empty or unsupported response.",
          502,
          "empty_response"
        );
      }
      return text;
    } catch (error) {
      lastError = error instanceof OpenRouterError
        ? error
        : error.name === "AbortError"
          ? new OpenRouterError(
              "OpenRouter request timed out.",
              504,
              "timeout"
            )
          : new OpenRouterError(
              "Could not complete the OpenRouter request.",
              502,
              "network_error"
            );

      const retryable =
        lastError.code === "timeout" ||
        lastError.code === "network_error" ||
        lastError.code === "http_429" ||
        lastError.code?.startsWith("http_5");
      if (!retryable || attempt === 1) throw lastError;
      await new Promise((resolve) => setTimeout(resolve, 600));
    } finally {
      clearTimeout(timeout);
    }
  }

  throw lastError;
}

function parseJsonResponse(text) {
  const cleaned = String(text)
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) {
      throw new OpenRouterError(
        "OpenRouter returned invalid JSON.",
        502,
        "invalid_json"
      );
    }
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      throw new OpenRouterError(
        "OpenRouter returned invalid JSON.",
        502,
        "invalid_json"
      );
    }
  }
}

async function requestJson(options) {
  const text = await requestChat({
    ...options,
    responseFormat: options.responseFormat || { type: "json_object" },
  });
  return parseJsonResponse(text);
}

let modelsCache;
let modelsCacheExpires = 0;

async function verifyModelCapability(model, capability) {
  if (!["text", "vision"].includes(capability)) {
    throw new Error("Unsupported model capability.");
  }
  if (modelsCache && modelsCacheExpires > Date.now()) {
    return isCapabilitySupported(modelsCache, model, capability);
  }

  let response;
  try {
    response = await fetch(MODELS_URL, {
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new OpenRouterError(
      "Could not verify the configured OpenRouter model capabilities.",
      502,
      "model_capability_lookup_failed"
    );
  }
  if (!response.ok) {
    throw new OpenRouterError(
      "Could not verify the configured OpenRouter model capabilities.",
      502,
      "model_capability_lookup_failed"
    );
  }
  const payload = await response.json();
  modelsCache = payload.data || [];
  modelsCacheExpires = Date.now() + 5 * 60 * 1000;
  return isCapabilitySupported(modelsCache, model, capability);
}

function isCapabilitySupported(models, model, capability) {
  const selected = models.find((entry) => entry.id === model);
  if (!selected) return false;
  const modality = String(selected.architecture?.modality || "").toLowerCase();
  return capability === "vision"
    ? modality.includes("image")
    : modality.includes("text");
}

module.exports = {
  OpenRouterError,
  extractMessageText,
  getTextModel,
  getVisionModel,
  parseJsonResponse,
  requestChat,
  requestJson,
  verifyModelCapability,
};
