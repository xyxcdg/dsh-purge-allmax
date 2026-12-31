// v2.8.0 — selfcheck 附一页能力晶格摘要（只读，不改 state/exit code）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { selfCheck, formatSelfcheckCapabilityLine } from "../lib/selfcheck.js";

test("v2.8 自检附能力晶格摘要：17 项、计数自洽、不参与 state 判定", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v28-"));
  try {
    const missingHost = path.join(home, "no-such-host");
    const report = await selfCheck(missingHost, home, { profile: home });
    const cap = report.capability;
    assert.ok(cap && !cap.error, "capability 摘要存在且未报错");
    assert.equal(cap.total, 17);
    assert.equal(cap.items.length, 17);
    assert.equal(cap.on + cap.off + cap.degraded + cap.unknown, cap.total);
    assert.equal(cap.attention.length, cap.off + cap.degraded + cap.unknown);
    // 能力摘要只做参考：不产生额外的 ok/state 判定字段
    assert.ok(["ok", "unknown", "pending", "broken", "inferred"].includes(report.state));
    assert.equal(typeof report.ok, "boolean");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("v2.8 能力摘要行：计数 + 需关注/未知项；缺数据或异常返回空串", () => {
  const line = formatSelfcheckCapabilityLine({ total: 17, on: 15, off: 1, degraded: 1, unknown: 0, attention: [{ id: "a", status: "off" }, { id: "b", status: "degraded" }] });
  assert.match(line, /^能力晶格：15\/17 on/);
  assert.match(line, /off 1 \/ degraded 1 \/ unknown 0/);
  assert.match(line, /需关注 a\(off\)、b\(degraded\)/);
  const u = formatSelfcheckCapabilityLine({ total: 17, on: 16, off: 0, degraded: 0, unknown: 1, attention: [{ id: "x", status: "unknown" }] });
  assert.match(u, /未知 x/);
  assert.equal(formatSelfcheckCapabilityLine(null), "");
  assert.equal(formatSelfcheckCapabilityLine({ error: "boom" }), "");
});
