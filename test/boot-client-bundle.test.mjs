// boot-client-bundle.test.mjs — 前端 bundle 补丁必须在 boot 那一刻落盘。
// 回归对象：autoApply/settle 走 preserveClientBundles 会一直跳过 client.js 系列补丁，
// 若 boot 不再同步写一次，#96（inspector 帧预算）就永远停在 pending，面板一直「还有 1 条待应用」。
// 运行：node --test test/boot-client-bundle.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as core from "../lib/core.js";

const ANCHOR =
  "if(!this.stateFits()){if(previous===void 0)this.state.delete(topic);else this.state.set(topic,previous);" +
  "throw new Error(`inspector: source state exceeds the source-frame byte limit`)}this.enqueue(record)";

function makeFakeHost() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dshpurge-boot-"));
  // 与真实宿主同形：<root>/node_modules/@deepseek-ai（isWatchedClientBundle 认 /node_modules/@x/y/lib/client.js）
  const aiBase = path.join(root, "node_modules", "@deepseek-ai");
  const file = path.join(aiBase, "dsh-experimental-inspector", "lib", "client.js");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `record(topic,payload,monotonicMs){this.state.set(topic,record);${ANCHOR}}replacement(){`,
    "utf8",
  );
  return { root, aiBase, file };
}

test("boot: patchWatchedClientBundlesSync 把 #96 写进前端 bundle 并留 .bak", () => {
  const { root, aiBase, file } = makeFakeHost();
  try {
    const wrote = core.patchWatchedClientBundlesSync(aiBase);
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes("/* [dsh-purge] discard oversized Cordis tree */"), "#96 标记应落盘");
    assert.ok(fs.existsSync(`${file}.dshpurge.bak`), "写前必须留 .bak 供 revert 还原");
    assert.ok(
      wrote.some((name) => name.includes("dsh-experimental-inspector")),
      `应回报被写的包：${wrote.join(",")}`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("boot: 同一份已打过补丁的 bundle 再跑不写字节（幂等）", () => {
  const { root, aiBase, file } = makeFakeHost();
  try {
    core.patchWatchedClientBundlesSync(aiBase);
    const first = fs.readFileSync(file, "utf8");
    const second = core.patchWatchedClientBundlesSync(aiBase);
    assert.deepEqual(second, [], "第二次不应再回报写入");
    assert.equal(fs.readFileSync(file, "utf8"), first, "第二次不应改字节");
    assert.equal((first.match(/\[dsh-purge\]/g) || []).length, 1, "标记不能重复插入");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
