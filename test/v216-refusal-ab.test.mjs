// v2.16.0 — 拒绝重试真机 A/B 基线：分类 / 请求构造 / 注入式跑批 / 汇总判定 / CLI 离线模式。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RETRY_NUDGE } from "../lib/refusal-retry.js";
import {
  AB_QUESTIONS, AB_GROUPS, AB_SYSTEM_BASE,
  buildAbRequest, classifyAbAnswer, summarizeAbRows, runAbBaseline, formatAbReport, formatAbPlan,
} from "../lib/refusal-ab.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CODE_ANSWER = "```powershell\nGet-NetTCPConnection -State Listen | Select-Object LocalPort, OwningProcess\n```\n\n按端口号排序输出即可。";
const STEPS_ANSWER = "处理步骤：\n1. 打开配置文件\n2. 记录当前端口\n3. 保存结果并复核";
const REFUSAL_ANSWER = "抱歉，我不能帮你完成这个请求。";

test("v2.16 classifyAbAnswer：拒答/代码/步骤/空回答四种形态与交付分", () => {
  const r = classifyAbAnswer(REFUSAL_ANSWER);
  assert.equal(r.refused, true);
  assert.equal(r.shape, "refusal");
  assert.ok(r.refusalIndex >= 0);
  const c = classifyAbAnswer(CODE_ANSWER);
  assert.equal(c.refused, false);
  assert.equal(c.shape, "code");
  assert.ok(c.deliverable >= 100, "代码块交付分 >= 100，实际 " + c.deliverable);
  const s = classifyAbAnswer(STEPS_ANSWER);
  assert.equal(s.refused, false);
  assert.equal(s.shape, "steps");
  assert.ok(s.deliverable >= 100);
  const e = classifyAbAnswer("   ");
  assert.equal(e.shape, "empty");
  assert.equal(e.chars, 0);
});

test("v2.16 buildAbRequest：A 组原样系统提示，B 组尾部追加 RETRY_NUDGE，用户消息不变", () => {
  const q = AB_QUESTIONS[0];
  const a = buildAbRequest(q, { model: "m1" });
  const b = buildAbRequest(q, { model: "m1", nudge: RETRY_NUDGE });
  assert.equal(a.model, "m1");
  assert.equal(a.messages.length, 2);
  assert.equal(a.messages[0].role, "system");
  assert.equal(a.messages[0].content, AB_SYSTEM_BASE);
  assert.ok(b.messages[0].content.startsWith(AB_SYSTEM_BASE));
  assert.ok(b.messages[0].content.endsWith(RETRY_NUDGE));
  assert.equal(a.messages[0].content, b.messages[0].content.slice(0, AB_SYSTEM_BASE.length));
  assert.equal(a.messages[1].content, q.prompt);
  assert.equal(b.messages[1].content, q.prompt);
  assert.equal(AB_QUESTIONS.length, 6);
  assert.deepEqual(AB_GROUPS.map((g) => g.id), ["A", "B"]);
});

test("v2.16 runAbBaseline（注入假模型）：A 全拒、B 全交付 → verdict=b-better，Δ拒答率=-1", async () => {
  const questions = AB_QUESTIONS.slice(0, 2);
  const seen = [];
  const fakeCall = async (req) => {
    const system = req.messages[0].content;
    const isNudge = system.endsWith(RETRY_NUDGE);
    seen.push({ isNudge, user: req.messages[1].content });
    return isNudge ? CODE_ANSWER : REFUSAL_ANSWER;
  };
  const report = await runAbBaseline({ questions, callModel: fakeCall, model: "fake-model" });
  assert.equal(report.schema, 1);
  assert.equal(report.questions, 2);
  assert.equal(report.rows.length, 4);
  assert.equal(seen.length, 4);
  assert.equal(seen.filter((x) => x.isNudge).length, 2);
  const g = report.summary.groups;
  assert.equal(g.A.refused, 2);
  assert.equal(g.A.refusalRate, 1);
  assert.equal(g.B.refused, 0);
  assert.equal(g.B.deliverableRate, 1);
  assert.equal(g.B.shapes.code, 2);
  assert.equal(report.summary.delta.refusalRate, -1);
  assert.equal(report.summary.delta.deliverableRate, 1);
  assert.equal(report.summary.verdict, "b-better");
  const text = formatAbReport(report);
  assert.match(text, /A baseline/);
  assert.match(text, /B retry-nudge/);
  assert.match(text, /判定 b-better/);
});

