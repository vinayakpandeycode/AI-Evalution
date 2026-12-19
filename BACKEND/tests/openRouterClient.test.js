
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  OpenRouterError,
  requestChat,
  resetModelCache,
} = require("../utils/openRouterClient");

// Restore environment variables safely.
function restoreEnv(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

// Shared setup for tests.
function setupTest(t) {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;

  resetModelCache();

  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";

  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv("OPENROUTER_API_KEY", originalKey);
    restoreEnv("OPENROUTER_MODEL", originalModel);
    resetModelCache();
  });
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function modelsResponse() {
  return jsonResponse({
    data: [
      {
        id: "openrouter/free",
        architecture: { modality: "text+image->text" },
      },
    ],
  });
}

// 1. Normalize text and text-block completion content.
test("normalizes text and text-block completion content", async (t) => {
  setupTest(t);

  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return modelsResponse();
    }

    return jsonResponse({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: [
              { type: "text", text: "Validated response" },
            ],
          },
        },
      ],
    });
  };

  const text = await requestChat({
    messages: [{ role: "user", content: "test" }],
  });

  assert.equal(text, "Validated response");
});

// 2. Authentication failures must not expose sensitive details.
test(
  "surfaces authentication failures without provider response or credential details",
  async (t) => {
    setupTest(t);

    let requests = 0;

    global.fetch = async (url) => {
      if (String(url).endsWith("/models")) {
        return modelsResponse();
      }

      requests += 1;

      return jsonResponse(
        {
          error: {
            message: "provider detail must not leak",
          },
        },
        401
      );
    };

    await assert.rejects(
      requestChat({
        messages: [{ role: "user", content: "test" }],
      }),
      (error) => {
        assert.ok(error instanceof OpenRouterError);
        assert.equal(error.status, 503);
        assert.doesNotMatch(
          error.message,
          /provider detail|test-key/
        );
        return true;
      }
    );

    assert.equal(requests, 1);
  }
);

// 3. Retry transient network failures.
test(
  "retries transient OpenRouter network failures without exposing provider details",
  async (t) => {
    setupTest(t);

    let completionRequests = 0;

    global.fetch = async (url) => {
      if (String(url).endsWith("/models")) {
        return modelsResponse();
      }

      completionRequests += 1;

      if (completionRequests === 1) {
        throw new Error("private network error");
      }

      return jsonResponse({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "Recovered" },
          },
        ],
      });
    };

    const text = await requestChat({
      messages: [{ role: "user", content: "test" }],
    });

    assert.equal(text, "Recovered");
    assert.equal(completionRequests, 2);
  }
);

// 4. Retry transient non-JSON responses.
test("retries a transient non-JSON OpenRouter response", async (t) => {
  setupTest(t);

  let completionRequests = 0;

  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return modelsResponse();
    }

    completionRequests += 1;

    if (completionRequests === 1) {
      return new Response(
        "upstream gateway temporarily unavailable",
        {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }
      );
    }

    return jsonResponse({
      choices: [
        {
          finish_reason: "stop",
          message: { content: "Recovered" },
        },
      ],
    });
  };

  const text = await requestChat({
    messages: [{ role: "user", content: "test" }],
  });

  assert.equal(text, "Recovered");
  assert.equal(completionRequests, 2);
});

// 5. Do not expose repeated non-JSON provider response bodies.
test(
  "reports only safe metadata when OpenRouter repeatedly returns non-JSON",
  async (t) => {
    setupTest(t);

    let completionRequests = 0;

    global.fetch = async (url) => {
      if (String(url).endsWith("/models")) {
        return modelsResponse();
      }

      completionRequests += 1;

      return new Response("private upstream body", {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
      });
    };

    await assert.rejects(
      requestChat({
        messages: [{ role: "user", content: "test" }],
      }),
      (error) => {
        assert.equal(
          error.code,
          "malformed_provider_response"
        );

        assert.match(
          error.message,
          /HTTP 200, content-type text\/html/
        );

        assert.doesNotMatch(
          error.message,
          /private upstream body/
        );

        return true;
      }
    );

    assert.equal(completionRequests, 2);
  }
);

// 6. Missing credentials must not trigger network requests.
test(
  "reports missing backend credentials without making a network request",
  async (t) => {
    const originalFetch = global.fetch;
    const originalKey = process.env.OPENROUTER_API_KEY;

    resetModelCache();

    t.after(() => {
      global.fetch = originalFetch;
      restoreEnv("OPENROUTER_API_KEY", originalKey);
      resetModelCache();
    });

    delete process.env.OPENROUTER_API_KEY;

    let requests = 0;

    global.fetch = async () => {
      requests += 1;
      throw new Error("Network should not be called");
    };

    await assert.rejects(
      requestChat({
        messages: [{ role: "user", content: "test" }],
      }),
      (error) => {
        assert.equal(error.code, "missing_credentials");
        assert.equal(error.status, 503);
        return true;
      }
    );

    assert.equal(requests, 0);
  }
);
