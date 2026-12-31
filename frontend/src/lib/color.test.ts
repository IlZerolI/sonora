import { describe, expect, it } from "vitest";
import { channelColor, heatColor, magma, rgbCss, seriesColor } from "./color";

describe("colormaps", () => {
  it("clamps the magma ramp at both ends", () => {
    expect(magma(0)).toEqual([4, 4, 16]);
    expect(magma(1)).toEqual([252, 253, 191]);
    expect(magma(-5)).toEqual(magma(0));
    expect(magma(99)).toEqual(magma(1));
    expect(magma(Number.NaN)).toEqual(magma(0));
  });
  it("is monotonically brighter toward the top of the ramp", () => {
    let previous = 0;
    for (let t = 0; t <= 1; t += 0.05) {
      const [r, g, b] = magma(t);
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect(luminance).toBeGreaterThanOrEqual(previous - 1e-6);
      previous = luminance;
    }
  });
  it("formats css colours and heat shading", () => {
    expect(rgbCss([1, 2, 3])).toBe("rgb(1 2 3)");
    expect(rgbCss([1, 2, 3], 0.5)).toBe("rgba(1,2,3,0.5)");
    expect(heatColor(0)).toContain("0.060");
    expect(heatColor(1)).toContain("0.780");
    expect(heatColor(9)).toBe(heatColor(1));
  });
  it("cycles channel and series colours", () => {
    expect(channelColor(0)).toBe("#f5a524");
    expect(channelColor(0)).toBe(channelColor(6));
    expect(seriesColor(1)).toBe(channelColor(1));
  });
});
