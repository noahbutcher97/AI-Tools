import assert from "node:assert/strict";
import { test } from "node:test";

import { buildValidationHeaders, fieldPrompt } from "./install.mjs";

test("buildValidationHeaders supports explicit auth headers with interpolation", () => {
  const headers = buildValidationHeaders(
    { type: "header", header: "Authorization", value: "Bot {DISCORD_BOT_TOKEN}" },
    { DISCORD_BOT_TOKEN: "abc123" },
  );

  assert.equal(headers.Authorization, "Bot abc123");
});

test("buildValidationHeaders rejects invalid auth header names", () => {
  assert.throws(
    () => buildValidationHeaders(
      { type: "header", header: "Bad Header", value: "Bot {DISCORD_BOT_TOKEN}" },
      { DISCORD_BOT_TOKEN: "abc123" },
    ),
    /Invalid auth header name/,
  );
});

test("fieldPrompt shows a manifest example as a hint, never as the Enter default", () => {
  const field = { label: "Atlassian site name", examplePlaceholder: "example-site" };
  assert.deepEqual(fieldPrompt(field, undefined), { label: "Atlassian site name (e.g. example-site)", fallback: "" });
  assert.deepEqual(fieldPrompt(field, ""), { label: "Atlassian site name (e.g. example-site)", fallback: "" });
  assert.deepEqual(fieldPrompt(field, "saved-site"), { label: "Atlassian site name", fallback: "saved-site" });
  assert.deepEqual(fieldPrompt({ label: "Org" }, undefined), { label: "Org", fallback: "" });
});
