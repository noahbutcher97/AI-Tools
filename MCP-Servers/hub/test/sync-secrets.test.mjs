import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deriveDiscordBotUserId,
  extractSingleSecretFromText,
  extractSyncPlan,
  parseEnvText,
} from "../scripts/sync-secrets.mjs";

test("parseEnvText handles comments, export prefix, quotes, and ignores blank values", () => {
  const parsed = parseEnvText(`
    # comment
    CLOUDFLARE_API_TOKEN="cf-tok-1"
    export DISCORD_BOT_TOKEN='disc-tok-1'
    GITHUB_CLIENT_ID=gh-id-1
    GITHUB_CLIENT_SECRET=
    UNRELATED_KEY=ignore-me
  `);

  assert.deepEqual(parsed, {
    CLOUDFLARE_API_TOKEN: "cf-tok-1",
    DISCORD_BOT_TOKEN: "disc-tok-1",
    GITHUB_CLIENT_ID: "gh-id-1",
    UNRELATED_KEY: "ignore-me",
  });
});

test("extractSyncPlan never uploads CLOUDFLARE_API_TOKEN or non-allowlisted keys to the Worker", () => {
  const plan = extractSyncPlan(
    {
      CLOUDFLARE_API_TOKEN: "cf-deploy-token",
      DISCORD_BOT_TOKEN: "bot-token",
      GITHUB_CLIENT_ID: "gh-id",
      GITHUB_CLIENT_SECRET: "gh-secret",
      RANDOM_SECRET: "should-not-upload",
    },
    {},
  );

  assert.equal(plan.hasCloudflareToken, true);
  assert.deepEqual(plan.secretNames, [
    "DISCORD_BOT_TOKEN",
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
  ]);
  assert.equal("CLOUDFLARE_API_TOKEN" in plan.workerSecrets, false);
  assert.equal("RANDOM_SECRET" in plan.workerSecrets, false);
  assert.deepEqual(plan.skippedKeys, ["RANDOM_SECRET"]);
});

test("deriveDiscordBotUserId decodes public snowflake from first token segment", () => {
  const fakeToken = `${Buffer.from("1576959745233916024").toString("base64")}.xxxxxx.yyyyyy`;
  assert.equal(deriveDiscordBotUserId(fakeToken), "1576959745233916024");
  assert.equal(deriveDiscordBotUserId("not-a-snowflake.x.y"), null);
});

test("extractSingleSecretFromText handles raw tokens, KEY=value, and metadata-prefixed key files", () => {
  assert.equal(extractSingleSecretFromText("# comment\n\nsk-raw-token-1234567890\n"), "sk-raw-token-1234567890");
  assert.equal(extractSingleSecretFromText("OPENAI_API_KEY=\"sk-env-456\"\n"), "sk-env-456");
  assert.equal(
    extractSingleSecretFromText("Name: MyApp\nProject Name : Demo\nKey Name: primary\nAPI Key : AIzaRealKey12345\n"),
    "AIzaRealKey12345",
  );
  assert.equal(
    extractSingleSecretFromText("API: xAI\nKey: xai-real-key-999\n"),
    "xai-real-key-999",
  );
  assert.equal(
    extractSingleSecretFromText("Key Name: old\nKey: ds-old\n\nKey Name: new\nKey: ds-new\n"),
    "ds-new",
  );
  assert.equal(extractSingleSecretFromText("# empty\n"), "");
});
