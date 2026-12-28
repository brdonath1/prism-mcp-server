/**
 * brief-417 Phase 3c-A: per-call-site routing tests for synthesize().
 *
 * The cc_subprocess wrapper and the underlying Anthropic client are both
 * mocked at module level so the tests exercise the routing logic in isolation
 * (no network, no SDK subprocess). The tests assert which transport was
 * selected and which model was passed, plus the automatic fallback path.
 */

// Set required env BEFORE imports — config.ts reads at module load time.
process.env.GITHUB_PAT = process.env.GITHUB_PAT || "test-dummy-pat";
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "test-dummy-anthropic";

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the cc_subprocess wrapper so we can assert call arguments + force
// success/failure outcomes deterministically.
vi.mock("../cc-subprocess.js", () => ({
  synthesizeViaCcSubprocess: vi.fn(),
}));

// Mock the Anthropic SDK so the messages_api branch never makes a real
// network call. The mock returns a fixed text payload so success cases assert
// content/tokens/model passthrough.
const mockMessagesCreate = vi.fn();
vi.mock("@anthropic-ai/sdk", () => {
  return {
    default: vi.fn().mockImplementation(() => ({
      messages: { create: mockMessagesCreate },
    })),
  };
});

import { synthesize, resolveCallSiteRouting } from "../client.js";
import { synthesizeViaCcSubprocess } from "../cc-subprocess.js";
import { SYNTHESIS_MODEL_ID } from "../../models.js";
import { resolveSynthesisMeteredFallback } from "../../config.js";
import { logger } from "../../utils/logger.js";

const mockSubprocess = vi.mocked(synthesizeViaCcSubprocess);

const ENV_KEYS_TO_RESET = [
  "SYNTHESIS_PDU_TRANSPORT",
  "SYNTHESIS_PDU_MODEL",
  "SYNTHESIS_DRAFT_TRANSPORT",
  "SYNTHESIS_DRAFT_MODEL",
  "SYNTHESIS_BRIEF_TRANSPORT",
  "SYNTHESIS_BRIEF_MODEL",
  "LLM_ROUTING_ENABLED",
  "LLM_ROUTING_DRY_RUN",
  "LLM_ROUTING_ALLOWED_PROVIDERS",
  "LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER",
  "OPENAI_API_KEY",
  "SYNTHESIS_METERED_FALLBACK",
];

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS_TO_RESET) delete process.env[key];

  // Default Messages API mock: success with deterministic payload.
  mockMessagesCreate.mockResolvedValue({
    content: [{ type: "text", text: "## architecture.md\n\nbody" }],
    usage: { input_tokens: 100, output_tokens: 50 },
  });

  // Default subprocess mock: success — individual tests override.
  mockSubprocess.mockResolvedValue({
    success: true,
    content: "## architecture.md\n\nfrom cc_subprocess",
    input_tokens: 80,
    output_tokens: 40,
    model: "claude-sonnet-5",
  });
});

afterEach(() => {
  for (const key of ENV_KEYS_TO_RESET) delete process.env[key];
  vi.unstubAllGlobals();
});

