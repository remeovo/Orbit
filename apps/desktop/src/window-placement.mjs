import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** 读取窗口布局并适配当前的可用屏幕。主屏工作区排在列表首位。 */
export function loadWindowBounds(path, workAreas, minimum) {
  let saved;
  try { saved = JSON.parse(readFileSync(path, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") console.warn("Orbit could not read window bounds", error);
    return undefined;
  }
  if (![saved?.x, saved?.y, saved?.width, saved?.height].every(Number.isSafeInteger) || saved.width < 1 || saved.height < 1) return undefined;

  let area = workAreas[0];
  let overlap = 0;
  for (const display of workAreas) {
    const horizontal = Math.min(display.x + display.width, saved.x + saved.width) - Math.max(display.x, saved.x);
    const vertical = Math.min(display.y + display.height, saved.y + saved.height) - Math.max(display.y, saved.y);
    const intersection = Math.max(0, horizontal) * Math.max(0, vertical);
    if (intersection > overlap) {
      area = display;
      overlap = intersection;
    }
  }
  const width = Math.max(minimum.width, Math.min(saved.width, area.width));
  const height = Math.max(minimum.height, Math.min(saved.height, area.height));
  const availableX = Math.max(0, area.width - width);
  const availableY = Math.max(0, area.height - height);
  return {
    x: overlap ? Math.max(area.x, Math.min(saved.x, area.x + availableX)) : area.x + Math.floor(availableX / 2),
    y: overlap ? Math.max(area.y, Math.min(saved.y, area.y + availableY)) : area.y + Math.floor(availableY / 2),
    width, height,
  };
}

/** 原子保存普通窗口的边界。写入失败时保留已有布局，窗口仍可关闭。 */
export function saveWindowBounds(path, bounds) {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(bounds), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temporaryPath, path);
  } catch (error) {
    console.warn("Orbit could not save window bounds", error);
    try { rmSync(temporaryPath, { force: true }); }
    catch (cleanupError) { console.warn("Orbit could not remove temporary window bounds", cleanupError); }
  }
}
