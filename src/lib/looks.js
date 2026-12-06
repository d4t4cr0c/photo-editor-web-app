// Film looks. Each one models the character of a family of 35mm stocks, kept
// deliberately restrained: the goal is "shot on film", not "filter applied".
//
// Parameters (see film.js for how each is applied):
//   wb        Small white-balance bias of the stock, as linear-light gains.
//             temp > 0 warms (more red, less blue); tint > 0 adds magenta.
//   sat       Global chroma multiplier (in OKLCh).
//   hue       Per-hue adjustments at 8 anchor hues: shift (degrees of OKLCh hue),
//             sat (chroma multiplier) and light (OKLab L offset). Interpolated
//             smoothly around the hue circle and faded out on near-neutrals.
//   density   Subtractive dye density: saturated colours get darker rather than
//             brighter, the main thing that separates film colour from digital.
//   hlDesat / shDesat
//             How much chroma rolls off in the highlights / deep shadows.
//   split     OKLab a/b tint added to shadows and highlights (colour crossover).
//   curve     Display-space tone curve control points [in, out], monotone cubic.
//             Lifted 0 = faded blacks, out(1) < 1 = soft highlight shoulder.
//   mono      Spectral weights for black-and-white stocks (linear RGB).
//   grain     Default grain amount (0–100).
//   halation  Red glow around bright highlights (0–1), scaled by look strength.