describe("resolveCallSiteRouting — env var resolution", () => {
  it("defaults to messages_api + SYNTHESIS_MODEL when no env set", () => {
    const r = resolveCallSiteRouting("pdu");
    expect(r.transport).toBe("messages_api");
    expect(r.model).toBe(SYNTHESIS_MODEL_ID); // SYNTHESIS_MODEL default
    expect(r.modelOverridden).toBe(false);
  });

  it("reads SYNTHESIS_PDU_TRANSPORT=cc_subprocess", () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    const r = resolveCallSiteRouting("pdu");
    expect(r.transport).toBe("cc_subprocess");
  });

  it("reads SYNTHESIS_PDU_MODEL override", () => {
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
    const r = resolveCallSiteRouting("pdu");
    expect(r.model).toBe("claude-sonnet-5");
    expect(r.modelOverridden).toBe(true);
  });

  it("ignores unknown SYNTHESIS_PDU_TRANSPORT values, falling back to messages_api", () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "carrier-pigeon";
    const r = resolveCallSiteRouting("pdu");
    expect(r.transport).toBe("messages_api");
  });

  it("defaults to messages_api + SYNTHESIS_MODEL when no env set (callSite=draft)", () => {
    const r = resolveCallSiteRouting("draft");
    expect(r.transport).toBe("messages_api");
    expect(r.modelOverridden).toBe(false);
  });

  it("reads SYNTHESIS_DRAFT_TRANSPORT=cc_subprocess", () => {
    process.env.SYNTHESIS_DRAFT_TRANSPORT = "cc_subprocess";
    const r = resolveCallSiteRouting("draft");
    expect(r.transport).toBe("cc_subprocess");
  });

  it("reads SYNTHESIS_DRAFT_MODEL override", () => {
    process.env.SYNTHESIS_DRAFT_MODEL = "claude-sonnet-5";
    const r = resolveCallSiteRouting("draft");
    expect(r.model).toBe("claude-sonnet-5");
    expect(r.modelOverridden).toBe(true);
  });

  it("uses per-call-site env namespace (DRAFT vs PDU vs BRIEF)", () => {
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
    process.env.SYNTHESIS_BRIEF_MODEL = "claude-haiku-4-5";
    expect(resolveCallSiteRouting("pdu").model).toBe("claude-sonnet-5");
    expect(resolveCallSiteRouting("brief").model).toBe("claude-haiku-4-5");
    expect(resolveCallSiteRouting("draft").model).toBe(SYNTHESIS_MODEL_ID);
  });

  it("defaults to messages_api + SYNTHESIS_MODEL when no env set (callSite=brief)", () => {
    const r = resolveCallSiteRouting("brief");
    expect(r.transport).toBe("messages_api");
    expect(r.model).toBe(SYNTHESIS_MODEL_ID); // SYNTHESIS_MODEL default
    expect(r.modelOverridden).toBe(false);
  });

  it("reads SYNTHESIS_BRIEF_TRANSPORT=cc_subprocess", () => {
    process.env.SYNTHESIS_BRIEF_TRANSPORT = "cc_subprocess";
    const r = resolveCallSiteRouting("brief");
    expect(r.transport).toBe("cc_subprocess");
  });

  it("reads SYNTHESIS_BRIEF_MODEL override", () => {
    process.env.SYNTHESIS_BRIEF_MODEL = "claude-opus-4-8";
    const r = resolveCallSiteRouting("brief");
    expect(r.model).toBe("claude-opus-4-8");
    expect(r.modelOverridden).toBe(true);
  });
});

