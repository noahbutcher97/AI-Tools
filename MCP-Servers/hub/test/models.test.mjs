import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelHubClient } from "../src/tools/models.mjs";

function jsonResp(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("ModelHubClient sends provider-correct requests without leaking Gemini key in URL and Workers-safe fetch", async () => {
  const calls = [];
  const client = new ModelHubClient(
    {
      openai: "sk-openai",
      gemini: "AIza-secret",
      grok: "xai-secret",
      deepseek: "ds-secret",
      kimi: "kimi-secret",
      anthropic: "ant-secret",
    },
    {
      fetchImpl: async function strictFetch(url, opts) {
        if (this && this !== globalThis) {
          throw new TypeError("Illegal invocation");
        }
        calls.push({ url, opts });
        if (url.includes("generativelanguage.googleapis.com")) {
          assert.ok(!url.includes("AIza-secret"), "Gemini API key must never appear in request URL");
          assert.equal(opts.headers["x-goog-api-key"], "AIza-secret");
          return jsonResp(200, {
            modelVersion: "gemini-3.8-flash",
            candidates: [{ content: { parts: [{ text: "Gemini reply" }] }, finishReason: "STOP" }],
          });
        }
        if (url.includes("api.anthropic.com")) {
          assert.equal(opts.headers["x-api-key"], "ant-secret");
          return jsonResp(200, {
            model: "claude-opus-5-5",
            content: [{ type: "text", text: "Claude reply" }],
            stop_reason: "end_turn",
          });
        }
        return jsonResp(200, {
          model: JSON.parse(opts.body).model,
          choices: [{ message: { content: `Reply from ${new URL(url).hostname}` }, finish_reason: "stop" }],
        });
      },
    },
  );

  const oa = await client.ask("openai", "hi", { maxTokens: 512 });
  assert.equal(oa.provider, "openai");
  assert.equal(JSON.parse(calls[0].opts.body).max_completion_tokens, 512);

  const gm = await client.ask("gemini", "hi", { system: "Be brief" });
  assert.equal(gm.text, "Gemini reply");

  const gr = await client.ask("grok", "hi");
  assert.match(gr.text, /api\.x\.ai/);

  const an = await client.ask("anthropic", "hi");
  assert.equal(an.text, "Claude reply");
});

test("ModelHubClient compare runs providers in parallel and isolates per-provider errors", async () => {
  const client = new ModelHubClient(
    { openai: "sk-1", gemini: "gm-1", grok: "xk-1" },
    {
      fetchImpl: async (url) => {
        if (url.includes("api.x.ai")) {
          return new Response("rate limit", { status: 429 });
        }
        if (url.includes("generativelanguage")) {
          return jsonResp(200, { candidates: [{ content: { parts: [{ text: "G ok" }] } }] });
        }
        return jsonResp(200, { choices: [{ message: { content: "O ok" } }] });
      },
    },
  );

  const cmp = await client.compare(["openai", "gemini", "grok"], "compare this");
  assert.equal(cmp.succeeded, 2);
  assert.equal(cmp.failed, 1);
  assert.equal(cmp.results.find((r) => r.provider === "grok").ok, false);
  assert.match(cmp.results.find((r) => r.provider === "grok").error, /429/);
});

test("ModelHubClient listModels returns filtered model IDs", async () => {
  const client = new ModelHubClient(
    { gemini: "gm-1", openai: "sk-1" },
    {
      fetchImpl: async (url) => {
        if (url.includes("generativelanguage")) {
          return jsonResp(200, { models: [{ name: "models/gemini-3.8-flash" }, { name: "models/embedding-001" }] });
        }
        return jsonResp(200, { data: [{ id: "gpt-6.2-sol" }, { id: "whisper-1" }] });
      },
    },
  );

  const g = await client.listModels("gemini", { filter: "gemini" });
  assert.deepEqual(g.models, ["gemini-3.8-flash"]);

  const o = await client.listModels("openai", { filter: "gpt" });
  assert.deepEqual(o.models, ["gpt-6.2-sol"]);
});
