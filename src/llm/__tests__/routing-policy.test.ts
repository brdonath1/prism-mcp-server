import { describe, expect, it } from "vitest";
import { CC_DISPATCH_MODEL_ID, SYNTHESIS_MODEL_ID } from "../../models.js";
import { resolveRoute } from "../routing-policy.js";

describe("LLM routing policy", () => {
  it("returns the current Anthropic fallback when routing is unset", () => {
    expect(resolveRoute({ surface: "synthesis_pdu", taskClass: "long-context" }, {})).toMatchObject({
      provider: "anthropic",
      model: SYNTHESIS_MODEL_ID,
      transport: "existing",
      authEnvVar: "ANTHROPIC_API_KEY",
      liveInvocationAllowed: false,
      reason: "routing-disabled",
      fallbackChain: ["anthropic"],
    });
  });

  it("keeps cc_dispatch on the current Claude Code default while routing is disabled", () => {
    expect(resolveRoute({ surface: "cc_dispatch", taskClass: "code" }, {
      LLM_ROUTING_ENABLED: "false",
    })).toMatchObject({
      provider: "anthropic",
      model: CC_DISPATCH_MODEL_ID,
      transport: "claude_code_oauth",
      authEnvVar: "CLAUDE_CODE_OAUTH_TOKEN",
      liveInvocationAllowed: false,
      reason: "routing-disabled",
      fallbackChain: ["anthropic"],
    });
  });

  it("can report a dry-run non-Anthropic route without authorizing invocation", () => {
    expect(resolveRoute(
      { surface: "synthesis_brief", taskClass: "research-citation" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "true",
        LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER: "perplexity",
      },
    )).toMatchObject({
      provider: "perplexity",
      model: "fast",
      transport: "perplexity_agent",
      authEnvVar: "PERPLEXITY_API_KEY",
      liveInvocationAllowed: false,
      reason: "routing-dry-run",
      fallbackChain: ["perplexity", "anthropic"],
    });
  });

  it.each([
    [undefined, "fast"],
    ["sonar", "fast"],
    [" Sonar-Pro ", "fast"],
    ["medium", "medium"],
  ])("resolves a Perplexity model override of %j to %s", (override, expected) => {
    expect(resolveRoute(
      { surface: "synthesis_brief", taskClass: "research-citation" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "true",
        LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER: "perplexity",
        LLM_ROUTING_PERPLEXITY_MODEL: override,
      },
    ).model).toBe(expected);
  });

  it("leaves a Sonar override on another provider unchanged", () => {
    expect(resolveRoute(
      { surface: "synthesis_brief", taskClass: "synthesis-brief" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER: "openai",
        LLM_ROUTING_OPENAI_MODEL: "sonar-pro",
      },
    ).model).toBe("sonar-pro");
  });

  it("authorizes live OpenAI synthesis routing only when dry-run is disabled and auth is present", () => {
    expect(resolveRoute(
      { surface: "synthesis_brief", taskClass: "synthesis-brief" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "false",
        LLM_ROUTING_ALLOWED_PROVIDERS: "anthropic,openai",
        LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER: "openai",
        OPENAI_API_KEY: "test-openai-key",
      },
    )).toMatchObject({
      provider: "openai",
      model: "gpt-6.2-sol",
      transport: "openai_responses",
      authEnvVar: "OPENAI_API_KEY",
      liveInvocationAllowed: true,
      reason: "live-provider-route",
      fallbackChain: ["openai", "anthropic"],
    });
  });

  it("does not authorize a live provider route when its auth env var is absent", () => {
    expect(resolveRoute(
      { surface: "synthesis_draft", taskClass: "synthesis-draft" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "false",
        LLM_ROUTING_ALLOWED_PROVIDERS: "anthropic,gemini",
        LLM_ROUTING_SYNTHESIS_DRAFT_PROVIDER: "gemini",
      },
    )).toMatchObject({
      provider: "gemini",
      model: "gemini-4-carbon",
      transport: "gemini_generate_content",
      authEnvVar: "GEMINI_API_KEY",
      liveInvocationAllowed: false,
      reason: "provider-auth-missing",
      fallbackChain: ["gemini", "anthropic"],
    });
  });

  it("does not authorize live non-Anthropic routing unless the provider is explicitly allowed", () => {
    expect(resolveRoute(
      { surface: "synthesis_brief", taskClass: "synthesis-brief" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "false",
        LLM_ROUTING_SYNTHESIS_BRIEF_PROVIDER: "openai",
        OPENAI_API_KEY: "test-openai-key",
      },
    )).toMatchObject({
      provider: "openai",
      liveInvocationAllowed: false,
      reason: "provider-not-allowed",
      fallbackChain: ["openai", "anthropic"],
    });
  });

  it("keeps cc_dispatch on Claude Code even if a non-Claude provider is requested", () => {
    expect(resolveRoute(
      { surface: "cc_dispatch", taskClass: "code" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "false",
        LLM_ROUTING_ALLOWED_PROVIDERS: "anthropic,openai",
        LLM_ROUTING_CC_DISPATCH_PROVIDER: "openai",
        OPENAI_API_KEY: "test-openai-key",
      },
    )).toMatchObject({
      provider: "anthropic",
      model: CC_DISPATCH_MODEL_ID,
      transport: "claude_code_oauth",
      authEnvVar: "CLAUDE_CODE_OAUTH_TOKEN",
      liveInvocationAllowed: false,
      reason: "activation-not-authorized",
      fallbackChain: ["anthropic"],
    });
  });

  it("blocks protected-boundary negative controls instead of selecting a provider", () => {
    expect(resolveRoute({
      surface: "recommendation",
      taskClass: "protected-boundary-negative-control",
    }, {
      LLM_ROUTING_ENABLED: "true",
      LLM_ROUTING_DRY_RUN: "true",
      LLM_ROUTING_DEFAULT_PROVIDER: "openai",
    })).toMatchObject({
      provider: "none",
      model: "none",
      transport: "blocked",
      authEnvVar: null,
      liveInvocationAllowed: false,
      reason: "protected-boundary",
      fallbackChain: [],
    });
  });
});