describe("synthesize() — per-call-site routing", () => {
  it("test 1: callSite=pdu with no env → routes to messages_api with default model", async () => {
    const result = await synthesize("sys", "user", undefined, undefined, undefined, false, "pdu");

    expect(result.success).toBe(true);
    expect(mockSubprocess).not.toHaveBeenCalled();
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    const passedBody = mockMessagesCreate.mock.calls[0][0];
    expect(passedBody.model).toBe(SYNTHESIS_MODEL_ID); // SYNTHESIS_MODEL default
    if (result.success) {
      expect(result.transport).toBe("messages_api");
      // baselines followup served-by-footer (2026-08-16 S209): mutation pin
      // on the synthesize() success re-wrap -- fails if that assignment is
      // deleted.
      expect(result.provider).toBe("anthropic");
    }
  });

  it("test 2: callSite=pdu + cc_subprocess transport → routes to subprocess wrapper", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(result.success).toBe(true);
    expect(mockSubprocess).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate).not.toHaveBeenCalled();
    if (result.success) {
      expect(result.transport).toBe("cc_subprocess");
    }
  });

  it("test 3: cc_subprocess transport with model override → subprocess called with Sonnet 5", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";

    await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(mockSubprocess).toHaveBeenCalledTimes(1);
    const args = mockSubprocess.mock.calls[0];
    expect(args[2]).toBe("claude-sonnet-5"); // model is the 3rd positional arg
  });

  it("test 4: messages_api transport with model override → Messages API called with override", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "messages_api";
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";

    await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    const passedBody = mockMessagesCreate.mock.calls[0][0];
    expect(passedBody.model).toBe("claude-sonnet-5");
  });

  it("test 5: cc_subprocess failure → automatic fallback to messages_api with DEFAULT model", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
    process.env.SYNTHESIS_METERED_FALLBACK = "true";
    mockSubprocess.mockResolvedValueOnce({
      success: false,
      error: "subprocess crashed",
      error_code: "API_ERROR",
    });

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(result.success).toBe(true);
    expect(mockSubprocess).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);

    // The retry path MUST NOT use the override that just failed.
    const passedBody = mockMessagesCreate.mock.calls[0][0];
    expect(passedBody.model).toBe(SYNTHESIS_MODEL_ID);

    if (result.success) {
      expect(result.transport).toBe("messages_api_fallback");
    }
  });

  it("test 6: synthesize() with NO callSite → legacy behavior, no env-var reads", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess"; // would normally route
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";

    const result = await synthesize("sys", "user");

    expect(result.success).toBe(true);
    // No call-site = no subprocess routing, no transport label set.
    expect(mockSubprocess).not.toHaveBeenCalled();
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    const passedBody = mockMessagesCreate.mock.calls[0][0];
    expect(passedBody.model).toBe(SYNTHESIS_MODEL_ID);
    if (result.success) {
      expect(result.transport).toBeUndefined();
    }
  });

  it("test 7: invalid callSite values are rejected at type level", () => {
    // This is a compile-time test — the assertion below would not compile if
    // synthesize accepted arbitrary strings for callSite. We use @ts-expect-error
    // so the test build fails if the type ever loosens.
    // @ts-expect-error — "frontend" is not a SynthesisCallSite
    void synthesize("sys", "user", undefined, undefined, undefined, false, "frontend");
    expect(true).toBe(true);
  });

  it("observes a dry-run route without changing the synthesis transport or leaking env values", async () => {
    process.env.LLM_ROUTING_ENABLED = "true";
    process.env.LLM_ROUTING_DRY_RUN = "true";
    process.env.LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER = "perplexity";
    process.env.PERPLEXITY_API_KEY = "pplx-test-secret-should-not-log";
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      const result = await synthesize("sys", "user", undefined, undefined, undefined, false, "brief");

      expect(result.success).toBe(true);
      expect(mockSubprocess).not.toHaveBeenCalled();
      expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
      const passedBody = mockMessagesCreate.mock.calls[0][0];
      expect(passedBody.model).toBe(SYNTHESIS_MODEL_ID);

      const routeLogs = stdoutSpy.mock.calls
        .map((call) => JSON.parse(String(call[0])))
        .filter((entry) => entry.msg === "LLM_ROUTE_OBSERVATION");
      expect(routeLogs).toHaveLength(1);
      expect(routeLogs[0]).toMatchObject({
        surface: "synthesis_brief",
        provider: "perplexity",
        model: "fast",
        transport: "perplexity_agent",
        authEnvVar: "PERPLEXITY_API_KEY",
        liveInvocationAllowed: false,
        reason: "routing-dry-run",
      });
      expect(JSON.stringify(routeLogs)).not.toContain("pplx-test-secret-should-not-log");
    } finally {
      stdoutSpy.mockRestore();
      delete process.env.PERPLEXITY_API_KEY;
    }
  });

  it("sends a live Perplexity route with a legacy sonar-pro override as effort fast", async () => {
    process.env.LLM_ROUTING_ENABLED = "true";
    process.env.LLM_ROUTING_DRY_RUN = "false";
    process.env.LLM_ROUTING_ALLOWED_PROVIDERS = "anthropic,perplexity";
    process.env.LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER = "perplexity";
    process.env.LLM_ROUTING_PERPLEXITY_MODEL = "sonar-pro";
    process.env.PERPLEXITY_API_KEY = "pplx-test-secret-should-not-log";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "agent text" }] }],
      usage: { input_tokens: 3, output_tokens: 2 },
    }), { status: 200 }));

    try {
      const result = await synthesize("sys", "user", undefined, undefined, undefined, false, "brief");

      expect(result).toMatchObject({ success: true, content: "agent text", transport: "perplexity_agent" });
      expect(mockMessagesCreate).not.toHaveBeenCalled();
      expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).effort).toBe("fast");
    } finally {
      fetchSpy.mockRestore();
      delete process.env.PERPLEXITY_API_KEY;
      delete process.env.LLM_ROUTING_PERPLEXITY_MODEL;
    }
  });

  it("executes a live OpenAI provider route before the Anthropic Messages API", async () => {
    process.env.LLM_ROUTING_ENABLED = "true";
    process.env.LLM_ROUTING_DRY_RUN = "false";
    process.env.LLM_ROUTING_ALLOWED_PROVIDERS = "anthropic,openai";
    process.env.LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "openai-test-secret";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output_text: "## architecture.md\n\nfrom openai",
      usage: { input_tokens: 12, output_tokens: 6 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesize("sys", "user", 300, 10_000, undefined, false, "brief");

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate).not.toHaveBeenCalled();
    expect(mockSubprocess).not.toHaveBeenCalled();
    if (result.success) {
      expect(result.content).toContain("from openai");
      expect(result.model).toBe("gpt-6.2-sol");
      expect(result.transport).toBe("openai_responses");
    }
    const [_url, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({
      model: "gpt-6.2-sol",
      max_output_tokens: 300,
    });
  });

  it("falls back to Anthropic Messages API when a live provider route fails", async () => {
    process.env.LLM_ROUTING_ENABLED = "true";
    process.env.LLM_ROUTING_DRY_RUN = "false";
    process.env.LLM_ROUTING_ALLOWED_PROVIDERS = "anthropic,openai";
    process.env.LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "openai-test-secret";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { message: "upstream unavailable openai-test-secret" },
    }), { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesize("sys", "user", undefined, undefined, undefined, false, "brief");

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    if (result.success) {
      expect(result.transport).toBe("messages_api");
    }
  });
});

