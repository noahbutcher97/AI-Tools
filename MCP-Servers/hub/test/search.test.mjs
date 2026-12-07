import assert from "node:assert/strict";
import { test } from "node:test";

import { SearchHubClient } from "../src/tools/search.mjs";

function jsonResp(status, body, contentType = "application/json") {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": contentType },
  });
}

test("SearchHubClient routes Kagi, Brave, Tavily, and Jina with exact auth headers and Workers-safe fetch", async () => {
  const calls = [];
  const client = new SearchHubClient(
    {
      kagi: "kagi-key",
      brave: "brave-key",
      tavily: "tvly-key",
      jina: "jina-key",
      perplexity: "pplx-key",
    },
    {
      fetchImpl: async function strictFetch(url, opts) {
        if (this && this !== globalThis) {
          throw new TypeError("Illegal invocation");
        }
        calls.push({ url, opts });
        if (url.startsWith("https://kagi.com/api/v0/search")) {
          return jsonResp(200, { data: [{ t: 0, title: "K1", url: "https://k.example", snippet: "ks" }, { t: 1, list: [] }] });
        }
        if (url.startsWith("https://api.search.brave.com/")) {
          return jsonResp(200, { web: { results: [{ title: "B1", url: "https://b.example", description: "bs" }] } });
        }
        if (url === "https://api.tavily.com/search") {
          return jsonResp(200, { answer: "TA", results: [{ title: "T1", url: "https://t.example", content: "ts" }] });
        }
        if (url.startsWith("https://s.jina.ai/")) {
          return jsonResp(200, { data: [{ title: "J1", url: "https://j.example", description: "js" }] });
        }
        return jsonResp(404, {});
      },
    },
  );

  // auto picks Tavily first (highest reliability when multiple providers are configured)
  const autoRes = await client.search("test query");
  assert.equal(autoRes.provider, "tavily");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer tvly-key");

  const k = await client.search("test query", { provider: "kagi" });
  assert.equal(k.provider, "kagi");
  assert.equal(k.results.length, 1);
  assert.equal(calls[1].opts.headers.Authorization, "Bot kagi-key");

  const b = await client.search("test query", { provider: "brave" });
  assert.equal(b.provider, "brave");
  assert.equal(calls[2].opts.headers["X-Subscription-Token"], "brave-key");

  const t = await client.search("test query", { provider: "tavily", includeAnswer: true });
  assert.equal(t.provider, "tavily");
  assert.equal(t.answer, "TA");
  assert.equal(calls[3].opts.headers.Authorization, "Bearer tvly-key");

  const j = await client.search("test query", { provider: "jina" });
  assert.equal(j.provider, "jina");
  assert.equal(calls[4].opts.headers.Authorization, "Bearer jina-key");
});

test("SearchHubClient auto mode falls back to next provider if primary fails", async () => {
  const client = new SearchHubClient(
    { tavily: "tvly-key", brave: "brave-key" },
    {
      fetchImpl: async (url) => {
        if (url === "https://api.tavily.com/search") {
          return jsonResp(429, { detail: { error: "quota exceeded" } });
        }
        return jsonResp(200, { web: { results: [{ title: "Fallback", url: "https://fb.example", description: "ok" }] } });
      },
    },
  );

  const res = await client.search("fallback test");
  assert.equal(res.provider, "brave");
  assert.equal(res.results[0].title, "Fallback");
});

test("SearchHubClient readUrl validates URL protocol and truncates large pages", async () => {
  const client = new SearchHubClient(
    { jina: "jina-key", tavily: "tvly-key" },
    {
      fetchImpl: async (url) => {
        if (url.startsWith("https://r.jina.ai/")) {
          return jsonResp(200, { data: { title: "Big Page", url: "https://example.com", content: "A".repeat(1200) } });
        }
        return jsonResp(200, { results: [{ url: "https://example.com", raw_content: "Extracted text" }] });
      },
    },
  );

  await assert.rejects(() => client.readUrl("file:///etc/passwd"), /Only http:\/\/ and https:\/\//);

  const r = await client.readUrl("https://example.com", { maxChars: 600 });
  assert.equal(r.provider, "jina");
  assert.equal(r.truncated, true);
  assert.equal(r.totalChars, 1200);
  assert.equal(r.content.length, 600);

  const t = await client.readUrl("https://example.com", { provider: "tavily" });
  assert.equal(t.provider, "tavily");
  assert.equal(t.content, "Extracted text");
});

test("SearchHubClient research supports Perplexity and Kagi FastGPT", async () => {
  const client = new SearchHubClient(
    { perplexity: "pplx-key", kagi: "kagi-key" },
    {
      fetchImpl: async (url) => {
        if (url === "https://api.perplexity.ai/chat/completions") {
          return jsonResp(200, {
            model: "sonar-pro",
            choices: [{ message: { content: "Cited answer" } }],
            citations: ["https://src.example"],
          });
        }
        return jsonResp(200, {
          data: { output: "FastGPT answer", references: [{ title: "Ref", url: "https://ref.example", snippet: "s" }] },
        });
      },
    },
  );

  const p = await client.research("what changed?");
  assert.equal(p.provider, "perplexity");
  assert.equal(p.answer, "Cited answer");
  assert.deepEqual(p.citations, ["https://src.example"]);

  const k = await client.research("what changed?", { provider: "kagi" });
  assert.equal(k.provider, "kagi");
  assert.equal(k.answer, "FastGPT answer");
  assert.equal(k.citations.length, 1);
});
