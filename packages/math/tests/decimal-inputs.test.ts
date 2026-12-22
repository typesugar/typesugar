/**
 * `number` arguments to the decimal types are read as the decimal they print
 * as and rounded once. Each property compares with the exact reference.
 */
import { describe, it, expect } from "vitest";
import {
  bigDecimal,
  fixed,
  fixedFormat,
  fixedNumeric,
  fixedQuot,
  fixedScale,
  fixedToString,
  money,
  moneyConvert,
  moneyDivide,
  moneyFormat,
  moneyFromMajor,
  moneyNumeric,
  moneyPercentage,
  moneyScale,
  roundNumber,
  EUR,
  JPY,
  KWD,
  USD,
  type RoundingMode,
} from "../src/index.js";
import { ALL_MODES, prng, refRoundDiv } from "./helpers/reference.js";

/** x · 10^places · factor, exactly, rounded by the reference. */
function exact(x: number, places: number, mode: RoundingMode, factor = 1n): bigint {
  const { unscaled, scale } = bigDecimal(String(x));
  const shift = places - scale;
  return shift >= 0
    ? unscaled * factor * 10n ** BigInt(shift)
    : refRoundDiv(unscaled * factor, 10n ** BigInt(-shift), mode);
}

/** Runs `check` for 1,000 random inputs in every mode. */
function property(seed: number, check: (rand: () => number, mode: RoundingMode) => unknown[]) {
  const rand = prng(seed);
  for (let i = 0; i < 1000; i++) {
    for (const mode of ALL_MODES) {
      const [got, want, ...input] = check(rand, mode);
      if (got !== want) expect({ input, mode, got }).toEqual({ input, mode, got: want });
    }
  }
}
const int = (rand: () => number, max: number) => Math.floor(rand() * max);
/** Half of them negative. */
const signed = (rand: () => number, max: number) => int(rand, max) * (rand() < 0.5 ? -1 : 1);

describe("numbers become exact decimals", () => {
  it("keeps whole cents in every mode", () => {
    for (const mode of ALL_MODES) {
      expect(moneyFromMajor(0.29, USD, mode)).toBe(29n);
      expect(moneyFromMajor(4503.6, USD, mode)).toBe(450360n);
      expect(fixed(-159626.14, 2, mode)).toBe(-15962614n);
      expect(roundNumber(0.07, 2, mode)).toBe(0.07);
    }
  });

  it("fixed and moneyFromMajor", () => {
    property(21, (rand, mode) => {
      const x = (int(rand, 1e9) / 1000) * (rand() < 0.5 ? -1 : 1);
      return [fixed(x, 2, mode), exact(x, 2, mode), x];
    });
    property(22, (rand, mode) => {
      const x = signed(rand, 1e15) / 100;
      return [moneyFromMajor(x, USD, mode), exact(x, 2, mode), x];
    });
  });

  it("fixed handles large scales and large numbers", () => {
    expect(fixedToString(fixed(1.1, 18), 18)).toBe("1.100000000000000000");
    expect(fixed(1e300, 2)).toBe(10n ** 302n);
    expect(() => fixed(NaN, 2)).toThrow(RangeError);
    expect(() => fixed(1234, -2)).toThrow(RangeError);
    expect(() => fixed(1234n, 1.5)).toThrow(RangeError);
  });

  it("roundNumber", () => {
    property(23, (rand, mode) => {
      const x = signed(rand, 1e8) / 1000;
      return [roundNumber(x, 2, mode), Number(exact(x, 2, mode)) / 100, x];
    });
    expect(roundNumber(1.005, 2, "HALF_UP")).toBe(1.01);
    expect(roundNumber(1250, -2)).toBe(1200);
    expect(roundNumber(1.5, 309)).toBe(1.5);
    expect(roundNumber(Infinity, 2)).toBe(Infinity);
    expect(() => roundNumber(1.5, 1.5)).toThrow("places");
  });

  it("moneyScale, moneyPercentage, moneyConvert and moneyDivide", () => {
    property(24, (rand, mode) => {
      const [m, f] = [BigInt(signed(rand, 1e7)), signed(rand, 1000) / 100];
      return [moneyScale(money(m, USD), f, USD, mode), exact(f, 0, mode, m), m, f];
    });
    property(25, (rand, mode) => {
      const [m, p] = [BigInt(signed(rand, 1e7)), signed(rand, 400) / 4];
      return [moneyPercentage(money(m, USD), p, USD, mode), exact(p, -2, mode, m), m, p];
    });
    property(26, (rand, mode) => {
      const [m, r] = [BigInt(signed(rand, 1e7)), int(rand, 1e6) / 1e4];
      return [moneyConvert(money(m, USD), r, USD, JPY, mode), exact(r, -2, mode, m), m, r];
    });
    property(27, (rand, mode) => {
      const [m, d] = [BigInt(signed(rand, 1e7)), int(rand, 1000) + 1];
      const want = refRoundDiv(m * 100n, BigInt(d), mode);
      return [moneyDivide(money(m, USD), d / 100, USD, mode), want, m, d];
    });
    property(29, (rand, mode) => {
      const [m, d] = [BigInt(signed(rand, 1e7)), -(int(rand, 1000) + 1)];
      const want = refRoundDiv(m * 100n, BigInt(d), mode);
      return [moneyDivide(money(m, USD), d / 100, USD, mode), want, m, d];
    });
    property(30, (rand, mode) => {
      const [m, r] = [BigInt(signed(rand, 1e12)), signed(rand, 1000) / 1e10]; // often printed as 1e-7
      return [moneyConvert(money(m, KWD), r, KWD, USD, mode), exact(r, -1, mode, m), m, r];
    });
    const big = money(2n ** 60n + 1n, USD);
    expect(moneyScale(big, 1, USD)).toBe(big);
    expect(moneyDivide(big, 1, USD)).toBe(big);
    expect(moneyDivide(money(5n * 10n ** 21n, USD), 1e21, USD)).toBe(5n);
    expect(moneyConvert(money(604500n, USD), 69.035, USD, EUR)).toBe(41731658n);
  });

  it("fixedScale uses every place of the multiplier", () => {
    expect(fixedToString(fixedScale(fixed(100, 2), 0.0825, 2), 2)).toBe("8.25");
    property(28, (rand, mode) => {
      const [v, f] = [BigInt(signed(rand, 1e6)), signed(rand, 1e5) / 1e4];
      return [fixedScale(fixed(v, 2), f, 2, mode), exact(f, 0, mode, v), v, f];
    });
  });
});

