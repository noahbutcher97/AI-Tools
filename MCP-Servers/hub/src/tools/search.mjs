import { z as defaultZ } from "zod/v3";

import { toolErrorResult, toolJsonResult } from "../../../lib/tool-result.mjs";

const DEFAULT_FETCH = (...args) => globalThis.fetch(...args);

export const SEARCH_PROVIDER_ORDER = Object.freeze(["tavily", "brave", "jina", "kagi"]);
export const READ_PROVIDER_ORDER = Object.freeze(["jina", "tavily"]);
export const RESEARCH_PROVIDER_ORDER = Object.freeze(["perplexity", "kagi"]);

export const SEARCH_TOOL_NAMES = Object.freeze([
  "web_search",
  "web_read",
  "web_research",
]);

function clamp(n, min, max, fallback) {
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function validatePublicHttpUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || "").trim());
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported.");
  }
  return parsed.toString();
}

function truncateText(text, maxChars) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return { text: s, truncated: false, totalChars: s.length };
  return {
    text: s.slice(0, maxChars),
    truncated: true,
    totalChars: s.length,
  };
}

async function readErrorSnippet(resp) {
  try {
    const t = await resp.text();
    return t.slice(0, 400);
  } catch {
    return "";
  }
}

export class SearchHubClient {
  constructor(keys = {}, { fetchImpl = DEFAULT_FETCH } = {}) {
    this.keys = {
      kagi: String(keys.kagi || "").trim(),
      brave: String(keys.brave || "").trim(),
      tavily: String(keys.tavily || "").trim(),
      jina: String(keys.jina || "").trim(),
      perplexity: String(keys.perplexity || "").trim(),
    };
    this.fetch = fetchImpl === globalThis.fetch ? DEFAULT_FETCH : fetchImpl;
  }

  getAvailableSearchProviders() {
    return SEARCH_PROVIDER_ORDER.filter((p) => Boolean(this.keys[p]));
  }

  getAvailableReadProviders() {
    return READ_PROVIDER_ORDER.filter((p) => Boolean(this.keys[p]));
  }

  getAvailableResearchProviders() {
    return RESEARCH_PROVIDER_ORDER.filter((p) => Boolean(this.keys[p]));
  }

  hasAnyProvider() {
    return Object.values(this.keys).some(Boolean);
  }

  pickProvider(requested, allowedOrder, label) {
    const available = allowedOrder.filter((p) => Boolean(this.keys[p]));
    if (available.length === 0) {
      throw new Error(`No ${label} providers are configured on the hub.`);
    }
    if (!requested || requested === "auto") {
      return available[0];
    }
    if (!allowedOrder.includes(requested)) {
      throw new Error(`Unsupported ${label} provider '${requested}'. Available: ${available.join(", ")}`);
    }
    if (!this.keys[requested]) {
      throw new Error(`Provider '${requested}' is not configured. Available: ${available.join(", ")}`);
    }
    return requested;
  }

