export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const seg = (p: number, a: number, b: number, ease = easeInOut) => ease(clamp((p - a) / (b - a)));

export type OverlaySpace = { chips: number; stamp: number; bill: number; addendum: number };

export function storyOverlaysAt(p: number) {
  return {
    readChip: seg(p, 0.16, 0.2) * (1 - seg(p, 0.29, 0.32)),
    takeoffChip: seg(p, 0.33, 0.36) * (1 - seg(p, 0.49, 0.51)),
    reviewChip: seg(p, 0.52, 0.55) * (1 - seg(p, 0.6, 0.61)),
    stamp: seg(p, 0.6, 0.625) * (1 - seg(p, 0.66, 0.7)),
    bill: seg(p, 0.71, 0.76) * (1 - seg(p, 0.8, 0.84)),
    addendum: seg(p, 0.9, 0.95),
  };
}
