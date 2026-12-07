import { z as defaultZ } from "zod/v3";

import { toolErrorResult, toolJsonResult } from "../../../lib/tool-result.mjs";

const DEFAULT_FETCH = (...args) => globalThis.fetch(...args);

export const MODEL_PROVIDERS = Object.freeze([
  "openai",
  "gemini",
  "grok",
  "deepseek",
  "kimi",
  "perplexity",
  "anthropic",
]);

export const DEFAULT_PROVIDER_MODELS = Object.freeze({
  openai: "gpt-6.2-sol",
  gemini: "gemini-3.8-flash",
  grok: "grok-4.7",
  deepseek: "deepseek-chat",
  kimi: "kimi-k3.1-pro",
  perplexity: "sonar-pro",
  anthropic: "claude-opus-5-5",
});

const OPENAI_COMPAT_ENDPOINTS = Object.freeze({
  openai: {
    chatUrl: "https://api.openai.com/v1/chat/completions",
    modelsUrl: "https://api.openai.com/v1/models",
    usesMaxCompletionTokens: true,
  },
  grok: {
    chatUrl: "https://api.x.ai/v1/chat/completions",
    modelsUrl: "https://api.x.ai/v1/models",
    usesMaxCompletionTokens: false,
  },
  deepseek: {
    chatUrl: "https://api.deepseek.com/chat/completions",
    modelsUrl: "https://api.deepseek.com/models",
    usesMaxCompletionTokens: false,
  },
  kimi: {
    chatUrl: "https://api.moonshot.ai/v1/chat/completions",
    modelsUrl: "https://api.moonshot.ai/v1/models",
    usesMaxCompletionTokens: false,
  },
  perplexity: {
    chatUrl: "https://api.perplexity.ai/chat/completions",
    modelsUrl: null,
    usesMaxCompletionTokens: false,
  },
});

export const MODEL_TOOL_NAMES = Object.freeze([
  "ask_model",
  "ask_models_compare",
  "list_provider_models",
]);

