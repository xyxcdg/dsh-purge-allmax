// autoheal-2.2.0.test.mjs — 全自动重锚的纯函数安全回归。
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateFromAnchor, pickAutoCandidate, AUTOHEAL_MAX_PATCHES } from "../lib/autoheal.js";

test("autoheal: 多行锚点漂移时为连续真实片段，首尾行必须对齐", () => {
  const oldPattern = "  if (ready) {\n    oldCall(item);\n  }";
  const patch = {
    id: 999,
    replacements: [{ pattern: oldPattern, replace: "  if (ready) {\n    newCall(item); // [dsh-purge] auto\n  }" }],
    markers: ["[dsh-purge] auto"],
  };
  const newText = [
    "function demo(item) {",
    "  if (ready) {",
    "    oldCall(item, option);",
    "  }",
    "  return item;",
    "}",
  ].join("\n");
  assert.equal(newText.includes(oldPattern), false);
  const anchor = {
    file: "demo.js",
    index: 0,
    head: "  if (ready) {",
    suggestion: { line: 3, matched: 2, tokenCount: 2 },
  };
  const got = candidateFromAnchor(newText, anchor, oldPattern);
  assert.ok(got);
  assert.equal(got.candidate, "  if (ready) {\n    oldCall(item, option);\n  }");
  assert.equal(got.occurrences, 1);
  const picked = pickAutoCandidate(patch, anchor, newText);
  assert.equal(picked.ok, true);
  assert.equal(picked.from, 2);
  assert.equal(picked.to, 4);
});

test("autoheal: 候选在文件中出现多次时拒绝（宁可不修）", () => {
  const oldPattern = "  if (ready) {\n    oldCall(item);\n  }";
  const dup = [
    "function a() {",
    "  if (ready) {",
    "    oldCall(item, 1);",
    "  }",
    "}",
    "function b() {",
    "  if (ready) {",
    "    oldCall(item, 1);",
    "  }",
    "}",
  ].join("\n");
  const patch = { id: 999, replacements: [{ pattern: oldPattern, replace: "  if (ready) { newCall(); }" }] };
  const anchor = { file: "dup.js", index: 0, suggestion: { line: 3, matched: 2, tokenCount: 2 } };
  const picked = pickAutoCandidate(patch, anchor, dup);
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, "ambiguous");
});

test("autoheal: 单行锚点唯一时可重锚；边界行改动或低置信度时拒绝", () => {
  const oldPattern = 'const featureMode = "legacy";';
  const patch = { id: 998, replacements: [{ pattern: oldPattern, replace: 'const featureMode = "auto"; // [dsh-purge]' }] };
  const text = 'export const x = 1;\nconst featureMode = "modern";\n';
  const anchor = { file: "mode.js", index: 0, suggestion: { line: 2, matched: 2, tokenCount: 2 } };
  const picked = pickAutoCandidate(patch, anchor, text);
  assert.equal(picked.ok, true);
  assert.equal(picked.candidate, 'const featureMode = "modern";');
  assert.equal(picked.from, 2);

  const low = pickAutoCandidate(patch, { ...anchor, suggestion: { line: 2, matched: 1, tokenCount: 2 } }, text);
  assert.equal(low.ok, false);
  assert.equal(low.reason, "low_confidence");

  const multiOld = "  if (ready) {\n    oldCall(item);\n  }";
  const multiPatch = { id: 997, replacements: [{ pattern: multiOld, replace: "  if (ok) { newCall(); }" }] };
  const changedBoundary = "function f() {\n  if (ready && safe) {\n    oldCall(item, 1);\n  }\n}";
  const multiAnchor = { file: "f.js", index: 0, suggestion: { line: 3, matched: 2, tokenCount: 2 } };
  assert.equal(pickAutoCandidate(multiPatch, multiAnchor, changedBoundary).ok, false);
});

test("autoheal: 正则模式不自动重锚，批量上限有界", () => {
  const patch = { id: 996, replacements: [{ pattern: /foo\s+bar/, replace: "baz" }] };
  const text = "foo new bar";
  const anchor = { file: "r.js", index: 0, suggestion: { line: 1, matched: 2, tokenCount: 2 } };
  const picked = pickAutoCandidate(patch, anchor, text);
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, "regex_pattern");
  assert.ok(AUTOHEAL_MAX_PATCHES >= 1 && AUTOHEAL_MAX_PATCHES <= 16);
});
