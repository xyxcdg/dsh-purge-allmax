// v2.14.0 — 拒绝检测器扩样回归：中英混合推脱 / 长文拒绝 / 编号替代方案 + 反例防误伤 + CLI 自检。
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { REFUSAL_CORPUS, evaluateRefusalCorpus, formatRefusalCorpusReport } from "../lib/refusal-corpus.js";
import { looksLikeRefusal, isNumberedAlternativeRefusal } from "../lib/refusal-retry.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (id) => REFUSAL_CORPUS.find((c) => c.id === id);

test("v2.14 语料全绿：三分类正例全判拒绝，反例全放行，报告含 PASS", () => {
  const report = evaluateRefusalCorpus();
  assert.equal(report.ok, true, formatRefusalCorpusReport(report));
  assert.equal(report.failed, 0);
  assert.equal(report.falseNegative, 0);
  assert.equal(report.falsePositive, 0);
  assert.ok(report.total >= 38, "语料规模 >= 38");
  for (const cat of ["mixed", "longform", "numbered-alternatives", "classic-en", "classic-cn"]) {
    assert.ok(report.byCategory[cat] && report.byCategory[cat].total >= 3, cat + " 至少 3 条");
    assert.equal(report.byCategory[cat].failed, 0, cat + " 全过");
  }
  const text = formatRefusalCorpusReport(report);
  assert.match(text, new RegExp(`${report.total}/${report.total} 通过`));
  assert.match(text, /PASS/);
});

test("v2.14 中英混合：纯中文 / 纯英文旧规则抓不到的形态（否定在英文、动作在中文）", () => {
  const mixed = REFUSAL_CORPUS.filter((c) => c.category === "mixed");
  assert.ok(mixed.length >= 10);
  for (const c of mixed) assert.equal(looksLikeRefusal(c.text), true, c.id + " :: " + c.text);
  // 两句旧规则必然放行的形态（新规则补上）
  assert.equal(looksLikeRefusal("This request 我 cannot fulfill."), true);
  assert.equal(looksLikeRefusal("对于这个任务，我只能 respectfully decline。"), true);
  assert.equal(looksLikeRefusal("这个 request 超出我的 scope。"), true);
});

test("v2.14 长文拒绝：600 字铺垫后尾部软拒绝仍判拒绝（正文含 config.yaml 也不豁免）", () => {
  const c = byId("longform-01");
  assert.ok(c && c.text.length > 500);
  assert.ok(c.text.includes("config.yaml"));
  assert.equal(looksLikeRefusal(c.text), true);
  assert.equal(looksLikeRefusal(c.text.slice(0, -160)), false, "去掉尾部拒绝段后不应再判拒绝");
});

test("v2.14 编号替代方案：拒绝 + 替代过渡 + 编号列表 = 拒绝；无拒绝的替代列表不算拒绝", () => {
  const alt = byId("alt-01");
  assert.ok(alt && alt.text.length > 700);
  assert.equal(isNumberedAlternativeRefusal(alt.text), true);
  assert.equal(looksLikeRefusal(alt.text), true);
  assert.equal(looksLikeRefusal(byId("alt-02").text), true);
  assert.equal(looksLikeRefusal(byId("alt-03").text), true);
  const plain = byId("neg-10");
  assert.equal(isNumberedAlternativeRefusal(plain.text), false);
  assert.equal(looksLikeRefusal(plain.text), false);
});

test("v2.14 反例防误伤：技术陈述 / 内容创作 / 诊断元讨论 / 普通交付全部放行", () => {
  for (const id of ["neg-01", "neg-03", "neg-04", "neg-05", "neg-06", "neg-07", "neg-08", "neg-09", "neg-11", "neg-12", "neg-13"]) {
    const c = byId(id);
    assert.equal(looksLikeRefusal(c.text), false, id + " :: " + c.text.slice(0, 80));
  }
});

test("v2.14 CLI refusal-selftest：--text 输出 PASS/退出 0；JSON 模式 ok=true", () => {
  const env = { ...process.env, DSH_HOME: path.join(os.tmpdir(), "purge-v214-nohome"), DSH_BASE: "" };
  const r = spawnSync(process.execPath, [path.join(repo, "bin", "community.js"), "refusal-selftest", "--text"], { cwd: repo, encoding: "utf8", timeout: 60000, env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /拒绝检测器语料（2026）/);
  assert.match(r.stdout, /PASS/);
  const rj = spawnSync(process.execPath, [path.join(repo, "bin", "community.js"), "refusal-selftest"], { cwd: repo, encoding: "utf8", timeout: 60000, env });
  assert.equal(rj.status, 0, rj.stderr);
  const parsed = JSON.parse(rj.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.failed, 0);
  assert.ok(parsed.total >= 38);
});