function clamp(n, min, max, fallback) {
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

async function readErrorSnippet(resp) {
  try {
    return (await resp.text()).slice(0, 500);
  } catch {
    return "";
  }
}

export class ModelHubClient {
  constructor(keys = {}, { defaults = {}, fetchImpl = DEFAULT_FETCH } = {}) {
    this.keys = {};
    this.defaults = {};
    for (const p of MODEL_PROVIDERS) {
      this.keys[p] = String(keys[p] || "").trim();
      this.defaults[p] = String(defaults[p] || DEFAULT_PROVIDER_MODELS[p]).trim();
    }
    this.fetch = fetchImpl === globalThis.fetch ? DEFAULT_FETCH : fetchImpl;
  }

  getAvailableProviders() {
    return MODEL_PROVIDERS.filter((p) => Boolean(this.keys[p]));
  }

  getProviderSummary() {
    const out = {};
    for (const p of this.getAvailableProviders()) {
      out[p] = this.defaults[p];
    }
    return out;
  }

  assertProviderReady(provider) {
    if (!MODEL_PROVIDERS.includes(provider)) {
      throw new Error(`Unknown model provider '${provider}'. Valid: ${MODEL_PROVIDERS.join(", ")}`);
    }
    if (!this.keys[provider]) {
      const avail = this.getAvailableProviders();
      throw new Error(`Model provider '${provider}' is not configured. Available: ${avail.join(", ") || "none"}`);
    }
  }

  async ask(provider, prompt, opts = {}) {
    this.assertProviderReady(provider);
    const userPrompt = String(prompt || "").trim();
    if (!userPrompt) throw new Error("prompt must be non-empty.");
    const model = String(opts.model || this.defaults[provider]).trim();
    const maxTokens = clamp(opts.maxTokens, 64, 16384, 2048);
    const system = opts.system ? String(opts.system).trim() : null;
    const temperature = Number.isFinite(opts.temperature) ? opts.temperature : undefined;
    const doFetch = this.fetch;
    const startedAt = Date.now();

    if (provider === "gemini") {
      const encodedModel = encodeURIComponent(model);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodedModel}:generateContent`;
      const body = {
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: { maxOutputTokens: maxTokens },
      };
      if (system) {
        body.systemInstruction = { parts: [{ text: system }] };
      }
      if (temperature !== undefined) {
        body.generationConfig.temperature = temperature;
      }
      const resp = await doFetch(url, {
        method: "POST",
        headers: {
          "x-goog-api-key": this.keys.gemini,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`Gemini API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p?.text || "").filter(Boolean).join("\n");
      return {
        provider: "gemini",
        model: json?.modelVersion || model,
        text,
        finishReason: json?.candidates?.[0]?.finishReason || null,
        usage: json?.usageMetadata || null,
        durationMs: Date.now() - startedAt,
      };
    }

    if (provider === "anthropic") {
      const body = {
        model,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: userPrompt }],
      };
      if (system) body.system = system;
      if (temperature !== undefined) body.temperature = temperature;
      const resp = await doFetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": this.keys.anthropic,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`Anthropic API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const text = (json?.content || [])
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join("\n");
      return {
        provider: "anthropic",
        model: json?.model || model,
        text,
        finishReason: json?.stop_reason || null,
        usage: json?.usage || null,
        durationMs: Date.now() - startedAt,
      };
    }

    // OpenAI-compatible providers: openai, grok, deepseek, kimi, perplexity
    const spec = OPENAI_COMPAT_ENDPOINTS[provider];
    const messages = [];
    if (system) messages.push({ role: "system", content: system });
    messages.push({ role: "user", content: userPrompt });

    const body = { model, messages };
    if (spec.usesMaxCompletionTokens) {
      body.max_completion_tokens = maxTokens;
    } else {
      body.max_tokens = maxTokens;
    }
    if (temperature !== undefined) body.temperature = temperature;

    const resp = await doFetch(spec.chatUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.keys[provider]}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new Error(`${provider} API ${resp.status}: ${await readErrorSnippet(resp)}`);
    const json = await resp.json();
    const choice = json?.choices?.[0];
    return {
      provider,
      model: json?.model || model,
      text: choice?.message?.content || "",
      reasoning: choice?.message?.reasoning_content || undefined,
      citations: json?.citations || undefined,
      finishReason: choice?.finish_reason || null,
      usage: json?.usage || null,
      durationMs: Date.now() - startedAt,
    };
  }

  async compare(providers, prompt, opts = {}) {
    const available = this.getAvailableProviders();
    const targetList = (!providers || providers.length === 0)
      ? available.slice(0, 4)
      : [...new Set(providers)].slice(0, 5);

    if (targetList.length === 0) {
      throw new Error("No model providers configured on the hub.");
    }

    const modelOverrides = opts.models || {};
    const settled = await Promise.allSettled(
      targetList.map((provider) =>
        this.ask(provider, prompt, {
          system: opts.system,
          model: modelOverrides[provider],
          temperature: opts.temperature,
          maxTokens: opts.maxTokens ?? 1500,
        })),
    );

    const results = settled.map((entry, idx) => {
      const provider = targetList[idx];
      if (entry.status === "fulfilled") {
        return { ok: true, ...entry.value };
      }
      return {
        ok: false,
        provider,
        model: modelOverrides[provider] || this.defaults[provider] || null,
        error: entry.reason?.message || String(entry.reason),
      };
    });

    return {
      providersQueried: targetList,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  async listModels(provider, { filter = "", limit = 50 } = {}) {
    this.assertProviderReady(provider);
    const maxItems = clamp(limit, 1, 200, 50);
    const needle = String(filter || "").trim().toLowerCase();
    const doFetch = this.fetch;

    if (provider === "gemini") {
      const resp = await doFetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
        headers: { "x-goog-api-key": this.keys.gemini, Accept: "application/json" },
      });
      if (!resp.ok) throw new Error(`Gemini models API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const ids = (json?.models || [])
        .map((m) => String(m.name || "").replace(/^models\//, ""))
        .filter((id) => !needle || id.toLowerCase().includes(needle));
      return { provider, defaultModel: this.defaults.gemini, count: Math.min(ids.length, maxItems), totalMatched: ids.length, models: ids.slice(0, maxItems) };
    }

    if (provider === "anthropic") {
      const resp = await doFetch("https://api.anthropic.com/v1/models?limit=100", {
        headers: {
          "x-api-key": this.keys.anthropic,
          "anthropic-version": "2023-06-01",
          Accept: "application/json",
        },
      });
      if (!resp.ok) throw new Error(`Anthropic models API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const ids = (json?.data || [])
        .map((m) => m.id)
        .filter((id) => !needle || String(id).toLowerCase().includes(needle));
      return { provider, defaultModel: this.defaults.anthropic, count: Math.min(ids.length, maxItems), totalMatched: ids.length, models: ids.slice(0, maxItems) };
    }

    if (provider === "perplexity") {
      const known = ["sonar", "sonar-pro", "sonar-reasoning-pro", "sonar-deep-research"]
        .filter((id) => !needle || id.includes(needle));
      return { provider, defaultModel: this.defaults.perplexity, count: known.length, totalMatched: known.length, models: known };
    }

    const spec = OPENAI_COMPAT_ENDPOINTS[provider];
    const resp = await doFetch(spec.modelsUrl, {
      headers: { Authorization: `Bearer ${this.keys[provider]}`, Accept: "application/json" },
    });
    if (!resp.ok) throw new Error(`${provider} models API ${resp.status}: ${await readErrorSnippet(resp)}`);
    const json = await resp.json();
    const ids = (json?.data || [])
      .map((m) => m.id)
      .filter((id) => !needle || String(id).toLowerCase().includes(needle))
      .sort();
    return { provider, defaultModel: this.defaults[provider], count: Math.min(ids.length, maxItems), totalMatched: ids.length, models: ids.slice(0, maxItems) };
  }
}

