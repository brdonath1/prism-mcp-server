import { describe, expect, it, vi } from "vitest";
import { synthesizeViaProvider } from "../provider-adapters.js";
import type { RouteDecision } from "../route-types.js";

function decision(overrides: Partial<RouteDecision>): RouteDecision {
  return {
    surface: "synthesis_brief",
    taskClass: "synthesis-brief",
    provider: "openai",
    model: "gpt-5.5",
    transport: "openai_responses",
    authEnvVar: "OPENAI_API_KEY",
    reasoningSetting: null,
    qualityTier: "frontier",
    liveInvocationAllowed: true,
    fallbackChain: ["openai", "anthropic"],
    reason: "live-provider-route",
    ...overrides,
  };
}

describe("provider adapters", () => {
  it("calls the OpenAI Responses API and parses text/tokens without exposing the key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output_text: "live openai text",
      usage: { input_tokens: 11, output_tokens: 7 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({ provider: "openai", transport: "openai_responses" }),
      systemPrompt: "system instructions",
      userContent: "user input",
      maxTokens: 123,
      timeoutMs: 1000,
      env: { OPENAI_API_KEY: "openai-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: true,
      content: "live openai text",
      input_tokens: 11,
      output_tokens: 7,
      model: "gpt-5.5",
      transport: "openai_responses",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.headers.Authorization).toBe("Bearer openai-test-secret");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "gpt-5.5",
      input: [
        { role: "developer", content: "system instructions" },
        { role: "user", content: "user input" },
      ],
      max_output_tokens: 123,
    });
    expect(JSON.stringify(outcome)).not.toContain("openai-test-secret");
  });

  it("treats incomplete Responses API output as a provider failure", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output_text: "partial text",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      usage: { input_tokens: 11, output_tokens: 7 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({ provider: "openai", transport: "openai_responses" }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { OPENAI_API_KEY: "openai-test-secret" },
      fetchImpl,
    });

    expect(outcome).toEqual({
      success: false,
      error: "provider response incomplete (status=incomplete, reason=max_output_tokens)",
      error_code: "API_ERROR",
      failure_class: "validation",
    });
  });

  it("calls OpenAI-compatible chat providers for DeepSeek and parses the first message", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: "deepseek text" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 17, completion_tokens: 9 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "deepseek",
        model: "deepseek-v4-pro",
        transport: "openai_compatible_chat",
        authEnvVar: "DEEPSEEK_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { DEEPSEEK_API_KEY: "deepseek-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: true,
      content: "deepseek text",
      input_tokens: 17,
      output_tokens: 9,
      model: "deepseek-v4-pro",
      transport: "openai_compatible_chat",
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "deepseek-v4-pro",
      messages: [
        { role: "system", content: "system instructions" },
        { role: "user", content: "user input" },
      ],
    });
  });

  // S208: Cerebras rides the same OpenAI-compatible chat adapter as DeepSeek
  // but on its own base URL. Pinned so a future edit cannot quietly send
  // Cerebras traffic to the api.openai.com fallback branch.
  it("routes Cerebras to its own OpenAI-compatible chat base URL (S208)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: "cerebras text" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 21, completion_tokens: 5 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "cerebras",
        model: "zai-glm-4.7",
        transport: "openai_compatible_chat",
        authEnvVar: "CEREBRAS_API_KEY",
        fallbackChain: ["cerebras", "anthropic"],
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { CEREBRAS_API_KEY: "cerebras-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: true,
      content: "cerebras text",
      input_tokens: 21,
      output_tokens: 5,
      model: "zai-glm-4.7",
      transport: "openai_compatible_chat",
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.cerebras.ai/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer cerebras-test-secret");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "zai-glm-4.7",
      messages: [
        { role: "system", content: "system instructions" },
        { role: "user", content: "user input" },
      ],
    });
    // The OpenRouter-only request extensions must not leak onto Cerebras.
    expect(JSON.parse(init.body).usage).toBeUndefined();
    expect(JSON.parse(init.body).provider).toBeUndefined();
    expect(JSON.stringify(outcome)).not.toContain("cerebras-test-secret");
  });

  it("treats OpenAI-compatible length finishes as provider failures", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: "partial text" }, finish_reason: "length" }],
      usage: { prompt_tokens: 17, completion_tokens: 9 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "deepseek",
        model: "deepseek-v4-pro",
        transport: "openai_compatible_chat",
        authEnvVar: "DEEPSEEK_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { DEEPSEEK_API_KEY: "deepseek-test-secret" },
      fetchImpl,
    });

    expect(outcome).toEqual({
      success: false,
      error: "provider response did not stop cleanly (length)",
      error_code: "API_ERROR",
      failure_class: "validation",
    });
  });

  it("classifies provider AbortError exceptions as TIMEOUT", async () => {
    const abortError = Object.assign(new Error("This operation was aborted"), {
      name: "AbortError",
    });
    const fetchImpl = vi.fn().mockRejectedValue(abortError);

    const outcome = await synthesizeViaProvider({
      decision: decision({ provider: "openai", transport: "openai_responses" }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { OPENAI_API_KEY: "openai-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: false,
      error_code: "TIMEOUT",
    });
  });

  // Trimmed from a real Agent API response.
  const agentResponse = {
    object: "response",
    status: "completed",
    error: null,
    incomplete_details: null,
    model: "openai/gpt-6-luna",
    service_tier: "priority",
    output: [
      {
        type: "search_results",
        queries: ["What is the capital of Texas?"],
        results: [{ id: 1, url: "https://example.test/texas", snippet: "SEARCH SNIPPET TEXT" }],
      },
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Austin is the capital of Texas.[3]", annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 6274,
      output_tokens: 13,
      cost: { currency: "USD", total_cost: 0.00217, tool_calls_cost: 0.001 },
    },
  };

  async function callAgent(payload: unknown, status = 200) {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }));
    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "perplexity",
        model: "fast",
        transport: "perplexity_agent",
        authEnvVar: "PERPLEXITY_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      maxTokens: 123,
      env: { PERPLEXITY_API_KEY: "perplexity-test-secret" },
      fetchImpl,
    });
    return { outcome, fetchImpl };
  }

  it("calls the Perplexity Agent API and reports the measured cost", async () => {
    const { outcome, fetchImpl } = await callAgent(agentResponse);

    expect(outcome).toEqual({
      success: true,
      content: "Austin is the capital of Texas.[3]",
      input_tokens: 6274,
      output_tokens: 13,
      cost_usd: 0.00217,
      cost_unknown: false,
      model: "fast",
      transport: "perplexity_agent",
      stop_reason: "completed",
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.perplexity.ai/v1/agent");
    expect(init.headers.Authorization).toBe("Bearer perplexity-test-secret");
    expect(JSON.parse(init.body)).toEqual({
      effort: "fast",
      input: [
        { type: "message", role: "system", content: "system instructions" },
        { type: "message", role: "user", content: "user input" },
      ],
      max_output_tokens: 123,
      store: false,
    });
  });

  it.each([
    ["no cost", undefined, null],
    ["a non-USD cost", { currency: "EUR", total_cost: 1 }, null],
    ["a negative cost", { currency: "USD", total_cost: -1 }, null],
    ["a zero cost", { currency: "USD", total_cost: 0 }, 0],
  ])("handles %s from the Perplexity Agent API", async (_name, cost, expected) => {
    const { outcome } = await callAgent({
      ...agentResponse,
      usage: { input_tokens: 10, output_tokens: 2, cost },
    });
    expect(outcome).toMatchObject({ success: true, cost_usd: expected, cost_unknown: false });
  });

  it("marks Perplexity cost unknown without a cost or token counts", async () => {
    const { outcome } = await callAgent({ ...agentResponse, usage: {} });
    expect(outcome).toMatchObject({ success: true, cost_usd: null, cost_unknown: true });
  });

  it.each([
    [401, "AUTH"],
    [500, "API_ERROR"],
  ])("maps a Perplexity HTTP %i failure", async (status, errorCode) => {
    const { outcome } = await callAgent({ error: { message: "RAW PROVIDER TEXT" } }, status);
    expect(outcome).toEqual({
      success: false,
      error: `provider HTTP ${status}`,
      error_code: errorCode,
      failure_class: "http",
    });
  });

  it.each([
    ["status", { status: "SENSITIVE user@example.test" }],
    ["reason", { status: "incomplete", incomplete_details: { reason: "SENSITIVE user@example.test" } }],
  ])("does not repeat free text from the Perplexity %s field", async (_field, override) => {
    const { outcome } = await callAgent({ ...agentResponse, ...override });
    expect(outcome).toMatchObject({ success: false, failure_class: "validation" });
    expect(JSON.stringify(outcome)).toContain("unrecognized");
    expect(JSON.stringify(outcome)).not.toContain("SENSITIVE");
  });

  const message = (text: string, status: string) => ({
    type: "message",
    role: "assistant",
    status,
    content: [{ type: "output_text", text, annotations: [] }],
  });

  it("rejects a Perplexity response with any unfinished message", async () => {
    const { outcome } = await callAgent({
      ...agentResponse,
      output: [message("done", "completed"), message("partial", "incomplete")],
    });
    expect(outcome).toEqual({
      success: false,
      error: "provider response incomplete (message not completed)",
      error_code: "API_ERROR",
      failure_class: "validation",
    });
  });

  it("joins the text of completed Perplexity messages", async () => {
    const { outcome } = await callAgent({
      ...agentResponse,
      output: [message("first", "completed"), message("second", "completed")],
    });
    expect(outcome).toMatchObject({ success: true, content: "first\nsecond" });
  });

  it.each([
    ["incomplete", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, "max_output_tokens"],
    ["failed", { status: "failed" }, "status=failed"],
    ["missing status", { status: undefined }, "status missing"],
    ["completed with an error", { error: { message: "RAW PROVIDER TEXT" } }, "reported an error"],
    ["failed with an error", { status: "failed", error: { message: "RAW PROVIDER TEXT" } }, "reported an error"],
    ["empty text", { output: [agentResponse.output[0]] }, "empty text content"],
  ])("rejects a Perplexity response that is %s", async (_name, override, message) => {
    const { outcome } = await callAgent({ ...agentResponse, ...override });
    expect(outcome).toMatchObject({
      success: false,
      error_code: "API_ERROR",
      failure_class: "validation",
      error: expect.stringContaining(message),
    });
    expect(JSON.stringify(outcome)).not.toContain("RAW PROVIDER TEXT");
  });

  it("calls the xAI Responses API and parses response text", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output: [{
        content: [{ type: "output_text", text: "xai text" }],
      }],
      usage: { input_tokens: 23, output_tokens: 11 },
      status: "completed",
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "xai",
        model: "grok-4.3",
        transport: "xai_responses",
        authEnvVar: "XAI_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { XAI_API_KEY: "xai-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: true,
      content: "xai text",
      input_tokens: 23,
      output_tokens: 11,
      model: "grok-4.3",
      transport: "xai_responses",
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.x.ai/v1/responses");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "grok-4.3",
      store: false,
    });
  });

  it("calls Gemini generateContent and parses candidate parts", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{
        content: { parts: [{ text: "gemini text" }] },
        finishReason: "STOP",
      }],
      usageMetadata: { promptTokenCount: 19, candidatesTokenCount: 8 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "gemini",
        model: "gemini-3.1-pro-preview",
        transport: "gemini_generate_content",
        authEnvVar: "GEMINI_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      maxTokens: 456,
      env: { GEMINI_API_KEY: "gemini-test-secret" },
      fetchImpl,
    });

    expect(outcome).toMatchObject({
      success: true,
      content: "gemini text",
      input_tokens: 19,
      output_tokens: 8,
      model: "gemini-3.1-pro-preview",
      transport: "gemini_generate_content",
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent",
    );
    expect(init.headers["x-goog-api-key"]).toBe("gemini-test-secret");
    expect(JSON.parse(init.body)).toMatchObject({
      systemInstruction: { parts: [{ text: "system instructions" }] },
      contents: [{ role: "user", parts: [{ text: "user input" }] }],
      generationConfig: { maxOutputTokens: 456 },
    });
  });

  it("treats Gemini MAX_TOKENS finishes as provider failures", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{
        content: { parts: [{ text: "partial gemini text" }] },
        finishReason: "MAX_TOKENS",
      }],
      usageMetadata: { promptTokenCount: 19, candidatesTokenCount: 8 },
    }), { status: 200 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({
        provider: "gemini",
        model: "gemini-3.1-pro-preview",
        transport: "gemini_generate_content",
        authEnvVar: "GEMINI_API_KEY",
      }),
      systemPrompt: "system instructions",
      userContent: "user input",
      env: { GEMINI_API_KEY: "gemini-test-secret" },
      fetchImpl,
    });

    expect(outcome).toEqual({
      success: false,
      error: "provider response did not stop cleanly (MAX_TOKENS)",
      error_code: "API_ERROR",
      failure_class: "validation",
    });
  });

  it("returns DISABLED when the selected provider key is absent", async () => {
    const fetchImpl = vi.fn();

    const outcome = await synthesizeViaProvider({
      decision: decision({ authEnvVar: "OPENAI_API_KEY" }),
      systemPrompt: "system",
      userContent: "user",
      env: {},
      fetchImpl,
    });

    expect(outcome).toEqual({
      success: false,
      error: "OPENAI_API_KEY not configured",
      error_code: "DISABLED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sanitizes provider errors before returning them", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { message: "bad auth openai-test-secret" },
    }), { status: 401 }));

    const outcome = await synthesizeViaProvider({
      decision: decision({ authEnvVar: "OPENAI_API_KEY" }),
      systemPrompt: "system",
      userContent: "user",
      env: { OPENAI_API_KEY: "openai-test-secret" },
      fetchImpl,
    });

    expect(outcome).toEqual({
      success: false,
      error: "provider HTTP 401",
      error_code: "AUTH",
      failure_class: "http",
    });
    expect(JSON.stringify(outcome)).not.toContain("openai-test-secret");
    expect(JSON.stringify(outcome)).not.toContain("bad auth");
  });
});

