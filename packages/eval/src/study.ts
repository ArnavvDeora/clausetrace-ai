export interface GroupSummary {
  n: number;
  mean: number;
  /** Sample standard deviation: these are samples from a population we cannot
   *  observe, and dividing by n would understate the spread of a small group. */
  sd: number;
  median: number;
}

export function describeGroup(values: number[]): GroupSummary {
  const n = values.length;
  if (n === 0) return { n: 0, mean: 0, sd: 0, median: 0 };

  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance =
    n < 2 ? 0 : values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1);

  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;

  return { n, mean, sd: Math.sqrt(variance), median };
}

export interface EffectSize {
  d: number;
  /** 95% interval. Straddling zero is the falsification condition (§7.6). */
  ci: [number, number];
}

export function cohensD(a: number[], b: number[]): EffectSize {
  if (a.length === 0 || b.length === 0) return { d: 0, ci: [0, 0] };

  const left = describeGroup(a);
  const right = describeGroup(b);

  const pooledVariance =
    ((left.n - 1) * left.sd ** 2 + (right.n - 1) * right.sd ** 2) / (left.n + right.n - 2);
  const pooled = Math.sqrt(pooledVariance);

  // Two groups with no variance at all differ by an infinite number of standard
  // deviations, which is not a finding — it is a sample too small to have spread.
  if (!Number.isFinite(pooled) || pooled === 0) return { d: 0, ci: [0, 0] };

  const d = (left.mean - right.mean) / pooled;

  // Hedges' standard error for d, then the normal approximation. With n around ten
  // this interval is wide, which is the honest picture rather than a defect.
  const se = Math.sqrt((left.n + right.n) / (left.n * right.n) + d ** 2 / (2 * (left.n + right.n)));
  return { d, ci: [d - 1.96 * se, d + 1.96 * se] };
}

export interface TTest {
  t: number;
  df: number;
  p: number;
}

/** Regularised incomplete beta, by continued fraction — enough for a two-tailed p. */
function betacf(a: number, b: number, x: number): number {
  const MAX_ITERATIONS = 200;
  const EPSILON = 3e-12;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < 1e-30) d = 1e-30;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITERATIONS; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const delta = d * c;
    h *= delta;

    if (Math.abs(delta - 1) < EPSILON) break;
  }

  return h;
}

function logGamma(x: number): number {
  const coefficients = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let series = 1.000000000190015;
  for (const c of coefficients) series += c / ++y;
  return -tmp + Math.log((2.5066282746310005 * series) / x);
}

function incompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const front = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betacf(a, b, x)) / a
    : 1 - (front * betacf(b, a, 1 - x)) / b;
}

/**
 * Welch rather than Student: equal variances are not assumed, and with groups of five
 * they should not be. §7.6 registers this choice before the data exists.
 */
export function welchT(a: number[], b: number[]): TTest {
  const left = describeGroup(a);
  const right = describeGroup(b);

  if (left.n < 2 || right.n < 2) return { t: 0, df: 0, p: 1 };

  const varLeft = left.sd ** 2 / left.n;
  const varRight = right.sd ** 2 / right.n;
  const denominator = Math.sqrt(varLeft + varRight);

  if (denominator === 0) return { t: 0, df: 0, p: 1 };

  const t = (left.mean - right.mean) / denominator;
  const df =
    (varLeft + varRight) ** 2 /
    (varLeft ** 2 / (left.n - 1) + varRight ** 2 / (right.n - 1));

  const p = incompleteBeta(df / 2, 0.5, df / (df + t * t));
  return { t, df, p: Math.min(1, Math.max(0, p)) };
}

export interface ConditionComparison {
  control: GroupSummary;
  treatment: GroupSummary;
  d: EffectSize;
  t: number;
  df: number;
  p: number;
  censored: { control: number; treatment: number };
  /** The same comparison with censored observations dropped, or null if none were. */
  excludingCensored: ConditionComparison | null;
}

/**
 * §7.6's analysis plan, in code, so no figure in the write-up is computed by hand.
 * Censored observations — participants who never found the prior incident — are
 * included at the cap. Dropping them would delete exactly the failure the control
 * arm exists to produce.
 */
export function compareConditions(input: {
  control: number[];
  treatment: number[];
  censoredCap?: number;
}): ConditionComparison {
  const { control, treatment, censoredCap } = input;

  const isCensored = (v: number): boolean => censoredCap !== undefined && v >= censoredCap;
  const censored = {
    control: control.filter(isCensored).length,
    treatment: treatment.filter(isCensored).length,
  };

  const excludingCensored =
    censored.control + censored.treatment > 0
      ? compareConditions({
          control: control.filter((v) => !isCensored(v)),
          treatment: treatment.filter((v) => !isCensored(v)),
        })
      : null;

  // Treatment against control, in that order, so a negative d reads the way the
  // hypothesis does: the treatment was faster. The other order gives the same
  // magnitude with the sign inverted, which is exactly the kind of thing that gets
  // misread in a write-up.
  const test = welchT(treatment, control);

  return {
    control: describeGroup(control),
    treatment: describeGroup(treatment),
    d: cohensD(treatment, control),
    t: test.t,
    df: test.df,
    p: test.p,
    censored,
    excludingCensored,
  };
}
