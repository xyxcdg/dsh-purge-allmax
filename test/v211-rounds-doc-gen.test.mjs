// v2.11.0 — ROUNDS 文档由进化账本 rounds.jsonl 自动生成。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderRoundsMarkdown, extractRoundsPreamble, recordRound } from "../lib/evolution.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("v2.11 renderRoundsMarkdown：字段齐全、保留头部、空账本只有头部", () => {
  const rows = [
    { round: 1, version: "1.2.3", at: "2026-12-31T00:00:00.000Z", title: "地基", items: ["a", "b"], tests: "10/10", commit: "abc1234", sync: { repo: "abc1234", installed: ["desktop", "headless"], usb: "ok" } },
    { round: 2, version: "v1.2.4", at: "2026-12-31T01:00:00.000Z", title: "第二步", items: [], tests: "12/12", note: "仅测试" },
  ];
  const md = renderRoundsMarkdown(rows, { preamble: "# 标题\n\n> 说明" });
  assert.match(md, /^# 标题\n\n> 说明\n\n## Round 1 · v1\.2\.3 · 2026-12-31 · 地基/);
  assert.match(md, /- \*\*结项\*\*：`a`、`b`/);
  assert.match(md, /- \*\*测试\*\*：10\/10/);
  assert.match(md, /- \*\*提交\*\*：`abc1234`/);
  assert.match(md, /- \*\*同步\*\*：仓库 abc1234；本机副本 desktop\/headless；U 盘 ok/);
  assert.match(md, /## Round 2 · v1\.2\.4 · 2026-12-31 · 第二步/);
  assert.match(md, /- \*\*备注\*\*：仅测试/);
  const empty = renderRoundsMarkdown([], { preamble: "" });
  assert.match(empty, /^# 进化轮次记录（ROUNDS）/);
  assert.doesNotMatch(empty, /## Round/);
  assert.match(empty, /由 `purge-community evolve rounds --write` 从 rounds\.jsonl 自动生成/);
});

test("v2.11 extractRoundsPreamble：切在第一段 Round 前，无 Round 时原样返回", () => {
  const doc = "# 我手写的头\n\n> 注\n\n## Round 1 · v1 · 2026-01-01 · x\n\n- old\n";
  assert.equal(extractRoundsPreamble(doc), "# 我手写的头\n\n> 注");
  assert.equal(extractRoundsPreamble("# 只有头\n内容"), "# 只有头\n内容");
  assert.equal(extractRoundsPreamble(""), "");
});

test("v2.11 CLI evolve rounds：--text 渲染账本；--write 落盘并保留头部；默认目标不动真 ROUNDS.md", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v211-"));
  try {
    recordRound(home, { round: 1, version: "2.11.0", title: "自动渲染", items: ["rounds-doc-gen"], tests: "x/y", commit: "deadbee" });
    recordRound(home, { round: 2, version: "2.11.1", title: "第二轮", tests: "4/4" });
    const env = { ...process.env, DSH_HOME: home, DSH_BASE: "" };
    const cli = path.join(repo, "bin", "community.js");
    const t = spawnSync(process.execPath, [cli, "evolve", "rounds", "--text"], { env, encoding: "utf8", timeout: 30000 });
    assert.equal(t.status, 0, t.stderr);
    assert.match(t.stdout, /## Round 1 · v2\.11\.0 · \d{4}-\d{2}-\d{2} · 自动渲染/);
    assert.match(t.stdout, /`rounds-doc-gen`/);
    assert.match(t.stdout, /## Round 2 · v2\.11\.1/);
    assert.match(t.stdout, /- \*\*测试\*\*：4\/4/);
    // --write --out：写临时目标，保留已有头部
    const out = path.join(home, "ROUNDS.gen.md");
    fs.writeFileSync(out, "# 自定义头\n\n> 保留我\n\n## Round 99 · 旧内容\n", "utf8");
    const w = spawnSync(process.execPath, [cli, "evolve", "rounds", "--write", "--out", out], { env, encoding: "utf8", timeout: 30000 });
    assert.equal(w.status, 0, w.stderr);
    const j = JSON.parse(w.stdout.slice(w.stdout.indexOf("{")));
    assert.equal(j.ok, true); assert.equal(j.rounds, 2);
    const written = fs.readFileSync(out, "utf8");
    assert.match(written, /^# 自定义头\n\n> 保留我\n\n## Round 1 · v2\.11\.0/);
    assert.doesNotMatch(written, /Round 99/);
    // 真仓库 ROUNDS.md 未被本测试改动
    const real = fs.readFileSync(path.join(repo, "docs", "evolution", "ROUNDS.md"), "utf8");
    assert.match(real, /## Round 1 · v2\.7\.0/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
