const test = require("node:test");
const assert = require("node:assert/strict");
const {
  OpenRouterError,
  requestChat,
} = require("../utils/openRouterClient");

test("normalizes text and text-block completion content", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  t.after(() => {
    global.fetch = originalFetch;
    process.env.OPENROUTER_API_KEY = originalKey;
  });
  process.env.OPENROUTER_API_KEY = "test-key";
  global.fetch = async (url) =>
    new Response(
      JSON.stringify(
        String(url).endsWith("/models")
          ? {
              data: [
                {
                  id: "openrouter/free",
                  architecture: { modality: "text+image->text" },
                },
              ],
            }
          : {
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: [{ type: "text", text: "Validated response" }],
                  },
                },
              ],
            }
      ),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  const text = await requestChat({
    messages: [{ role: "user", content: "test" }],
  });
  assert.equal(text, "Validated response");
});

test("surfaces authentication failures without provider response or credential details", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  t.after(() => {
    global.fetch = originalFetch;
    process.env.OPENROUTER_API_KEY = originalKey;
  });
  process.env.OPENROUTER_API_KEY = "test-key";
  let requests = 0;
  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "openrouter/free",
              architecture: { modality: "text+image->text" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    requests += 1;
    return new Response(
      JSON.stringify({ error: { message: "provider detail must not leak" } }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  };

  await assert.rejects(
    requestChat({ messages: [{ role: "user", content: "test" }] }),
    (error) => {
      assert.ok(error instanceof OpenRouterError);
      assert.equal(error.status, 503);
      assert.doesNotMatch(error.message, /provider detail|test-key/);
      return true;
    }
  );
  assert.equal(requests, 1);
});

test("retries transient OpenRouter network failures without exposing provider details", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  t.after(() => {
    global.fetch = originalFetch;
    process.env.OPENROUTER_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  });
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  let completionRequests = 0;
  global.fetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [{
            id: "openrouter/free",
            architecture: { modality: "text->text" },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    completionRequests += 1;
    if (completionRequests === 1) throw new Error("private network error");
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "Recovered" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const text = await requestChat({
    messages: [{ role: "user", content: "test" }],
  });
  assert.equal(text, "Recovered");
  assert.equal(completionRequests, 2);
});

test("reports missing backend credentials without making a network request", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  });
  delete process.env.OPENROUTER_API_KEY;
  global.fetch = async () => {
    throw new Error("Network should not be called");
  };

  await assert.rejects(
    requestChat({ messages: [{ role: "user", content: "test" }] }),
    (error) => {
      assert.equal(error.code, "missing_credentials");
      assert.equal(error.status, 503);
      return true;
    }
  );
});
