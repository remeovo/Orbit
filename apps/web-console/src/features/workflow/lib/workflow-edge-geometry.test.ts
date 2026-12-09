import { describe, expect, it } from "vitest";
import { Position } from "@xyflow/react";
import { getWorkflowArrowAngle } from "./workflow-edge-geometry";

describe("getWorkflowArrowAngle", () => {
  it.each([
    [Position.Top, 90],
    [Position.Bottom, -90],
    [Position.Left, 0],
    [Position.Right, 180],
  ])("让 %s 方向的箭头朝向目标节点", (position, angle) => {
    expect(getWorkflowArrowAngle(position)).toBe(angle);
  });
});
