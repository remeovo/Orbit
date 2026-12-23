import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadWindowBounds, saveWindowBounds } from "../src/window-placement.mjs";

const primary = { x: 0, y: 30, width: 1280, height: 760 };
const external = { x: -1600, y: -40, width: 1600, height: 900 };
const minimum = { width: 820, height: 580 };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "orbit-window-placement-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, "window-bounds.json") };
}

test("保留外接屏上的窗口布局，断开后在主屏居中恢复", async t => {
  const { path } = await fixture(t);
  const bounds = { x: -1450, y: 55, width: 990, height: 660 };
  saveWindowBounds(path, bounds);
  assert.deepEqual(loadWindowBounds(path, [primary, external], minimum), bounds);
  assert.deepEqual(loadWindowBounds(path, [primary], minimum), { x: 145, y: 80, width: 990, height: 660 });
});

test("窗口适配重叠最多的屏幕和缩小后的工作区", async t => {
  const { path } = await fixture(t);
  saveWindowBounds(path, { x: -1000, y: -100, width: 1400, height: 1100 });
  assert.deepEqual(loadWindowBounds(path, [primary, external], minimum), { x: -1400, y: -40, width: 1400, height: 900 });
  const small = { x: 0, y: 24, width: 800, height: 540 };
  assert.deepEqual(loadWindowBounds(path, [small], minimum), { x: 0, y: 24, width: 820, height: 580 });
});

test("忽略缺失或损坏的布局，保存新布局后可以正常读取", async t => {
  const { dir, path } = await fixture(t);
  assert.equal(loadWindowBounds(path, [primary], minimum), undefined);
  for (const invalid of ["{", "null", '{"x":0,"y":24,"width":-1,"height":640}', '{"x":0.5,"y":24,"width":900,"height":640}']) {
    await writeFile(path, invalid);
    assert.equal(loadWindowBounds(path, [primary], minimum), undefined);
  }
  const bounds = { x: 55, y: 55, width: 900, height: 640 };
  saveWindowBounds(path, bounds);
  assert.deepEqual(loadWindowBounds(path, [primary], minimum), bounds);
  assert.deepEqual(await readdir(dir), ["window-bounds.json"]);
});