function runJson(fn) {
  return async (args) => {
    try {
      return toolJsonResult(await fn(args || {}));
    } catch (e) {
      return toolErrorResult(e?.message || String(e));
    }
  };
}

export function registerModelTools(server, keys = {}, options = {}) {
  const z = options.z || defaultZ;
  const client = options.client || new ModelHubClient(keys, {
    defaults: options.defaults,
    fetchImpl: options.fetchImpl,
  });
  const available = client.getAvailableProviders();
  const registered = [];

  if (available.length === 0) {
    return { client, registered, modelProviders: {} };
  }

  server.tool(
    "ask_model",
    `Ask another AI model for a second opinion or specialized task. Configured providers: ${available.join(", ")}.`,
    {
      provider: z.enum(MODEL_PROVIDERS).describe(`Target provider (${available.join(", ")}).`),
      prompt: z.string().min(1).describe("User prompt to send to the model."),
      system: z.string().optional().describe("Optional system prompt."),
      model: z.string().optional().describe("Optional exact model ID override (use list_provider_models to inspect available IDs)."),
      temperature: z.number().optional().describe("Optional sampling temperature."),
      maxTokens: z.number().optional().default(2048).describe("Max output tokens (64-16384)."),
    },
    runJson(async (args) => await client.ask(args.provider, args.prompt, args)),
  );
  registered.push("ask_model");

  server.tool(
    "ask_models_compare",
    `Send the same prompt to multiple AI providers in parallel for side-by-side comparison. Configured providers: ${available.join(", ")}.`,
    {
      prompt: z.string().min(1).describe("Prompt to send to every selected provider."),
      providers: z.array(z.enum(MODEL_PROVIDERS)).optional()
        .describe(`Providers to query in parallel (up to 5). Omit to query up to 4 configured providers (${available.join(", ")}).`),
      system: z.string().optional().describe("Optional shared system prompt."),
      modelsJson: z.string().optional().describe("Optional JSON object mapping provider -> model ID override, e.g. '{\"openai\":\"gpt-6.2-astra\"}'."),
      temperature: z.number().optional().describe("Optional sampling temperature."),
      maxTokens: z.number().optional().default(1500).describe("Max output tokens per provider (64-16384)."),
    },
    runJson(async (args) => {
      let models = {};
      if (args.modelsJson) {
        try {
          models = JSON.parse(args.modelsJson);
        } catch (e) {
          throw new Error(`modelsJson must be valid JSON: ${e.message}`);
        }
      }
      return await client.compare(args.providers, args.prompt, {
        system: args.system,
        models,
        temperature: args.temperature,
        maxTokens: args.maxTokens,
      });
    }),
  );
  registered.push("ask_models_compare");

  server.tool(
    "list_provider_models",
    `List live available model IDs from a configured AI provider (${available.join(", ")}).`,
    {
      provider: z.enum(MODEL_PROVIDERS).describe(`Provider to query (${available.join(", ")}).`),
      filter: z.string().optional().default("").describe("Optional case-insensitive substring filter."),
      limit: z.number().optional().default(50).describe("Max model IDs to return (1-200)."),
    },
    runJson(async (args) => await client.listModels(args.provider, args)),
  );
  registered.push("list_provider_models");

  return {
    client,
    registered,
    modelProviders: client.getProviderSummary(),
  };
}