export const LOOKS = [
  {
    id: 'portrait',
    name: 'Portrait Neg',
    description: 'Soft contrast, warm natural skin, pastel greens. Modeled on professional portrait colour negative (ISO 160–400).',
    wb: { temp: 0.02, tint: 0.004 },
    sat: 0.93,
    hue: {
      red: { shift: 2, sat: 0.95 },
      orange: { shift: -1, sat: 0.94, light: 0.01 },
      yellow: { shift: -4, sat: 0.9 },
      green: { shift: -8, sat: 0.8 },
      cyan: { shift: 4, sat: 0.86 },
      blue: { shift: -6, sat: 0.9 },
      purple: { sat: 0.9 },
      magenta: { sat: 0.92 },
    },
    density: 0.1,
    hlDesat: 0.35,
    shDesat: 0.2,
    split: { shadows: { a: -0.002, b: -0.003 }, highlights: { a: 0.002, b: 0.006 } },
    curve: [[0, 0.035], [0.1, 0.12], [0.25, 0.26], [0.5, 0.51], [0.75, 0.76], [0.9, 0.885], [1, 0.965]],
    grain: 22,
    halation: 0.06,
  },
  {
    id: 'classic-neg',
    name: 'Classic Neg',
    description: 'Crisp midtones, teal-leaning greens, cool shadows and warm highlights. Modeled on consumer colour negative printed on paper.',
    wb: { temp: 0.005, tint: -0.008 },
    sat: 0.9,
    hue: {
      red: { shift: -3, sat: 1.0 },
      orange: { shift: -2, sat: 0.95 },
      yellow: { shift: 6, sat: 0.85 },
      green: { shift: 12, sat: 0.85 },
      cyan: { shift: -4, sat: 0.95 },
      blue: { shift: -8, sat: 0.9 },
      purple: { sat: 0.9 },
      magenta: { sat: 0.95 },
    },
    density: 0.15,
    hlDesat: 0.3,
    shDesat: 0.2,
    split: { shadows: { a: -0.006, b: -0.002 }, highlights: { a: 0.004, b: 0.004 } },
    curve: [[0, 0.025], [0.1, 0.09], [0.25, 0.23], [0.5, 0.505], [0.75, 0.785], [0.9, 0.91], [1, 0.97]],
    grain: 28,
    halation: 0.05,
  },
  {
    id: 'muted-chrome',
    name: 'Muted Chrome',
    description: 'Restrained colour, deep shadows, dense reds and teal-ish blues. Modeled on documentary slide film.',
    wb: { temp: 0, tint: 0 },
    sat: 0.82,
    hue: {
      red: { shift: 3, sat: 0.95, light: -0.02 },
      orange: { sat: 0.9 },
      yellow: { shift: -6, sat: 0.75 },
      green: { shift: -10, sat: 0.7, light: -0.01 },
      cyan: { shift: 6, sat: 0.85 },
      blue: { shift: -10, sat: 0.85, light: -0.02 },
      purple: { sat: 0.8 },
      magenta: { sat: 0.85 },
    },
    density: 0.22,
    hlDesat: 0.3,
    shDesat: 0.25,
    split: { shadows: { a: -0.003, b: -0.003 }, highlights: { a: 0, b: 0.003 } },
    curve: [[0, 0.01], [0.1, 0.085], [0.25, 0.225], [0.5, 0.495], [0.75, 0.765], [0.9, 0.895], [1, 0.975]],
    grain: 20,
    halation: 0,
  },
  {
    id: 'vivid-slide',
    name: 'Vivid Slide',
    description: 'Rich but controlled saturation, deep blues and greens, clean blacks. Modeled on fine-grain colour reversal (slide) film.',
    wb: { temp: -0.005, tint: 0 },
    sat: 1.1,
    hue: {
      red: { sat: 1.04 },
      orange: { sat: 1.0 },
      yellow: { sat: 1.06 },
      green: { shift: 4, sat: 1.1, light: -0.02 },
      cyan: { sat: 1.08 },
      blue: { shift: 3, sat: 1.1, light: -0.03 },
      purple: { sat: 1.04 },
      magenta: { sat: 1.06 },
    },
    density: 0.18,
    hlDesat: 0.2,
    shDesat: 0.1,
    split: { shadows: { a: 0, b: -0.003 }, highlights: { a: 0, b: 0 } },
    curve: [[0, 0], [0.1, 0.075], [0.25, 0.215], [0.5, 0.5], [0.75, 0.79], [0.9, 0.925], [1, 0.99]],
    grain: 10,
    halation: 0.03,
  },
  {
    id: 'golden',
    name: 'Golden',
    description: 'Warm, sunny colour with golden yellows and softly lifted shadows. Modeled on ISO 200 consumer colour negative.',
    wb: { temp: 0.04, tint: 0.003 },
    sat: 1.04,
    hue: {
      red: { shift: 2, sat: 1.05 },
      orange: { sat: 1.06, light: 0.005 },
      yellow: { shift: -6, sat: 1.1 },
      green: { shift: -10, sat: 0.9 },
      cyan: { sat: 0.9 },
      blue: { shift: -4, sat: 0.95 },
      purple: { sat: 0.9 },
      magenta: { sat: 0.95 },
    },
    density: 0.12,
    hlDesat: 0.3,
    shDesat: 0.15,
    split: { shadows: { a: 0, b: -0.002 }, highlights: { a: 0.002, b: 0.008 } },
    curve: [[0, 0.02], [0.1, 0.1], [0.25, 0.245], [0.5, 0.515], [0.75, 0.775], [0.9, 0.9], [1, 0.97]],
    grain: 26,
    halation: 0.07,
  },
  {
    id: 'soft-cinema',
    name: 'Soft Cinema',
    description: 'Low contrast and low saturation with teal shadows, made for grading latitude. Modeled on motion-picture negative.',
    wb: { temp: -0.005, tint: 0 },
    sat: 0.78,
    hue: {
      red: { sat: 0.9 },
      orange: { sat: 0.92 },
      yellow: { shift: -4, sat: 0.8 },
      green: { shift: 6, sat: 0.75 },
      cyan: { sat: 0.85 },
      blue: { shift: -6, sat: 0.85 },
      purple: { sat: 0.85 },
      magenta: { sat: 0.85 },
    },
    density: 0.08,
    hlDesat: 0.35,
    shDesat: 0.3,
    split: { shadows: { a: -0.006, b: -0.006 }, highlights: { a: 0.002, b: 0.006 } },
    curve: [[0, 0.04], [0.1, 0.125], [0.25, 0.265], [0.5, 0.505], [0.75, 0.745], [0.9, 0.87], [1, 0.95]],
    grain: 15,
    halation: 0.04,
  },
  {
    id: 'mono',
    name: 'Mono 400',
    description: 'Classic black and white with deep blacks and visible grain. Modeled on ISO 400 panchromatic black-and-white film.',
    // Panchromatic film is a little more blue-sensitive than the eye, so skies render lighter.
    mono: { r: 0.24, g: 0.6, b: 0.16 },
    curve: [[0, 0.015], [0.1, 0.08], [0.25, 0.22], [0.5, 0.505], [0.75, 0.79], [0.9, 0.915], [1, 0.975]],
    grain: 40,
    halation: 0,
  },
];

export function findLook(id) {
  return LOOKS.find((l) => l.id === id) ?? null;
}
