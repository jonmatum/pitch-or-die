/** Pixel-art investor drawn on a 32x32 canvas. Scale with CSS (image-rendering: pixelated). */

const MOUTHS = {
  closed: (r) => r("#5a2a1a", 13, 18, 6, 1),
  open: (r) => { r("#5a2a1a", 13, 17, 6, 3); r("#ff6b7a", 14, 19, 4, 1); },
  smile: (r) => { r("#5a2a1a", 12, 18, 1, 1); r("#5a2a1a", 19, 18, 1, 1); r("#5a2a1a", 13, 19, 6, 1); },
  frown: (r) => { r("#5a2a1a", 13, 18, 6, 1); r("#5a2a1a", 12, 19, 1, 1); r("#5a2a1a", 19, 19, 1, 1); },
};

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{mouth?: keyof typeof MOUTHS, mood?: 'idle'|'happy'|'angry'}} opts
 */
export function drawInvestor(ctx, { mouth = "closed", mood = "idle" } = {}) {
  ctx.clearRect(0, 0, 32, 32);
  const r = (color, x, y, w, h) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };

  // suit, shirt, tie
  r("#1b2740", 4, 25, 24, 7);
  r("#2b3a55", 5, 25, 22, 7);
  r("#14203a", 11, 25, 2, 7);
  r("#14203a", 19, 25, 2, 7);
  r("#f5f1e6", 14, 25, 4, 4);
  r("#ff3b4e", 15, 25, 2, 7);
  r("#ffd400", 22, 27, 2, 1); // pocket square

  // neck, head, ears
  r("#d9955e", 14, 22, 4, 3);
  r("#f2b880", 9, 6, 14, 16);
  r("#d9955e", 9, 20, 14, 2);
  r("#f2b880", 8, 12, 1, 4);
  r("#f2b880", 23, 12, 1, 4);

  // hair
  r("#c9ced6", 9, 4, 14, 3);
  r("#c9ced6", 9, 7, 2, 4);
  r("#c9ced6", 21, 7, 2, 4);

  // brows
  if (mood === "angry") {
    r("#8a8f99", 10, 9, 3, 1); r("#8a8f99", 13, 10, 2, 1);
    r("#8a8f99", 19, 9, 3, 1); r("#8a8f99", 17, 10, 2, 1);
  } else {
    r("#8a8f99", 10, 9, 5, 1);
    r("#8a8f99", 17, 9, 5, 1);
  }

  // sunglasses (lenses turn green on a happy investor)
  const lens = mood === "happy" ? "#39ff88" : "#05070f";
  r("#05070f", 9, 11, 14, 1);
  r(lens, 10, 11, 5, 3);
  r(lens, 17, 11, 5, 3);
  r("#05070f", 15, 11, 2, 1);
  r("#ffffff", 11, 12, 1, 1);
  r("#ffffff", 18, 12, 1, 1);

  // nose and mouth
  r("#d9955e", 15, 14, 2, 3);
  (MOUTHS[mouth] || MOUTHS.closed)(r);

  // cigar
  r("#8b5a2b", 20, 19, 6, 1);
  r("#ff9900", 26, 19, 1, 1);
}
