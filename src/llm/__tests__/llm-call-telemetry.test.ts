/**
 * D-275 / brief-s196c — pricing table + LLM_CALL emitter unit tests (§4.8).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { emitLlmCall, estimateTokensFromChars } from "../llm-call-telemetry.js";
import { estimateCostUsd } from "../pricing.js";

describe("pricing — static list-price estimates", () => {
  it("prices the D-275 models from the sourced table", () => {
    // Opus 4.8 $5/$25 per MTok.
    expect(estimateCostUsd("claude-opus-4-8", 1_000_000, 1_000_000)).toBe(30);
    // GLM-5.2 midpoints $1.15/$3.70 — a typical PDU call (60K in / 3K out).
    expect(estimateCostUsd("z-ai/glm-5.2", 60_000, 3_000)).toBe(0.0801);
    // Sonnet 5 $3/$15.
    expect(estimateCostUsd("claude-sonnet-5", 100_000, 10_000)).toBe(0.45);
  });

  it("matches by model-id prefix so dated/suffixed variants price like their base", () => {
    expect(estimateCostUsd("claude-opus-4-8-20260115", 1_000_000, 0)).toBe(5);
    expect(estimateCostUsd("gemini-3.1-pro-preview", 1_000_000, 0)).toBe(3);
  });

  it("returns null for unpriced models instead of inventing a number", () => {
    expect(estimateCostUsd("grok-4.3", 1_000, 1_000)).toBeNull();
    expect(estimateCostUsd("some-unknown-model", 1_000, 1_000)).toBeNull();
  });

  // S203 F-G-A11: both providers are configured in the registry but neither
  // was priced, so any call they served logged est_cost_usd: null — the exact
  // blind spot the LLM_CALL line exists to close. Figures are UNVERIFIED
  // estimates (see the pricing.ts header block), so the assertions pin the
  // contract (non-null, prefix-matched) and the current numbers together.
  it("prices the two previously-unpriced configured providers (F-G-A11)", () => {
    // deepseek-v4-pro — UNVERIFIED midpoint $0.65/$2.15 per MTok.
    expect(estimateCostUsd("deepseek-v4-pro", 1_000_000, 1_000_000)).toBe(2.8);
    // sonar-pro — UNVERIFIED $3/$15 token pricing (a floor: Sonar also bills
    // per-request search fees this table cannot model).
    expect(estimateCostUsd("sonar-pro", 1_000_000, 1_000_000)).toBe(18);

    for (const model of ["deepseek-v4-pro", "sonar-pro"]) {
      expect(estimateCostUsd(model, 60_000, 3_000)).not.toBeNull();
    }
  });

  it("prices the Perplexity fast effort by exact id only", () => {
    expect(estimateCostUsd("fast", 1_000_000, 1_000_000)).toBe(1.2);
    expect(estimateCostUsd("fast-other-model", 1_000_000, 1_000_000)).toBeNull();
    expect(estimateCostUsd("medium", 1_000_000, 1_000_000)).toBeNull();
  });

  it("prefix-matches dated variants of the F-G-A11 rows", () => {
    expect(estimateCostUsd("deepseek-v4-pro-20260801", 1_000_000, 0)).toBe(0.65);
    expect(estimateCostUsd("sonar-pro-online", 1_000_000, 0)).toBe(3);
  });

  // S208: the three models the operator's Cerebras account serves. Same
  // UNVERIFIED class as the F-G-A11 rows -- the assertions pin the contract
  // (non-null, prefix-matched) and the current numbers together, so a bump
  // is a deliberate edit rather than silent drift.
  it("prices the Cerebras catalog so a served cerebras call is never unpriced (S208)", () => {
    expect(estimateCostUsd("zai-glm-4.7", 1_000_000, 1_000_000)).toBe(2.8);
    expect(estimateCostUsd("gpt-oss-120b", 1_000_000, 1_000_000)).toBe(1.1);
    expect(estimateCostUsd("gemma-4-31b", 1_000_000, 1_000_000)).toBe(0.8);

    for (const model of ["zai-glm-4.7", "gpt-oss-120b", "gemma-4-31b"]) {
      expect(estimateCostUsd(model, 60_000, 3_000)).not.toBeNull();
    }
  });

  it("prices the 2026-12-14 pins from the sourced rows", () => {
    expect(estimateCostUsd("claude-opus-5-5", 1_000_000, 1_000_000)).toBe(24);
    expect(estimateCostUsd("claude-sonnet-5-5", 1_000_000, 1_000_000)).toBe(12);
    expect(estimateCostUsd("claude-opus-5-6", 1_000_000, 1_000_000)).toBe(24);
    expect(estimateCostUsd("claude-sonnet-5-6", 1_000_000, 1_000_000)).toBe(12);
    expect(estimateCostUsd("gemini-4-carbon", 1_000_000, 1_000_000)).toBe(24);
    expect(estimateCostUsd("z-ai/glm-5.4", 1_000_000, 1_000_000)).toBe(5.8);
  });

  it("grok-4.7 bills the WHOLE request at $4/$12 from 200k input tokens, $2/$6 below", () => {
    expect(estimateCostUsd("grok-4.7", 199_999, 1_000_000)).toBe(6.399998);
    expect(estimateCostUsd("grok-4.7", 200_000, 1_000_000)).toBe(12.8);
    expect(estimateCostUsd("grok-4.7", 1_000_000, 1_000_000)).toBe(16);
  });

  it("gpt-6.2-sol is $2/$10 up to 272K input; above that the whole request is $4/$15", () => {
    expect(estimateCostUsd("gpt-6.2-sol", 272_000, 100_000)).toBe(1.544);
    expect(estimateCostUsd("gpt-6.2-sol", 272_001, 0)).toBe(1.088004);
    expect(estimateCostUsd("gpt-6.2-sol", 1_000_000, 1_000_000)).toBe(19);
  });

  it("does not let the Cerebras gpt-oss row collide with the gpt-5.5 prefix", () => {
    // Longest-prefix matching must keep these two apart -- "gpt-oss-120b"
    // and "gpt-5.5" share only "gpt", so neither may price the other.
    expect(estimateCostUsd("gpt-oss-120b", 1_000_000, 0)).toBe(0.35);
    expect(estimateCostUsd("gpt-5.5", 1_000_000, 0)).toBe(1.75);
  });
});

describe("estimateTokensFromChars — the labeled chars/3.5 fallback", () => {
  it("rounds up at the chars/3.5 ratio", () => {
    expect(estimateTokensFromChars(0)).toBe(0);
    expect(estimateTokensFromChars(7)).toBe(2);
    expect(estimateTokensFromChars(35)).toBe(10);
    expect(estimateTokensFromChars(36)).toBe(11);
  });
});

describe("emitLlmCall — one structured line, cost-source resolution", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Minimal structural view of the stdout write spy — vi.spyOn's overloaded
   *  MockInstance type doesn't unify with the generic ReturnType form. */
  interface StdoutSpyLike {
    mock: { calls: unknown[][] };
  }

  function lastLlmCall(spy: StdoutSpyLike): Record<string, unknown> {
    const lines = spy.mock.calls
      .map((call) => JSON.parse(String(call[0])))
      .filter((entry) => entry.msg === "LLM_CALL");
    expect(lines.length).toBeGreaterThan(0);
    return lines[lines.length - 1];
  }

  it("cost_unknown reports null/unpriced instead of a fabricated $0; measured cost wins", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const base = {
      call_site: "x_sentiment", provider: "xai", model: "grok-4.7", transport: "xai_responses",
      success: true, input_tokens: 0, output_tokens: 0, token_source: "usage" as const,
      latency_ms: 1, fallback_used: false, fallback_reason: null,
    };
    emitLlmCall({ ...base, cost_unknown: true });
    expect(lastLlmCall(spy)).toMatchObject({ est_cost_usd: null, cost_source: "unpriced" });
    emitLlmCall({ ...base, measured_cost_usd: 123_456_789 / 1e10 });
    expect(lastLlmCall(spy)).toMatchObject({ est_cost_usd: 0.0123456789, cost_source: "provider_usage" });
  });

  it("prefers the provider-measured cost (cost_source=provider_usage)", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    emitLlmCall({
      call_site: "synthesis_pdu",
      provider: "openrouter",
      model: "z-ai/glm-5.2",
      transport: "openai_compatible_chat",
      success: true,
      input_tokens: 60_000,
      output_tokens: 3_000,
      token_source: "usage",
      measured_cost_usd: 0.000456,
      latency_ms: 1234,
      fallback_used: false,
      fallback_reason: null,
      project_slug: "prism",
    });
    expect(lastLlmCall(spy)).toMatchObject({
      level: "info",
      call_site: "synthesis_pdu",
      provider: "openrouter",
      model: "z-ai/glm-5.2",
      est_cost_usd: 0.000456,
      cost_source: "provider_usage",
      latency_ms: 1234,
      projectSlug: "prism",
    });
  });

  it("falls back to the price table (cost_source=price_table_estimate)", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    emitLlmCall({
      call_site: "synthesis_brief",
      provider: "anthropic",
      model: "claude-opus-4-8",
      transport: "messages_api",
      success: true,
      input_tokens: 100,
      output_tokens: 50,
      token_source: "usage",
      measured_cost_usd: null,
      latency_ms: 10,
      fallback_used: true,
      fallback_reason: "provider_error",
    });
    expect(lastLlmCall(spy)).toMatchObject({
      est_cost_usd: 0.00175,
      cost_source: "price_table_estimate",
      fallback_used: true,
      fallback_reason: "provider_error",
    });
  });

  it("reports unpriced models honestly (est_cost_usd=null, cost_source=unpriced)", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    emitLlmCall({
      call_site: "x_sentiment",
      provider: "xai",
      model: "grok-4.3",
      transport: "xai_responses",
      success: true,
      input_tokens: 200,
      output_tokens: 800,
      token_source: "usage",
      latency_ms: 900,
      fallback_used: false,
      fallback_reason: null,
    });
    expect(lastLlmCall(spy)).toMatchObject({
      est_cost_usd: null,
      cost_source: "unpriced",
    });
  });
});