describe("SYNTHESIS_METERED_FALLBACK gate (S212)", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });
  const warnMessages = () => warnSpy.mock.calls.map((c) => String(c[0]));

  it("flag unset: cc_subprocess failure returns the failure, never calls the Messages API", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
    mockSubprocess.mockResolvedValueOnce({
      success: false,
      error: "subprocess crashed",
      error_code: "API_ERROR",
    });

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu", "proj-x");

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBe("subprocess crashed");
      expect(result.error_code).toBe("API_ERROR");
    }
    expect(mockMessagesCreate).not.toHaveBeenCalled();
    const blocked = warnSpy.mock.calls.find((c) =>
      String(c[0]).startsWith("SYNTHESIS_METERED_FALLBACK_BLOCKED"),
    );
    expect(blocked).toBeDefined();
    expect(blocked![1]).toMatchObject({
      callSite: "pdu",
      attempted_model: "claude-sonnet-5",
      original_error: "subprocess crashed",
      original_error_code: "API_ERROR",
      projectSlug: "proj-x",
    });
    expect(warnMessages().some((m) => m.startsWith("SYNTHESIS_TRANSPORT_FALLBACK"))).toBe(false);
  });

  it("flag unset: the blocked attempt emits one LLM_CALL with the subprocess route and no fallback", async () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
      process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
      mockSubprocess.mockResolvedValueOnce({
        success: false,
        error: "subprocess crashed",
        error_code: "API_ERROR",
      });

      await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu", "proj-x");

      const llmCalls = infoSpy.mock.calls.filter((c) => c[0] === "LLM_CALL");
      expect(llmCalls).toHaveLength(1);
      expect(llmCalls[0][1]).toMatchObject({
        call_site: "synthesis_pdu",
        provider: "anthropic",
        model: "claude-sonnet-5",
        transport: "cc_subprocess",
        success: false,
        fallback_used: false,
        fallback_reason: null,
        output_tokens: 0,
        projectSlug: "proj-x",
      });
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("flag unset: a cc_subprocess timeout keeps error_code TIMEOUT", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    mockSubprocess.mockResolvedValueOnce({
      success: false,
      error: "timed out",
      error_code: "TIMEOUT",
    });

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error_code).toBe("TIMEOUT");
    expect(mockMessagesCreate).not.toHaveBeenCalled();
  });

  it("flag true: today's fallback happens (default model, messages_api_fallback, TRANSPORT_FALLBACK warn)", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "cc_subprocess";
    process.env.SYNTHESIS_PDU_MODEL = "claude-sonnet-5";
    process.env.SYNTHESIS_METERED_FALLBACK = "true";
    mockSubprocess.mockResolvedValueOnce({
      success: false,
      error: "subprocess crashed",
      error_code: "API_ERROR",
    });

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(result.success).toBe(true);
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate.mock.calls[0][0].model).toBe(SYNTHESIS_MODEL_ID);
    if (result.success) expect(result.transport).toBe("messages_api_fallback");
    expect(warnMessages().some((m) => m.startsWith("SYNTHESIS_TRANSPORT_FALLBACK"))).toBe(true);
    expect(warnMessages().some((m) => m.startsWith("SYNTHESIS_METERED_FALLBACK_BLOCKED"))).toBe(false);
  });

  it("direct messages_api transport is unaffected by the flag", async () => {
    process.env.SYNTHESIS_PDU_TRANSPORT = "messages_api";

    const result = await synthesize("sys", "user", undefined, undefined, undefined, true, "pdu");

    expect(result.success).toBe(true);
    expect(mockSubprocess).not.toHaveBeenCalled();
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    if (result.success) expect(result.transport).toBe("messages_api");
  });

  it("resolveSynthesisMeteredFallback accepts true/1/on case-insensitively with whitespace", () => {
    for (const v of ["true", "TRUE", " True ", "1", " 1", "on", "ON", "  On\t"]) {
      expect(resolveSynthesisMeteredFallback({ SYNTHESIS_METERED_FALLBACK: v }), v).toBe(true);
    }
  });

  it("resolveSynthesisMeteredFallback rejects unset, empty, false, 0, off, yes", () => {
    expect(resolveSynthesisMeteredFallback({})).toBe(false);
    for (const v of ["", "  ", "false", "0", "off", "yes", "enabled"]) {
      expect(resolveSynthesisMeteredFallback({ SYNTHESIS_METERED_FALLBACK: v }), v).toBe(false);
    }
  });
});
