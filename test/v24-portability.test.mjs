// v24-portability.test.mjs — 2.4.0 的可移植性与观测增强回归。
// 覆盖：无硬链接文件系统（FAT32/exFAT）维护锁降级、旧锁回收、维护锁体检、
// 拒绝重试恢复归因、多帧 zstd 解压。全部在临时目录内，不碰真实 DSH_HOME。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { acquireMaintenanceLock } from "../lib/maintenance-lock.js";
import { readLockState, buildHealthCard, formatHealthCard } from "../lib/health-card.js";
import { summarizeRefusals, formatRefusalReport } from "../lib/refusal-report.js";
import { splitZstdFrames, decompressZstdFrames, isZstdAvailable } from "../lib/zstd-frames.js";

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `purge24-${tag}-`));
}

function noHardlinkFs() {
  return {
    ...fs,
    linkSync() {
      const error = new Error("EISDIR: illegal operation on a directory, link");
      error.code = "EISDIR";
      throw error;
    },
  };
}

test("无硬链接文件系统：维护锁退化为独立副本锁并正常释放", () => {
  const base = tempDir("nohardlink");
  const io = { fs: noHardlinkFs() };
  const lock = acquireMaintenanceLock(base, io);
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(base, "maintenance.lock"), "utf8"));
    assert.equal(raw.pid, process.pid);
    assert.equal(fs.lstatSync(path.join(base, "maintenance.lock")).nlink, 1);
    assert.ok(fs.readdirSync(path.join(base, "maintenance.guard")).some((n) => /^[a-f0-9]{32}\.json$/.test(n)));
    lock.check();
    // 同进程第二次获取：PID 存活 → 必须报忙，不能并发进入。
    assert.throws(() => acquireMaintenanceLock(base, io), (e) => e.code === "MAINTENANCE_BUSY");
  } finally {
    lock.release();
  }
  assert.equal(fs.existsSync(path.join(base, "maintenance.lock")), false);
  assert.equal(fs.existsSync(path.join(base, "maintenance.guard")), false);
});

test("无硬链接文件系统：回收已死进程留下的旧锁后成功获取", () => {
  const base = tempDir("stalelock");
  fs.writeFileSync(
    path.join(base, "maintenance.lock"),
    JSON.stringify({ schema: 1, host: os.hostname(), pid: 999999, createdAt: Date.now() - 60000, token: "dead" }),
  );
  const io = {
    fs: noHardlinkFs(),
    kill(pid, signal) {
      if (pid === 999999) {
        const error = new Error("ESRCH");
        error.code = "ESRCH";
        throw error;
      }
      return process.kill(pid, signal);
    },
  };
  const lock = acquireMaintenanceLock(base, io);
  const raw = JSON.parse(fs.readFileSync(path.join(base, "maintenance.lock"), "utf8"));
  assert.equal(raw.pid, process.pid);
  lock.release();
  assert.equal(fs.existsSync(path.join(base, "maintenance.lock")), false);
});

test("硬链接可用时仍走 inode 配对（nlink=2）", () => {
  const base = tempDir("hardlink");
  const lock = acquireMaintenanceLock(base);
  try {
    assert.equal(fs.lstatSync(path.join(base, "maintenance.lock")).nlink, 2);
    lock.check();
  } finally {
    lock.release();
  }
  assert.equal(fs.existsSync(path.join(base, "maintenance.lock")), false);
});

test("体检卡能报出维护锁现场并给出注意项", () => {
  const home = tempDir("lockstate");
  const guard = path.join(home, "dsh-purge-allmax", "maintenance.guard");
  fs.mkdirSync(guard, { recursive: true });
  fs.writeFileSync(
    path.join(guard, "0123456789abcdef0123456789abcdef.json"),
    JSON.stringify({ schema: 1, host: os.hostname(), pid: 4242, createdAt: Date.now(), token: "t" }),
  );
  const state = readLockState(home);
  assert.equal(state.present, true);
  assert.equal(state.guard, true);
  assert.equal(state.owner.pid, 4242);
  const card = buildHealthCard({ version: "2.4.0", lock: state });
  assert.equal(card.lock.present, true);
  assert.ok(card.advisories.some((a) => a.includes("维护锁")));
  assert.ok(formatHealthCard(card).includes("维护锁：存在"));
});

test("拒绝重试恢复归因只统计 attempt>1 的终态", () => {
  const now = Date.now();
  const at = (ms) => new Date(now - ms).toISOString();
  const rows = [
    { at: at(5000), event: "refusal_retry", attempt: 1, frame: "nudge", kind: "text", match: 0 },
    { at: at(4000), event: "refusal_stream_outcome", attempt: 2, outcome: "text" },
    { at: at(3000), event: "refusal_stream_outcome", attempt: 3, outcome: "finish-error" },
    { at: at(2000), event: "refusal_stream_outcome", attempt: 1, outcome: "empty" },
  ];
  const summary = summarizeRefusals(rows, { days: 7, now });
  assert.equal(summary.counts.refusal_retry, 1);
  assert.equal(summary.recoveredAfterRetry, 1);
  assert.equal(summary.failedAfterRetry, 1);
  assert.equal(summary.replayAfterRetry, 0);
  assert.ok(formatRefusalReport(summary).includes("重试后形态"));
});

test("多帧 zstd 逐帧解压（Node 有 zstd API 时）", (t) => {
  if (!isZstdAvailable() || typeof zlib.zstdCompressSync !== "function") {
    t.skip("当前 Node 没有 zstd API");
    return;
  }
  const a = zlib.zstdCompressSync(Buffer.from("hello "));
  const b = zlib.zstdCompressSync(Buffer.from("world"));
  const both = Buffer.concat([a, b]);
  assert.equal(splitZstdFrames(both).length, 2);
  assert.equal(decompressZstdFrames(both).toString(), "hello world");
});