describe("provider usage cost precedence (telemetry honesty)", () => {
  async function xai(usage: Record<string, unknown> | undefined) {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: "xai text" }] }],
      status: "completed",
      ...(usage ? { usage } : {}),
    }), { status: 200 }));
    return synthesizeViaProvider({
      decision: decision({ provider: "xai", model: "grok-4.7", transport: "xai_responses", authEnvVar: "XAI_API_KEY" }),
      systemPrompt: "s",
      userContent: "u",
      env: { XAI_API_KEY: "xai-test-secret" },
      fetchImpl,
    });
  }

  it("xAI: measured cost_in_usd_ticks wins and is carried as cost_usd", async () => {
    expect(await xai({ input_tokens: 10, cost_in_usd_ticks: 250_000_000 })).toMatchObject({
      success: true, cost_usd: 0.025, cost_unknown: false,
    });
  });

  it("xAI: partial usage without measured cost is cost unknown, both counts allow an estimate", async () => {
    expect(await xai({ output_tokens: 5 })).toMatchObject({ cost_usd: null, cost_unknown: true });
    expect(await xai(undefined)).toMatchObject({ cost_usd: null, cost_unknown: true });
    expect(await xai({ input_tokens: 10, output_tokens: 5 })).toMatchObject({ cost_usd: null, cost_unknown: false });
  });

  it("Gemini: thoughtsTokenCount is added to output tokens; missing candidates count is cost unknown", async () => {
    const run = async (usageMetadata: Record<string, number>) => synthesizeViaProvider({
      decision: decision({ provider: "gemini", model: "gemini-4-carbon", transport: "gemini_generate_content", authEnvVar: "GEMINI_API_KEY" }),
      systemPrompt: "s",
      userContent: "u",
      env: { GEMINI_API_KEY: "gem-test-secret" },
      fetchImpl: vi.fn().mockResolvedValue(new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "g" }] }, finishReason: "STOP" }],
        usageMetadata,
      }), { status: 200 })),
    });
    expect(await run({ promptTokenCount: 19, candidatesTokenCount: 8, thoughtsTokenCount: 100 }))
      .toMatchObject({ input_tokens: 19, output_tokens: 108, cost_unknown: false });
    expect(await run({ promptTokenCount: 19, thoughtsTokenCount: 100 }))
      .toMatchObject({ cost_unknown: true });
  });
});