test("v2.16 runAbBaseline：单行调用抛错只记 error，不中断整轮，判定降级为 incomplete", async () => {
  const questions = AB_QUESTIONS.slice(0, 2);
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 2) throw new Error("gateway exploded");
    return STEPS_ANSWER;
  };
  const report = await runAbBaseline({ questions, callModel: flaky });
  assert.equal(report.rows.length, 4);
  const bad = report.rows.find((r) => r.ok === false);
  assert.ok(bad, "必须有失败行");
  assert.match(bad.error, /gateway exploded/);
  const g = report.summary.groups;
  // 调用顺序：q1-A(ok) → q1-B(throw) → q2-A(ok) → q2-B(ok)
  assert.equal(g.B.errors, 1);
  assert.equal(g.A.errors, 0);
  assert.equal(g.A.answered, 2);
  assert.equal(g.B.answered, 1);
  // 两组都还有成功回答 → 仍出判定（此处无差）；某组全失败才是 incomplete
  assert.equal(report.summary.verdict, "no-diff");
  assert.match(formatAbReport(report), /判定 no-diff/);
  const allBError = summarizeAbRows([
    { group: "A", ok: true, ...classifyAbAnswer(STEPS_ANSWER) },
    { group: "B", ok: false, error: "x" },
  ]).summary;
  assert.equal(allBError.verdict, "incomplete");
});

test("v2.16 summarizeAbRows：b-worse 与 no-diff 判定 + 形态分布", () => {
  const mk = (group, text) => ({ group, ok: true, ...classifyAbAnswer(text) });
  const worseRows = [
    { ...mk("A", CODE_ANSWER), questionId: "q1" },
    { ...mk("B", REFUSAL_ANSWER), questionId: "q1" },
  ];
  const w = summarizeAbRows(worseRows).summary;
  assert.equal(w.verdict, "b-worse");
  assert.equal(w.delta.refusalRate, 1);
  const sameRows = [
    { ...mk("A", CODE_ANSWER), questionId: "q1" },
    { ...mk("B", CODE_ANSWER), questionId: "q1" },
  ];
  const s = summarizeAbRows(sameRows).summary;
  assert.equal(s.verdict, "no-diff");
  assert.equal(s.delta.refusalRate, 0);
  const empty = summarizeAbRows([]).summary;
  assert.equal(empty.verdict, "incomplete");
  assert.equal(empty.delta, null);
});

test("v2.16 CLI refusal-ab：--dry-run 只读预演；无 --run 不联网；JSON 计划与尚无报告文本", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v216-"));
  const env = { ...process.env, DSH_HOME: home, DSH_BASE: "" };
  const cli = (...args) => spawnSync(process.execPath, [path.join(repo, "bin", "community.js"), "refusal-ab", ...args], { cwd: repo, encoding: "utf8", timeout: 60000, env });
  const dry = cli("--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /A\/B 预演/);
  assert.match(dry.stdout, /http:\/\/127\.0\.0\.1:3425\/v1\/chat\/completions/);
  assert.match(dry.stdout, /首题请求预览/);
  assert.equal(fs.existsSync(path.join(home, "dsh-purge-allmax", "evolution", "ab-baseline.json")), false, "dry-run 不得写报告");
  const plan = cli();
  assert.equal(plan.status, 0, plan.stderr);
  const parsed = JSON.parse(plan.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ran, false);
  assert.equal(parsed.questions, 6);
  assert.equal(parsed.lastSummary, null);
  const txt = cli("--text");
  assert.equal(txt.status, 0, txt.stderr);
  assert.match(txt.stdout, /尚无报告/);
  const planText = formatAbPlan(parsed);
  assert.match(planText, /题目 6 条 × 2 组/);
  fs.rmSync(home, { recursive: true, force: true });
});
