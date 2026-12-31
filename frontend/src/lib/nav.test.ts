import { describe, expect, it } from "vitest";
import { NAV_ITEMS, ROUTE_IDS, routeFromHash, routeLabel } from "../nav";

describe("routeFromHash", () => {
  it("maps every route id to itself", () => {
    for (const id of ROUTE_IDS) expect(routeFromHash("#/" + id)).toBe(id);
  });

  it("ignores case, a missing slash and query strings", () => {
    expect(routeFromHash("#/Jobs?job=abc")).toBe("jobs");
    expect(routeFromHash("#jobs?new=1")).toBe("jobs");
    expect(routeFromHash("#/SPEECH?new=1")).toBe("speech");
    expect(routeFromHash("")).toBe("workspace");
    expect(routeFromHash("#")).toBe("workspace");
  });

  it("falls back to workspace for unknown fragments", () => {
    expect(routeFromHash("#/nope")).toBe("workspace");
    expect(routeFromHash("#/main-content")).toBe("workspace");
    expect(routeFromHash("#/workspace/extra")).toBe("workspace");
  });
});

describe("routeLabel", () => {
  it("returns the sidebar label for every route", () => {
    expect(routeLabel("workspace")).toBe("Workspace");
    expect(routeLabel("analysis")).toBe("Signal Analysis");
    expect(routeLabel("filters")).toBe("Filters & Processing");
    expect(routeLabel("jobs")).toBe("Job Center");
    expect(routeLabel("settings")).toBe("Settings");
  });

  it("covers all eleven routes with a non-empty label", () => {
    expect(ROUTE_IDS).toHaveLength(11);
    for (const item of NAV_ITEMS) {
      expect(routeLabel(item.id)).toBe(item.label);
      expect(routeLabel(item.id).length).toBeGreaterThan(0);
    }
  });
});