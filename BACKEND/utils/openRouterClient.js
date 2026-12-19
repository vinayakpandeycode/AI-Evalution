
require("dotenv").config();

const OpenAI = require("openai");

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

function getProvider() {
  const provider = (process.env.AI_PROVIDER || "openrouter")
    .trim()
    .toLowerCase();

  if (!["openai", "openrouter"].includes(provider)) {
    throw new OpenRouterError(
      "AI_PROVIDER must be either openai or openrouter.",
      503,
      "invalid_provider"
    );
  }

  return provider;
}

function getTextModel() {
  return getProvider() === "openai"
    ? process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini"
    : process.env.OPENROUTER_MODEL?.trim() || "openrouter/free";
}

function getVisionModel() {
  return getProvider() === "openai"
    ? process.env.OPENAI_VISION_MODEL?.trim() ||
        process.env.OPENAI_MODEL?.trim() ||
        "gpt-4.1-mini"
    : process.env.OPENROUTER_VISION_MODEL?.trim() ||
        "particle-ai/particle-1:free";
}

function getApiKey() {
  const provider = getProvider();

  const key =
    provider === "openai"
      ? process.env.OPENAI_API_KEY?.trim()
      : process.env.OPENROUTER_API_KEY?.trim();

  if (!key) {
    throw new OpenRouterError(
      `${
        provider === "openai"
          ? "OPENAI_API_KEY"
          : "OPENROUTER_API_KEY"
      } is not configured on the backend.`,
      503,
      "missing_credentials"
    );
  }

  return key;
}

function extractMessageText(content) {
  if (typeof content === "string") {
    return content.trim();
  }

  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part?.text === "string" ? part.text : ""
      )
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  return "";
}

function normalizeProviderError(error, provider) {
  if (error instanceof OpenRouterError) {
    return error;
  }

  const status = Number(
    error?.status || error?.statusCode || 0
  );

  if (
    error?.name === "AbortError" ||
    error?.name === "APIConnectionTimeoutError"
  ) {
    return new OpenRouterError(
      `${provider} request timed out.`,
      504,
      "timeout"
    );
  }

  if (status === 401 || status === 403) {
    return new OpenRouterError(
      `${provider} rejected the backend credentials or model access.`,
      503,
      `http_${status}`
    );
  }

  if (status === 429) {
    return new OpenRouterError(
      `${provider} rate limit or API quota was reached.`,
      503,
      "http_429"
    );
  }

  if (status >= 500) {
    return new OpenRouterError(
      `${provider} service is temporarily unavailable.`,
      502,
      `http_${status}`
    );
  }

  if (status >= 400) {
    return new OpenRouterError(
      `${provider} rejected the request (HTTP ${status}).`,
      502,
      `http_${status}`
    );
  }

  return new OpenRouterError(
    `Could not complete the ${provider} request.`,
    502,
    "network_error"
  );
}

async function requestOpenRouter({
  messages,
  model,
  temperature,
  maxTokens,
  responseFormat,
  timeoutMs,
}) {
  const apiKey = getApiKey();

  const supported = await verifyOpenRouterModel(model, "text");

  if (!supported) {
    throw new OpenRouterError(
      "The configured OpenRouter model is not listed as supporting text input.",
      503,
      "unsupported_text_model"
    );
  }

  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();

      const timeout = setTimeout(
        () => controller.abort(),
        timeoutMs
      );

      let response;

      try {
        response = await fetch(API_URL, {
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

          body: JSON.stringify({
            model,
            messages,
            temperature,
            max_tokens: maxTokens,

            ...(String(model)
              .toLowerCase()
              .startsWith("nvidia/nemotron-3.5-super-vl")
              ? {
                  reasoning: {
                    enabled: false,
                  },
                }
              : {}),

            ...(responseFormat
              ? { response_format: responseFormat }
              : {}),
          }),

          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      let responseText;

      try {
        responseText = await response.text();
      } catch {
        throw new OpenRouterError(
          "Could not read the OpenRouter response.",
          502,
          "response_read_error"
        );
      }

      let payload;

      try {
        payload = JSON.parse(responseText);
      } catch {
        if (!response.ok) {
          throw normalizeProviderError(
            {
              status: response.status,
              message: responseText.slice(0, 1000),
            },
            "OpenRouter"
          );
        }

        throw new OpenRouterError(
          `OpenRouter returned a non-JSON response (HTTP ${response.status}, content-type ${
            response.headers.get("content-type")?.split(";")[0].trim() || "unknown"
          }).`,
          502,
          "malformed_provider_response"
        );
      }

      if (!response.ok) {
        throw normalizeProviderError(
          {
            status: response.status,
            message:
              payload?.error?.message ||
              payload?.message ||
              JSON.stringify(payload),
          },
          "OpenRouter"
        );
      }

      const choice = payload?.choices?.[0];

      const text = extractMessageText(
        choice?.message?.content
      );

      if (choice?.finish_reason === "length") {
        throw new OpenRouterError(
          "OpenRouter reached the configured model output limit. Reduce the prompt size, split the task into smaller requests, or adjust the output token limit.",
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
      lastError = normalizeProviderError(
        error,
        "OpenRouter"
      );

      const retryable =
        lastError.code === "timeout" ||
        lastError.code === "network_error" ||
        lastError.code === "malformed_provider_response" ||
        lastError.code?.startsWith("http_5");

      if (!retryable || attempt === 1) {
        throw lastError;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 600)
      );
    }
  }

  throw lastError;
}

async function requestOpenAI({
  messages,
  model,
  temperature,
  maxTokens,
  responseFormat,
  timeoutMs,
}) {
  const apiKey = getApiKey();

  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const client = new OpenAI({
        apiKey,
        timeout: timeoutMs,
        maxRetries: 0,
      });

      const response =
        await client.chat.completions.create({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,

          ...(responseFormat
            ? { response_format: responseFormat }
            : {}),
        });

      const choice = response?.choices?.[0];

      const text = extractMessageText(
        choice?.message?.content
      );

      if (choice?.finish_reason === "length") {
        throw new OpenRouterError(
          "OpenAI reached the configured model output limit.",
          502,
          "truncated_response"
        );
      }

      if (!text) {
        throw new OpenRouterError(
          "OpenAI returned an empty or unsupported response.",
          502,
          "empty_response"
        );
      }

      return text;
    } catch (error) {
      lastError = normalizeProviderError(
        error,
        "OpenAI"
      );

      const retryable =
        lastError.code === "timeout" ||
        lastError.code === "network_error" ||
        lastError.code?.startsWith("http_5");

      if (!retryable || attempt === 1) {
        throw lastError;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 600)
      );
    }
  }

  throw lastError;
}