  async search(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) throw new Error("query must be non-empty.");
    const requested = opts.provider || "auto";
    if (requested === "auto") {
      const candidates = this.getAvailableSearchProviders();
      if (candidates.length === 0) {
        throw new Error("No search providers are configured on the hub.");
      }
      const errors = [];
      for (const candidate of candidates) {
        try {
          return await this.searchWithProvider(candidate, q, opts);
        } catch (err) {
          errors.push(`${candidate}: ${err?.message || String(err)}`);
        }
      }
      throw new Error(`All search providers failed: ${errors.join(" | ")}`);
    }
    const provider = this.pickProvider(requested, SEARCH_PROVIDER_ORDER, "search");
    return await this.searchWithProvider(provider, q, opts);
  }

  async searchWithProvider(provider, q, opts = {}) {
    const count = clamp(opts.count, 1, 20, 5);
    const doFetch = this.fetch;

    if (provider === "kagi") {
      const url = new URL("https://kagi.com/api/v0/search");
      url.searchParams.set("q", q);
      url.searchParams.set("limit", String(count));
      const resp = await doFetch(url.toString(), {
        headers: {
          Authorization: `Bot ${this.keys.kagi}`,
          Accept: "application/json",
        },
      });
      if (!resp.ok) throw new Error(`Kagi Search API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const items = (json?.data || [])
        .filter((d) => d && d.t === 0)
        .slice(0, count)
        .map((d) => ({
          title: d.title || "",
          url: d.url || "",
          snippet: d.snippet || "",
          published: d.published || null,
        }));
      return { provider: "kagi", query: q, count: items.length, results: items };
    }

    if (provider === "brave") {
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", q);
      url.searchParams.set("count", String(count));
      if (opts.freshness) url.searchParams.set("freshness", String(opts.freshness));
      const resp = await doFetch(url.toString(), {
        headers: {
          "X-Subscription-Token": this.keys.brave,
          Accept: "application/json",
        },
      });
      if (!resp.ok) throw new Error(`Brave Search API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const items = (json?.web?.results || []).slice(0, count).map((r) => ({
        title: r.title || "",
        url: r.url || "",
        snippet: r.description || "",
        published: r.age || r.page_age || null,
      }));
      return { provider: "brave", query: q, count: items.length, results: items };
    }

    if (provider === "tavily") {
      const body = {
        query: q,
        max_results: count,
        search_depth: opts.depth === "advanced" ? "advanced" : "basic",
        include_answer: opts.includeAnswer === true,
      };
      if (Array.isArray(opts.includeDomains) && opts.includeDomains.length > 0) {
        body.include_domains = opts.includeDomains;
      }
      if (Array.isArray(opts.excludeDomains) && opts.excludeDomains.length > 0) {
        body.exclude_domains = opts.excludeDomains;
      }
      const resp = await doFetch("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.keys.tavily}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`Tavily Search API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      const items = (json?.results || []).slice(0, count).map((r) => ({
        title: r.title || "",
        url: r.url || "",
        snippet: r.content || "",
        published: r.published_date || null,
        score: r.score ?? null,
      }));
      return {
        provider: "tavily",
        query: q,
        answer: json?.answer || null,
        count: items.length,
        results: items,
      };
    }

    // Jina Search (s.jina.ai)
    const jinaUrl = `https://s.jina.ai/${encodeURIComponent(q)}`;
    const resp = await doFetch(jinaUrl, {
      headers: {
        Authorization: `Bearer ${this.keys.jina}`,
        Accept: "application/json",
      },
    });
    if (!resp.ok) throw new Error(`Jina Search API ${resp.status}: ${await readErrorSnippet(resp)}`);
    const json = await resp.json();
    const items = (json?.data || []).slice(0, count).map((r) => ({
      title: r.title || "",
      url: r.url || "",
      snippet: r.description || String(r.content || "").slice(0, 500),
      published: null,
    }));
    return { provider: "jina", query: q, count: items.length, results: items };
  }

  async readUrl(rawUrl, opts = {}) {
    const targetUrl = validatePublicHttpUrl(rawUrl);
    const provider = this.pickProvider(opts.provider, READ_PROVIDER_ORDER, "web reader");
    const maxChars = clamp(opts.maxChars, 500, 80000, 20000);
    const doFetch = this.fetch;

    if (provider === "jina") {
      const resp = await doFetch(`https://r.jina.ai/${targetUrl}`, {
        headers: {
          Authorization: `Bearer ${this.keys.jina}`,
          Accept: "application/json",
        },
      });
      if (!resp.ok) throw new Error(`Jina Reader API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const contentType = resp.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const json = await resp.json();
        const data = json?.data || json;
        const { text, truncated, totalChars } = truncateText(data?.content || "", maxChars);
        return {
          provider: "jina",
          url: data?.url || targetUrl,
          title: data?.title || null,
          truncated,
          totalChars,
          content: text,
        };
      }
      const rawText = await resp.text();
      const { text, truncated, totalChars } = truncateText(rawText, maxChars);
      return {
        provider: "jina",
        url: targetUrl,
        title: null,
        truncated,
        totalChars,
        content: text,
      };
    }

    // Tavily Extract
    const resp = await doFetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.keys.tavily}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        urls: [targetUrl],
        extract_depth: opts.depth === "advanced" ? "advanced" : "basic",
      }),
    });
    if (!resp.ok) throw new Error(`Tavily Extract API ${resp.status}: ${await readErrorSnippet(resp)}`);
    const json = await resp.json();
    const first = json?.results?.[0];
    if (!first) {
      const failed = json?.failed_results?.[0]?.error || "URL extraction returned no content.";
      throw new Error(`Tavily Extract failed: ${failed}`);
    }
    const { text, truncated, totalChars } = truncateText(first.raw_content || "", maxChars);
    return {
      provider: "tavily",
      url: first.url || targetUrl,
      title: null,
      truncated,
      totalChars,
      content: text,
    };
  }

  async research(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) throw new Error("query must be non-empty.");
    const provider = this.pickProvider(opts.provider, RESEARCH_PROVIDER_ORDER, "research");
    const doFetch = this.fetch;

    if (provider === "perplexity") {
      const model = String(opts.model || "sonar-pro").trim();
      const resp = await doFetch("https://api.perplexity.ai/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.keys.perplexity}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [
            ...(opts.system ? [{ role: "system", content: String(opts.system) }] : []),
            { role: "user", content: q },
          ],
          max_tokens: clamp(opts.maxTokens, 128, 8192, 2048),
        }),
      });
      if (!resp.ok) throw new Error(`Perplexity API ${resp.status}: ${await readErrorSnippet(resp)}`);
      const json = await resp.json();
      return {
        provider: "perplexity",
        model: json?.model || model,
        answer: json?.choices?.[0]?.message?.content || "",
        citations: json?.citations || [],
        usage: json?.usage || null,
      };
    }

    // Kagi FastGPT
    const resp = await doFetch("https://kagi.com/api/v0/fastgpt", {
      method: "POST",
      headers: {
        Authorization: `Bot ${this.keys.kagi}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query: q }),
    });
    if (!resp.ok) throw new Error(`Kagi FastGPT API ${resp.status}: ${await readErrorSnippet(resp)}`);
    const json = await resp.json();
    return {
      provider: "kagi",
      model: "fastgpt",
      answer: json?.data?.output || "",
      citations: (json?.data?.references || []).map((ref) => ({
        title: ref.title || "",
        url: ref.url || "",
        snippet: ref.snippet || "",
      })),
      usage: json?.data?.tokens ? { total_tokens: json.data.tokens } : null,
    };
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

