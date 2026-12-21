/**
 * Pinned transcendentals — `sin`, `cos`, `atan2`, `log`, `hypot` built only from
 * `+ − × ÷`, `Math.sqrt`, `Math.floor` and `Math.round`.
 *
 * IEEE-754 fixes those primitives bit-for-bit on every engine, but it does not fix
 * `Math.sin`/`cos`/`log`/`atan2`/`hypot`: their last bits differ between V8
 * releases and between operating systems. Anything that feeds world state through
 * them makes the same seed grow a different world on a different machine — a
 * shared link would open someone else's world. These ports of the fdlibm kernels
 * (the same polynomials, without the large-argument reduction paths, which the
 * sim never reaches) are accurate to about an ulp and identical everywhere.
 *
 * JavaScript forbids fused multiply-add contraction, so each expression below
 * rounds exactly as written.
 */

const TWO_OVER_PI = 0.6366197723675814;
const PIO2_HI = 1.5707963267341256;
const PIO2_LO = 6.077100506506192e-11;
const PI = Math.PI;
const PI_LO = 1.2246467991473532e-16;
const HALF_PI = 1.5707963267948966;

const S1 = -0.16666666666666632;
const S2 = 0.00833333333332249;
const S3 = -0.0001984126982985795;
const S4 = 0.0000027557313707070068;
const S5 = -2.5050760253406863e-8;
const S6 = 1.58969099521155e-10;

const C1 = 0.0416666666666666;
const C2 = -0.001388888888887411;
const C3 = 0.00002480158728947673;
const C4 = -2.7557314351390663e-7;
const C5 = 2.087572321298175e-9;
const C6 = -1.1359647557788195e-11;

/** sin on the reduced range `[−π/4, π/4]`. */
function kernelSin(x: number): number {
  const z = x * x;
  const v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x + v * (S1 + z * r);
}

/** cos on the reduced range `[−π/4, π/4]`. */
function kernelCos(x: number): number {
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  const hz = 0.5 * z;
  const w = 1 - hz;
  return w + (1 - w - hz + z * r);
}

/**
 * Reduce `x` by the nearest multiple of π/2: returns the quadrant (0–3) and writes
 * the remainder into `reduced[0]`. Cody–Waite with a two-part π/2, exact enough for
 * the sim's arguments (headings and `2π·u`, all within a few turns of zero).
 */
const reduced = [0];
function quadrant(x: number): number {
  const n = Math.round(x * TWO_OVER_PI);
  reduced[0] = x - n * PIO2_HI - n * PIO2_LO;
  return ((n % 4) + 4) % 4;
}

/** Engine-independent `Math.sin`. */
export function sin(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  const q = quadrant(x);
  const r = reduced[0] as number;
  if (q === 0) return kernelSin(r);
  if (q === 1) return kernelCos(r);
  if (q === 2) return -kernelSin(r);
  return -kernelCos(r);
}

/** Engine-independent `Math.cos`. */
export function cos(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  const q = quadrant(x);
  const r = reduced[0] as number;
  if (q === 0) return kernelCos(r);
  if (q === 1) return -kernelSin(r);
  if (q === 2) return -kernelCos(r);
  return kernelSin(r);
}

const ATAN_HI = [0.4636476090008061, 0.7853981633974483, 0.982793723247329, 1.5707963267948966];
const ATAN_LO = [
  2.2698777452961687e-17, 3.061616997868383e-17, 1.3903311031230998e-17, 6.123233995736766e-17,
];
const AT0 = 0.3333333333333293;
const AT1 = -0.19999999999876483;
const AT2 = 0.14285714272503466;
const AT3 = -0.11111110405462356;
const AT4 = 0.09090887133436507;
const AT5 = -0.0769187620504483;
const AT6 = 0.06661073137387531;
const AT7 = -0.058335701337905735;
const AT8 = 0.049768779946159324;
const AT9 = -0.036531572744216916;
const AT10 = 0.016285820115365782;

/** atan of a non-negative finite-or-infinite argument. */
function atanPositive(a: number): number {
  if (a === Number.POSITIVE_INFINITY) return HALF_PI;
  let id: number;
  let x: number;
  if (a < 0.4375) {
    id = -1;
    x = a;
  } else if (a < 0.6875) {
    id = 0;
    x = (2 * a - 1) / (2 + a);
  } else if (a < 1.1875) {
    id = 1;
    x = (a - 1) / (a + 1);
  } else if (a < 2.4375) {
    id = 2;
    x = (a - 1.5) / (1 + 1.5 * a);
  } else {
    id = 3;
    x = -1 / a;
  }
  const z = x * x;
  const w = z * z;
  const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
  const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
  if (id < 0) return x - x * (s1 + s2);
  return (ATAN_HI[id] as number) - (x * (s1 + s2) - (ATAN_LO[id] as number) - x);
}

/** Engine-independent `Math.atan2` (same quadrant and signed-zero conventions). */
export function atan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
  if (y === 0) {
    if (x > 0 || Object.is(x, 0)) return y;
    return Object.is(y, -0) ? -PI : PI;
  }
  if (x === 0) return y > 0 ? HALF_PI : -HALF_PI;
  const ay = Math.abs(y);
  const ax = Math.abs(x);
  let a: number;
  if (ax === Number.POSITIVE_INFINITY) {
    a = ay === Number.POSITIVE_INFINITY ? (ATAN_HI[1] as number) : 0;
  } else {
    a = atanPositive(ay / ax);
  }
  if (x < 0) a = PI - (a - PI_LO);
  return y < 0 ? -a : a;
}

const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;
const LG1 = 0.6666666666666735;
const LG2 = 0.3999999999940942;
const LG3 = 0.2857142874366239;
const LG4 = 0.22222198432149784;
const LG5 = 0.1818357216161805;
const LG6 = 0.15313837699209373;
const LG7 = 0.14798198605116586;
const SQRT2 = Math.SQRT2;
const TWO_64 = 18446744073709552000;

/** Engine-independent `Math.log`. */
export function log(v: number): number {
  if (Number.isNaN(v) || v < 0) return Number.NaN;
  if (v === 0) return Number.NEGATIVE_INFINITY;
  if (v === Number.POSITIVE_INFINITY) return v;
  // Split v = m · 2^k with m in [√2/2, √2). Scaling by a power of two is exact.
  let m = v;
  let k = 0;
  while (m >= TWO_64) {
    m /= TWO_64;
    k += 64;
  }
  while (m < 1 / TWO_64) {
    m *= TWO_64;
    k -= 64;
  }
  while (m >= 2) {
    m *= 0.5;
    k += 1;
  }
  while (m < 1) {
    m *= 2;
    k -= 1;
  }
  if (m >= SQRT2) {
    m *= 0.5;
    k += 1;
  }
  const f = m - 1;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const r = t2 + t1;
  const hfsq = 0.5 * f * f;
  return k * LN2_HI - (hfsq - (s * (hfsq + r) + k * LN2_LO) - f);
}

/** Engine-independent `Math.hypot` for two finite arguments. */
export function hypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}