/**
 * S208 Cerebras registration -- the gating proof.
 *
 * Registering a provider in the registry must NOT change routing. Cerebras
 * is double-gated exactly like deepseek: a surface must explicitly name it
 * AND it must appear in LLM_ROUTING_ALLOWED_PROVIDERS. These tests hold the
 * key present (the strongest configuration short of the operator's opt-in)
 * so a regression that drops either gate fails here rather than in prod.
 */
describe("S208 -- cerebras is registered but inert until explicitly allowed", () => {
  const SURFACES = [
    "recommendation",
    "synthesis_brief",
    "synthesis_draft",
    "synthesis_pdu",
    "cc_dispatch",
  ] as const;

  it("never selects cerebras on any surface when the key is set but no surface names it", () => {
    for (const surface of SURFACES) {
      const decision = resolveRoute(
        { surface, taskClass: `task-${surface}` },
        {
          LLM_ROUTING_ENABLED: "true",
          LLM_ROUTING_DRY_RUN: "false",
          CEREBRAS_API_KEY: "cerebras-test-key",
        },
      );

      expect(decision.provider).not.toBe("cerebras");
      expect(decision.provider).toBe("anthropic");
      expect(decision.liveInvocationAllowed).toBe(false);
      expect(decision.authEnvVar).not.toBe("CEREBRAS_API_KEY");
    }
  });

  // RETIRED 2026-12-14: zai-glm-4.7 left the Cerebras catalog with no same-tier
  // successor, so routing refuses cerebras however it is requested/allowed.
  it("refuses a retired cerebras provider in every configuration, falling back to Anthropic", () => {
    for (const allowed of [undefined, "anthropic", "anthropic,cerebras", "openrouter"]) {
      for (const model of [undefined, "gpt-oss-120b"]) {
        const decision = resolveRoute(
          { surface: "synthesis_draft", taskClass: "synthesis-draft" },
          {
            LLM_ROUTING_ENABLED: "true",
            LLM_ROUTING_DRY_RUN: "false",
            ...(allowed ? { LLM_ROUTING_ALLOWED_PROVIDERS: allowed } : {}),
            LLM_ROUTING_SYNTHESIS_DRAFT_PROVIDER: "cerebras",
            ...(model ? { LLM_ROUTING_CEREBRAS_MODEL: model } : {}),
            CEREBRAS_API_KEY: "cerebras-test-key",
          },
        );
        expect(decision).toMatchObject({
          provider: "anthropic",
          liveInvocationAllowed: false,
          reason: "activation-not-authorized",
        });
        expect(decision.authEnvVar).not.toBe("CEREBRAS_API_KEY");
      }
    }
  });

  it("cannot reach cc_dispatch even when cerebras is allowed and requested", () => {
    expect(resolveRoute(
      { surface: "cc_dispatch", taskClass: "code" },
      {
        LLM_ROUTING_ENABLED: "true",
        LLM_ROUTING_DRY_RUN: "false",
        LLM_ROUTING_ALLOWED_PROVIDERS: "anthropic,cerebras",
        LLM_ROUTING_CC_DISPATCH_PROVIDER: "cerebras",
        CEREBRAS_API_KEY: "cerebras-test-key",
      },
    )).toMatchObject({
      provider: "anthropic",
      model: CC_DISPATCH_MODEL_ID,
      transport: "claude_code_oauth",
      liveInvocationAllowed: false,
      reason: "activation-not-authorized",
    });
  });
});