async function requestChat({
  messages,
  model = getTextModel(),
  temperature = 0.1,
  maxTokens =
    Number(process.env.OPENROUTER_MAX_TOKENS) || 4000,
  responseFormat,
  timeoutMs = 60000,
}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new OpenRouterError(
      "A non-empty messages array is required.",
      400,
      "invalid_messages"
    );
  }

  const provider = getProvider();

  if (provider === "openai") {
    return requestOpenAI({
      messages,
      model,
      temperature,
      maxTokens,
      responseFormat,
      timeoutMs,
    });
  }

  return requestOpenRouter({
    messages,
    model,
    temperature,
    maxTokens,
    responseFormat,
    timeoutMs,
  });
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
        "AI provider returned invalid JSON.",
        502,
        "invalid_json"
      );
    }

    try {
      return JSON.parse(
        cleaned.slice(start, end + 1)
      );
    } catch {
      throw new OpenRouterError(
        "AI provider returned invalid JSON.",
        502,
        "invalid_json"
      );
    }
  }
}

async function requestJson(options) {
  const text = await requestChat({
    ...options,

    responseFormat:
      options.responseFormat || {
        type: "json_object",
      },
  });

  return parseJsonResponse(text);
}

let modelsCache;
let modelsCacheExpires = 0;

function resetModelCache() {
  modelsCache = undefined;
  modelsCacheExpires = 0;
}

async function verifyOpenRouterModel(
  model,
  capability
) {
  if (!["text", "vision"].includes(capability)) {
    throw new Error("Unsupported model capability.");
  }

  if (
    modelsCache &&
    modelsCacheExpires > Date.now()
  ) {
    return isCapabilitySupported(
      modelsCache,
      model,
      capability
    );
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
      `Could not verify the configured OpenRouter model capabilities. HTTP ${response.status}.`,
      502,
      "model_capability_lookup_failed"
    );
  }

  let payload;

  try {
    payload = await response.json();
  } catch {
    throw new OpenRouterError(
      "OpenRouter returned an invalid model list response.",
      502,
      "model_capability_lookup_failed"
    );
  }

  modelsCache = Array.isArray(payload.data)
    ? payload.data
    : [];

  modelsCacheExpires =
    Date.now() + 5 * 60 * 1000;

  return isCapabilitySupported(
    modelsCache,
    model,
    capability
  );
}

function isCapabilitySupported(
  models,
  model,
  capability
) {
  const selected = models.find(
    (entry) => entry.id === model
  );

  if (!selected) {
    return false;
  }

  const modality = String(
    selected.architecture?.modality || ""
  ).toLowerCase();

  return capability === "vision"
    ? modality.includes("image")
    : modality.includes("text");
}

async function verifyModelCapability(
  model,
  capability
) {
  if (!["text", "vision"].includes(capability)) {
    throw new Error("Unsupported model capability.");
  }

  if (getProvider() === "openai") {
    const configuredModels = [
      getTextModel(),
      getVisionModel(),
    ];

    return configuredModels.includes(model);
  }

  return verifyOpenRouterModel(
    model,
    capability
  );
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
  resetModelCache,
};