export function registerSearchTools(server, keys = {}, options = {}) {
  const z = options.z || defaultZ;
  const client = options.client || new SearchHubClient(keys, { fetchImpl: options.fetchImpl });
  const searchProviders = client.getAvailableSearchProviders();
  const readProviders = client.getAvailableReadProviders();
  const researchProviders = client.getAvailableResearchProviders();
  const registered = [];

  if (searchProviders.length > 0) {
    server.tool(
      "web_search",
      `Search the live web using configured providers (${searchProviders.join(", ")}). Defaults to 'auto'.`,
      {
        query: z.string().min(1).describe("Search query."),
        provider: z.enum(["auto", "kagi", "brave", "tavily", "jina"]).optional().default("auto")
          .describe(`Search provider (${searchProviders.join(", ")}, or 'auto').`),
        count: z.number().optional().default(5).describe("Number of results (1-20)."),
        depth: z.enum(["basic", "advanced"]).optional().default("basic").describe("Tavily search depth."),
        freshness: z.string().optional().describe("Optional Brave freshness filter (pd, pw, pm, py)."),
        includeAnswer: z.boolean().optional().default(false).describe("Include Tavily synthesized answer."),
        includeDomains: z.array(z.string()).optional().describe("Optional Tavily domain allowlist."),
        excludeDomains: z.array(z.string()).optional().describe("Optional Tavily domain blocklist."),
      },
      runJson(async (args) => await client.search(args.query, args)),
    );
    registered.push("web_search");
  }

  if (readProviders.length > 0) {
    server.tool(
      "web_read",
      `Fetch and extract clean readable Markdown/text from a public web URL (${readProviders.join(", ")}).`,
      {
        url: z.string().min(1).describe("Public http:// or https:// URL to read."),
        provider: z.enum(["auto", "jina", "tavily"]).optional().default("auto")
          .describe(`Reader backend (${readProviders.join(", ")}, or 'auto').`),
        depth: z.enum(["basic", "advanced"]).optional().default("basic").describe("Tavily extraction depth."),
        maxChars: z.number().optional().default(20000).describe("Max characters to return (500-80000)."),
      },
      runJson(async (args) => await client.readUrl(args.url, args)),
    );
    registered.push("web_read");
  }

  if (researchProviders.length > 0) {
    server.tool(
      "web_research",
      `Run a cited web research query using ${researchProviders.join(", ")}. Returns a synthesized answer with source citations.`,
      {
        query: z.string().min(1).describe("Research question."),
        provider: z.enum(["auto", "perplexity", "kagi"]).optional().default("auto")
          .describe(`Research backend (${researchProviders.join(", ")}, or 'auto').`),
        model: z.string().optional().describe("Optional Perplexity model override (default 'sonar-pro')."),
        system: z.string().optional().describe("Optional system instruction for Perplexity."),
        maxTokens: z.number().optional().default(2048).describe("Max answer tokens (128-8192)."),
      },
      runJson(async (args) => await client.research(args.query, args)),
    );
    registered.push("web_research");
  }

  return {
    client,
    registered,
    searchProviders,
    readProviders,
    researchProviders,
  };
}
