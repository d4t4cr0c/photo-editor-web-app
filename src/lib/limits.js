// Browser limits on image size. Safari on iPhone caps a canvas at about 16.7
// million pixels (4096 × 4096) and every GPU caps texture sides at
// MAX_TEXTURE_SIZE, so a 12 MP photo fits but 24 and 48 MP photos must be
// reduced when they're opened. Pure, so it can be unit tested.

// Safari's canvas area limit on iOS (2^24 pixels).
export const IOS_CANVAS_AREA = 16_777_216;

/**
 * The largest size, with the photo's aspect ratio, that fits under both caps.
 * @param {number} w
 * @param {number} h
 * @param {{maxArea?: number, maxSide?: number}} limits
 * @returns {{width: number, height: number, reduced: boolean}}
 */
export function fitWithinLimits(w, h, { maxArea = Infinity, maxSide = Infinity } = {}) {
  let scale = 1;
  if (w * h > maxArea) scale = Math.min(scale, Math.sqrt(maxArea / (w * h)));
  if (Math.max(w, h) > maxSide) scale = Math.min(scale, maxSide / Math.max(w, h));
  if (scale >= 1) return { width: w, height: h, reduced: false };
  // Floor, so rounding can never push the result back over a cap.
  let width = Math.max(1, Math.floor(w * scale));
  let height = Math.max(1, Math.floor(h * scale));
  while (width * height > maxArea) {
    if (width >= height) width--;
    else height--;
  }
  return { width, height, reduced: true };
}
