import { describe, it, expect } from 'vitest';
import { describeGroup, cohensD, welchT, compareConditions } from '../src/index.js';

describe('describeGroup', () => {
  it('reports n, mean, sd and median', () => {
    // Hand-computed: mean 30, sample sd = sqrt(((100+0+100))/2) = 10, median 30.
    expect(describeGroup([20, 30, 40])).toMatchObject({ n: 3, mean: 30, sd: 10, median: 30 });
  });

  it('takes the midpoint for an even count', () => {
    expect(describeGroup([10, 20, 30, 40]).median).toBe(25);
  });

  it('uses the sample standard deviation, not the population one', () => {
    // n-1 in the denominator: these are samples from a population we cannot observe,
    // and dividing by n would understate the spread of a group this small.
    expect(describeGroup([2, 4]).sd).toBeCloseTo(Math.SQRT2, 5);
  });

  it('reports zero spread for a single observation rather than NaN', () => {
    expect(describeGroup([42])).toMatchObject({ n: 1, mean: 42, sd: 0 });
  });

  it('is all zeroes for no observations', () => {
    expect(describeGroup([])).toEqual({ n: 0, mean: 0, sd: 0, median: 0 });
  });
});

describe('cohensD', () => {
  it('is zero when the groups are identical', () => {
    expect(cohensD([10, 20, 30], [10, 20, 30]).d).toBe(0);
  });

  it('is one when the groups differ by exactly one pooled sd', () => {
    // Both groups have sd 10; means 20 and 30. d = (20 − 30) / 10 = −1.
    expect(cohensD([10, 20, 30], [20, 30, 40]).d).toBeCloseTo(-1, 5);
  });

  it('is negative when the first group is faster, which is the hypothesis', () => {
    expect(cohensD([10, 12, 14], [40, 42, 44]).d).toBeLessThan(0);
  });

  it('gives a confidence interval that straddles zero for a null result', () => {
    const result = cohensD([10, 20, 30, 40], [11, 19, 31, 39]);
    expect(result.ci[0]).toBeLessThan(0);
    expect(result.ci[1]).toBeGreaterThan(0);
  });

  it('gives an interval that excludes zero for a large separation', () => {
    const result = cohensD([10, 11, 12, 10, 11], [90, 91, 92, 90, 91]);
    expect(result.ci[1]).toBeLessThan(0);
  });

  it('is zero rather than NaN when a group is empty', () => {
    expect(cohensD([], [1, 2, 3]).d).toBe(0);
  });

  it('is zero rather than infinite when neither group varies at all', () => {
    expect(cohensD([5, 5, 5], [5, 5, 5]).d).toBe(0);
  });
});

describe('welchT', () => {
  it('finds no difference between identical groups', () => {
    const result = welchT([10, 20, 30], [10, 20, 30]);
    expect(result.t).toBe(0);
    expect(result.p).toBeGreaterThan(0.9);
  });

  it('finds a difference between clearly separated groups', () => {
    const result = welchT([10, 11, 12, 10, 11], [90, 91, 92, 90, 91]);
    expect(result.p).toBeLessThan(0.01);
  });

  it('does not assume equal variances, which is why it is Welch', () => {
    // One group tight, one wide. Student's t would overstate the significance here.
    const result = welchT([10, 10, 10, 10], [5, 50, 15, 40]);
    expect(result.df).toBeLessThan(6);
  });

  it('reports p as one for groups too small to say anything', () => {
    expect(welchT([1], [2]).p).toBe(1);
  });
});

describe('compareConditions', () => {
  const control = [120, 140, 160, 180];
  const treatment = [40, 50, 60, 70];

  it('describes both arms and the difference between them', () => {
    const result = compareConditions({ control, treatment });

    expect(result.control.n).toBe(4);
    expect(result.treatment.n).toBe(4);
    expect(result.d.d).toBeLessThan(0);
    expect(result.p).toBeLessThan(0.05);
  });

  it('counts censored observations without dropping them', () => {
    // A participant who never found it is the failure the control arm is expected to
    // produce. Dropping them would delete the finding.
    const result = compareConditions({
      control: [120, 300],
      treatment: [40, 50],
      censoredCap: 300,
    });
    expect(result.censored.control).toBe(1);
    expect(result.censored.treatment).toBe(0);
  });

  it('reports the sensitivity analysis without censored observations', () => {
    const result = compareConditions({
      control: [120, 130, 300],
      treatment: [40, 50, 60],
      censoredCap: 300,
    });
    expect(result.excludingCensored?.control.n).toBe(2);
  });

  it('has no sensitivity analysis to report when nothing was censored', () => {
    expect(compareConditions({ control, treatment, censoredCap: 300 }).excludingCensored).toBeNull();
  });
});
