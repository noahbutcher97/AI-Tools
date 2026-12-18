import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const provider = /claude|codex|antigravity|gemini|grok|hermes|opencode/i;
const launcher = /\bcursor-agent\b|\bCursor\b/;

// Keep literal contents and line numbers. Each interpolation re-enters code
// with its own brace depth, even when a template occurs inside another one.
function stripComments(source) {
  let i = 0;
  const chars = source.split("");
  function literal(delimiter) {
    i++;
    let inClass = false;
    while (i < source.length) {
      const ch = source[i++];
      if (ch === "\\") { i++; continue; }
      if (delimiter === "/") {
        if (ch === "[") inClass = true;
        if (ch === "]") inClass = false;
        if (ch === "\n" || ch === "\r") throw new Error("unterminated regex");
      }
      if (ch === delimiter && !inClass) return;
      if (delimiter === "`" && ch === "$" && source[i] === "{") {
        i++;
        code(true);
      }
    }
    throw new Error("unterminated literal");
  }

  function code(interpolation = false) {
    let depth = interpolation ? 1 : 0;
    let expressionStart = true;
    const word = /[\w$]+/y;
    while (i < source.length) {
      const ch = source[i], next = source[i + 1];
      if (/\s/.test(ch)) { i++; continue; }
      const hashbang = i === 0 && source.startsWith("#!");
      if (hashbang || (ch === "/" && (next === "/" || next === "*"))) {
        const start = i;
        i += 2;
        if (hashbang || next === "/") {
          while (i < source.length && !/[\r\n\u2028\u2029]/.test(source[i])) i++;
        } else {
          const end = source.indexOf("*/", i);
          if (end < 0) throw new Error("unterminated comment");
          i = end + 2;
        }
        for (let j = start; j < i; j++) if (!/\s/.test(chars[j])) chars[j] = " ";
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`" || (ch === "/" && expressionStart)) {
        literal(ch);
        expressionStart = false;
        continue;
      }
      word.lastIndex = i;
      const token = word.exec(source);
      if (token) {
        i = word.lastIndex;
        expressionStart = /^(return|throw|case|yield|await|typeof|void|delete|new|in|of|instanceof|else|do)$/.test(token[0]);
        continue;
      }
      i++;
      if (ch === "{") depth++;
      if (ch === "}") {
        depth--;
        if (interpolation && depth === 0) return;
      }
      if ((ch === "+" || ch === "-") && ch === next) { i++; continue; }
      expressionStart = !")]}.".includes(ch);
    }
  }
  code();
  return chars.join("");
}

test("comment markers in strings, regular expressions and nested templates preserve provider hits", () => {
  for (const fixture of [
    "'escaped\\' // Codex'", '"escaped\\" /* Claude */"',
    "const pattern = /[//]gemini/;", "return /[/*]grok[*/]/i;",
    "x => /https?:\\/\\/hermes/;", "value / 2 + /[//]opencode/.test(value)",
    "`// antigravity`", "`/* ${ { a: `nested ${ /[//]Codex/ }` }.a } */`",
  ]) {
    assert.equal(stripComments(fixture), fixture);
    assert.match(stripComments(fixture), provider);
  }
});

test("real comments are removed inside and outside interpolations", () => {
  const result = stripComments("/* Codex */ `${ { x: `${ /* Claude */ 1 }` }.x // Gemini\n }` // Cursor");
  assert.doesNotMatch(result, provider);
  assert.doesNotMatch(result, launcher);
  assert.match(stripComments("`${ 1 /* Claude */ + 'Cursor' }`"), launcher);
  assert.match(stripComments("'cursor-agent'"), launcher);
  assert.doesNotMatch(stripComments("cursor.kind"), launcher);
  assert.doesNotMatch(stripComments("#!Codex\ncursor.kind"), provider);
});

test("relay core has no provider literals outside comments", () => {
  const excluded = new Set([
    "builtin-adapters.mjs", "installed-readers.mjs", "unlisted-clients.mjs",
    "completion-broker.mjs", "completion-jobs.mjs", "completion-protocol.mjs",
    "completion-session.mjs", "completion-worker.mjs", "run-handoff.mjs", "run-job.mjs",
  ]);
  const hits = [];
  for (const file of fs.readdirSync(new URL(".", import.meta.url))) {
    if (!file.endsWith(".mjs") || /(?:\.test|-adapter|-reader)\.mjs$/.test(file) || excluded.has(file)) continue;
    const source = fs.readFileSync(new URL(file, import.meta.url), "utf8");
    stripComments(source).split("\n").forEach((line, index) => {
      if (provider.test(line) || launcher.test(line)) hits.push(file + ":" + (index + 1) + " " + line.trim());
    });
  }
  assert.deepEqual(hits, []);
});
