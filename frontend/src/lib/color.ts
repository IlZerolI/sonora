// Colour utilities: magma-like colormap for spectrograms, channel colours and heat shading.
export type RGB = [number, number, number];

// Anchor colours approximating the perceptually-uniform magma/inferno ramp (dark purple -> orange -> pale yellow).
const MAGMA: [number, RGB][] = [
  [0.0, [4, 4, 16]],
  [0.13, [20, 14, 54]],
  [0.27, [58, 16, 108]],
  [0.4, [100, 26, 128]],
  [0.53, [145, 38, 127]],
  [0.66, [191, 58, 108]],
  [0.78, [232, 88, 76]],
  [0.88, [252, 136, 62]],
  [0.95, [252, 190, 96]],
  [1.0, [252, 253, 191]],
];

export function magma(t: number): RGB {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  for (let i = 1; i < MAGMA.length; i++) {
    const [x1, c1] = MAGMA[i];
    if (x <= x1) {
      const [x0, c0] = MAGMA[i - 1];
      const f = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
      return [Math.round(c0[0] + (c1[0] - c0[0]) * f), Math.round(c0[1] + (c1[1] - c0[1]) * f), Math.round(c0[2] + (c1[2] - c0[2]) * f)];
    }
  }
  return MAGMA[MAGMA.length - 1][1];
}

export function rgbCss([r, g, b]: RGB, alpha = 1): string {
  return alpha >= 1 ? "rgb(" + r + " " + g + " " + b + ")" : "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
}

export const CHANNEL_COLORS = ["#f5a524", "#4cc9f0", "#7ee081", "#f472b6", "#c084fc", "#f87171"];

export function channelColor(index: number): string {
  return CHANNEL_COLORS[((index % CHANNEL_COLORS.length) + CHANNEL_COLORS.length) % CHANNEL_COLORS.length];
}

// Distinct hues for categorical series (classes, conditions, ROC curves).
export const SERIES_COLORS = ["#f5a524", "#4cc9f0", "#7ee081", "#f472b6", "#c084fc", "#f87171", "#facc15", "#2dd4bf", "#93c5fd", "#fb923c"];

export function seriesColor(index: number): string {
  return SERIES_COLORS[((index % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length];
}

/** Colour for a heat value 0..1 (used for the confusion matrix): transparent -> amber. */
export function heatColor(t: number): string {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  return "rgba(245, 165, 36, " + (0.06 + 0.72 * x).toFixed(3) + ")";
}
