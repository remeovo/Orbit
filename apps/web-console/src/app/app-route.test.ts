import { describe, expect, it } from "vitest";
import { appRouteFromPathname, appRoutePath } from "./app-route";

describe("app-route", () => {
  it("opens the workspace at the app root and retains the about page", () => {
    expect(appRouteFromPathname("/")).toBe("workspace");
    expect(appRouteFromPathname("/about")).toBe("landing");
    expect(appRouteFromPathname("/unknown")).toBe("landing");
    expect(appRoutePath("landing")).toBe("/about");
  });

  it("uses a dedicated studio route for the workspace", () => {
    expect(appRouteFromPathname("/studio")).toBe("workspace");
    expect(appRoutePath("workspace")).toBe("/studio");
  });
});