describe("fixed and money instances", () => {
  it("fixedQuot returns the whole quotient at the same scale", () => {
    expect(fixedQuot(fixed(10, 2), fixed(3, 2), 2)).toBe(300n);
    expect(fixedQuot(fixed(-10, 2), fixed(3, 2), 2)).toBe(-300n);
  });

  it("fixed pow rounds once and takes integer exponents only", () => {
    const N = fixedNumeric(2);
    expect(N.pow(fixed(0.3, 2), fixed(-3, 2))).toBe(3704n); // 1/0.027 = 37.037…
    expect(N.pow(fixed(1.05, 2), fixed(20, 2))).toBe(265n);
    expect(N.pow(fixed(7, 2), fixed(0, 2))).toBe(100n);
    expect(() => N.pow(fixed(4, 2), fixed(0.5, 2))).toThrow("must be an integer");
    expect(() => N.pow(fixed(0, 2), fixed(-1, 2))).toThrow(RangeError);
  });

  it("moneyNumeric rounds half to even and signum is one major unit", () => {
    const N = moneyNumeric(USD);
    expect(N.mul(money(15n, USD), money(99n, USD))).toBe(15n); // 0.1485
    expect(N.div(money(200n, USD), money(300n, USD))).toBe(67n);
    const m = money(-500n, USD);
    expect(N.signum(m)).toBe(-100n);
    expect(N.mul(N.abs(m), N.signum(m))).toBe(m);
    expect(N.signum(money(0n, USD))).toBe(0n);
  });

  it("money rejects a fraction of a minor unit", () => {
    expect(() => money(12.5, USD)).toThrow("moneyFromMajor");
    expect(() => money(NaN, USD)).toThrow(RangeError);
    expect(money(-12, USD)).toBe(-12n);
  });

  it("formats amounts above 2^53 minor units exactly", () => {
    const amount = "90071992547409.93";
    const text = "90,071,992,547,409.93";
    expect(moneyFormat(moneyFromMajor(amount, USD), USD, "en-US")).toBe(`$${text}`);
    expect(fixedFormat(fixed(amount, 2), 2, "en-US")).toBe(text);
  });
});
