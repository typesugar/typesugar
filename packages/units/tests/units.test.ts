import { describe, it, expect } from "vitest";
import {
  Unit,
  dimensionless,
  meters,
  kilometers,
  centimeters,
  millimeters,
  feet,
  inches,
  miles,
  kilograms,
  grams,
  milligrams,
  pounds,
  seconds,
  minutes,
  hours,
  days,
  milliseconds,
  metersPerSecond,
  kilometersPerHour,
  milesPerHour,
  metersPerSecondSquared,
  newtons,
  joules,
  kilojoules,
  calories,
  kilocalories,
  watts,
  kilowatts,
  kelvin,
  celsius,
  fahrenheit,
  hertz,
  kilohertz,
  megahertz,
  gigahertz,
  volts,
  millivolts,
  kilovolts,
  ohms,
  kilohms,
  megohms,
  pascals,
  kilopascals,
  atmospheres,
  units,
} from "../src/index.js";
import * as unitsModule from "../src/index.js";

// ==========================================================================
// 1. Unit Constructors
// ==========================================================================

/**
 * Each unit's size in SI units, from its definition: the international foot,
 * inch, mile and pound (1959), the thermochemical calorie, the standard
 * atmosphere. [constructor, SI size, symbol, SI value of zero]
 */
const DEFINITIONS: [(v: number) => Unit<any>, number, string, number?][] = [
  [dimensionless, 1, ""],
  [meters, 1, "m"],
  [kilometers, 1000, "km"],
  [centimeters, 0.01, "cm"],
  [millimeters, 0.001, "mm"],
  [feet, 0.3048, "ft"],
  [inches, 0.0254, "in"],
  [miles, 1609.344, "mi"],
  [kilograms, 1, "kg"],
  [grams, 0.001, "g"],
  [milligrams, 1e-6, "mg"],
  [pounds, 0.45359237, "lb"],
  [seconds, 1, "s"],
  [minutes, 60, "min"],
  [hours, 3600, "h"],
  [days, 86400, "d"],
  [milliseconds, 0.001, "ms"],
  [metersPerSecond, 1, "m/s"],
  [kilometersPerHour, 1000 / 3600, "km/h"],
  [milesPerHour, 1609.344 / 3600, "mph"],
  [metersPerSecondSquared, 1, "m/s²"],
  [newtons, 1, "N"],
  [joules, 1, "J"],
  [kilojoules, 1000, "kJ"],
  [calories, 4.184, "cal"],
  [kilocalories, 4184, "kcal"],
  [watts, 1, "W"],
  [kilowatts, 1000, "kW"],
  [kelvin, 1, "K"],
  [celsius, 1, "°C", 273.15],
  [fahrenheit, 5 / 9, "°F", 459.67 * (5 / 9)],
  [hertz, 1, "Hz"],
  [kilohertz, 1e3, "kHz"],
  [megahertz, 1e6, "MHz"],
  [gigahertz, 1e9, "GHz"],
  [volts, 1, "V"],
  [millivolts, 0.001, "mV"],
  [kilovolts, 1000, "kV"],
  [ohms, 1, "Ω"],
  [kilohms, 1000, "kΩ"],
  [megohms, 1e6, "MΩ"],
  [pascals, 1, "Pa"],
  [kilopascals, 1000, "kPa"],
  [atmospheres, 101325, "atm"],
];

describe("Unit Constructors", () => {
  it.each(DEFINITIONS)("%o has size %d (%s)", (unit, size, symbol, zero = 0) => {
    // A few units in the last place: a rounded constant fails, float division doesn't.
    const near = (actual: number, expected: number) =>
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-15 * Math.abs(expected) * 2);
    for (const n of [0, 1, 250]) near(unit(n).value, zero + n * size);
    expect(unit(1).symbol).toBe(symbol);
    expect(unit(12.5).toString()).toBe(`12.5 ${symbol}`.trim());
  });

  it("covers every constructor the package exports", () => {
    const { Unit: _u, units: _t, ...constructors } = unitsModule as any;
    expect(Object.values(constructors).filter((c) => typeof c === "function").length).toBe(
      DEFINITIONS.length
    );
  });

  it("agrees with the fixed points of the temperature scales", () => {
    expect(fahrenheit(32).value).toBeCloseTo(273.15, 10);
    expect(fahrenheit(212).value).toBeCloseTo(373.15, 10);
    expect(fahrenheit(-40).value).toBeCloseTo(celsius(-40).value, 10);
    expect(fahrenheit(-459.67).value).toBeCloseTo(0, 10);
  });
});

// ==========================================================================
// 2. Arithmetic Operations
// ==========================================================================

describe("Arithmetic", () => {
  describe("add", () => {
    it("adds two units with the same dimensions", () => {
      const result = meters(3).add(meters(7));
      expect(result.value).toBe(10);
    });

    it("adds units created with different constructors (SI internally)", () => {
      const result = meters(500).add(kilometers(1));
      expect(result.value).toBeCloseTo(1500, 6);
    });
  });

  describe("sub", () => {
    it("subtracts two units with the same dimensions", () => {
      const result = meters(10).sub(meters(3));
      expect(result.value).toBe(7);
    });

    it("handles negative results", () => {
      const result = meters(3).sub(meters(10));
      expect(result.value).toBe(-7);
    });
  });

  describe("mul", () => {
    it("multiplies two units (dimensions add)", () => {
      const area = meters(3).mul(meters(4));
      expect(area.value).toBe(12);
    });

    it("creates velocity from length / time", () => {
      const v = meters(100).div(seconds(10));
      expect(v.value).toBe(10);
    });
  });

  describe("div", () => {
    it("divides two units (dimensions subtract)", () => {
      const v = meters(100).div(seconds(5));
      expect(v.value).toBe(20);
    });

    it("returns dimensionless when dividing same dimensions", () => {
      const ratio = meters(10).div(meters(5));
      expect(ratio.value).toBe(2);
    });
  });
});

// ==========================================================================
// 3. The .to() Method — Unit Conversion
// ==========================================================================

describe(".to() conversion", () => {
  describe("Length conversions", () => {
    it("meters to kilometers", () => {
      const result = meters(1000).to(kilometers);
      expect(result.in(kilometers)).toBeCloseTo(1, 6);
      expect(result.symbol).toBe("km");
    });

    it("kilometers to meters", () => {
      const result = kilometers(2.5).to(meters);
      expect(result.in(meters)).toBeCloseTo(2500, 6);
      expect(result.symbol).toBe("m");
    });

    it("meters to centimeters", () => {
      const result = meters(1).to(centimeters);
      expect(result.in(centimeters)).toBeCloseTo(100, 6);
      expect(result.symbol).toBe("cm");
    });

    it("meters to millimeters", () => {
      const result = meters(1).to(millimeters);
      expect(result.in(millimeters)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("mm");
    });

    it("meters to feet", () => {
      const result = meters(1).to(feet);
      expect(result.in(feet)).toBeCloseTo(3.28084, 4);
      expect(result.symbol).toBe("ft");
    });

    it("meters to inches", () => {
      const result = meters(1).to(inches);
      expect(result.in(inches)).toBeCloseTo(39.3701, 3);
      expect(result.symbol).toBe("in");
    });

    it("miles to kilometers", () => {
      const result = miles(1).to(kilometers);
      expect(result.in(kilometers)).toBeCloseTo(1.609344, 6);
      expect(result.symbol).toBe("km");
    });

    it("kilometers to miles", () => {
      const result = kilometers(10).to(miles);
      expect(result.in(miles)).toBeCloseTo(6.21371, 4);
      expect(result.symbol).toBe("mi");
    });

    it("feet to inches", () => {
      const result = feet(1).to(inches);
      expect(result.in(inches)).toBeCloseTo(12, 6);
      expect(result.symbol).toBe("in");
    });

    it("inches to centimeters", () => {
      const result = inches(1).to(centimeters);
      expect(result.in(centimeters)).toBeCloseTo(2.54, 6);
      expect(result.symbol).toBe("cm");
    });
  });

  describe("Mass conversions", () => {
    it("kilograms to grams", () => {
      const result = kilograms(1).to(grams);
      expect(result.in(grams)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("g");
    });

    it("grams to kilograms", () => {
      const result = grams(500).to(kilograms);
      expect(result.in(kilograms)).toBeCloseTo(0.5, 6);
      expect(result.symbol).toBe("kg");
    });

    it("kilograms to milligrams", () => {
      const result = kilograms(1).to(milligrams);
      expect(result.in(milligrams)).toBeCloseTo(1e6, 0);
      expect(result.symbol).toBe("mg");
    });

    it("kilograms to pounds", () => {
      const result = kilograms(1).to(pounds);
      expect(result.in(pounds)).toBeCloseTo(2.20462, 4);
      expect(result.symbol).toBe("lb");
    });

    it("pounds to kilograms", () => {
      const result = pounds(10).to(kilograms);
      expect(result.in(kilograms)).toBeCloseTo(4.53592, 4);
      expect(result.symbol).toBe("kg");
    });

    it("pounds to grams", () => {
      const result = pounds(1).to(grams);
      expect(result.in(grams)).toBeCloseTo(453.592, 3);
      expect(result.symbol).toBe("g");
    });
  });

  describe("Time conversions", () => {
    it("hours to minutes", () => {
      const result = hours(2).to(minutes);
      expect(result.in(minutes)).toBeCloseTo(120, 6);
      expect(result.symbol).toBe("min");
    });

    it("minutes to seconds", () => {
      const result = minutes(5).to(seconds);
      expect(result.in(seconds)).toBeCloseTo(300, 6);
      expect(result.symbol).toBe("s");
    });

    it("hours to seconds", () => {
      const result = hours(1).to(seconds);
      expect(result.in(seconds)).toBeCloseTo(3600, 6);
      expect(result.symbol).toBe("s");
    });

    it("days to hours", () => {
      const result = days(1).to(hours);
      expect(result.in(hours)).toBeCloseTo(24, 6);
      expect(result.symbol).toBe("h");
    });

    it("seconds to milliseconds", () => {
      const result = seconds(1).to(milliseconds);
      expect(result.in(milliseconds)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("ms");
    });

    it("milliseconds to seconds", () => {
      const result = milliseconds(2500).to(seconds);
      expect(result.in(seconds)).toBeCloseTo(2.5, 6);
      expect(result.symbol).toBe("s");
    });

    it("days to minutes", () => {
      const result = days(1).to(minutes);
      expect(result.in(minutes)).toBeCloseTo(1440, 6);
      expect(result.symbol).toBe("min");
    });
  });

  describe("Velocity conversions", () => {
    it("metersPerSecond to kilometersPerHour", () => {
      const result = metersPerSecond(10).to(kilometersPerHour);
      expect(result.in(kilometersPerHour)).toBeCloseTo(36, 6);
      expect(result.symbol).toBe("km/h");
    });

    it("kilometersPerHour to metersPerSecond", () => {
      const result = kilometersPerHour(108).to(metersPerSecond);
      expect(result.in(metersPerSecond)).toBeCloseTo(30, 6);
      expect(result.symbol).toBe("m/s");
    });

    it("milesPerHour to kilometersPerHour", () => {
      const result = milesPerHour(60).to(kilometersPerHour);
      expect(result.in(kilometersPerHour)).toBeCloseTo(96.5606, 3);
      expect(result.symbol).toBe("km/h");
    });

    it("kilometersPerHour to milesPerHour", () => {
      const result = kilometersPerHour(100).to(milesPerHour);
      expect(result.in(milesPerHour)).toBeCloseTo(62.1371, 3);
      expect(result.symbol).toBe("mph");
    });

    it("metersPerSecond to milesPerHour", () => {
      const result = metersPerSecond(1).to(milesPerHour);
      expect(result.in(milesPerHour)).toBeCloseTo(2.23694, 4);
      expect(result.symbol).toBe("mph");
    });
  });

  describe("Energy conversions", () => {
    it("joules to kilojoules", () => {
      const result = joules(5000).to(kilojoules);
      expect(result.in(kilojoules)).toBeCloseTo(5, 6);
      expect(result.symbol).toBe("kJ");
    });

    it("kilojoules to joules", () => {
      const result = kilojoules(3).to(joules);
      expect(result.in(joules)).toBeCloseTo(3000, 6);
      expect(result.symbol).toBe("J");
    });

    it("joules to calories", () => {
      const result = joules(4.184).to(calories);
      expect(result.in(calories)).toBeCloseTo(1, 6);
      expect(result.symbol).toBe("cal");
    });

    it("calories to joules", () => {
      const result = calories(100).to(joules);
      expect(result.in(joules)).toBeCloseTo(418.4, 6);
      expect(result.symbol).toBe("J");
    });

    it("kilocalories to joules", () => {
      const result = kilocalories(1).to(joules);
      expect(result.in(joules)).toBeCloseTo(4184, 6);
      expect(result.symbol).toBe("J");
    });

    it("kilocalories to calories", () => {
      const result = kilocalories(1).to(calories);
      expect(result.in(calories)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("cal");
    });
  });

  describe("Power conversions", () => {
    it("watts to kilowatts", () => {
      const result = watts(5000).to(kilowatts);
      expect(result.in(kilowatts)).toBeCloseTo(5, 6);
      expect(result.symbol).toBe("kW");
    });

    it("kilowatts to watts", () => {
      const result = kilowatts(2.5).to(watts);
      expect(result.in(watts)).toBeCloseTo(2500, 6);
      expect(result.symbol).toBe("W");
    });
  });

  describe("Pressure conversions", () => {
    it("pascals to kilopascals", () => {
      const result = pascals(101325).to(kilopascals);
      expect(result.in(kilopascals)).toBeCloseTo(101.325, 6);
      expect(result.symbol).toBe("kPa");
    });

    it("atmospheres to pascals", () => {
      const result = atmospheres(1).to(pascals);
      expect(result.in(pascals)).toBeCloseTo(101325, 6);
      expect(result.symbol).toBe("Pa");
    });

    it("atmospheres to kilopascals", () => {
      const result = atmospheres(1).to(kilopascals);
      expect(result.in(kilopascals)).toBeCloseTo(101.325, 6);
      expect(result.symbol).toBe("kPa");
    });

    it("kilopascals to atmospheres", () => {
      const result = kilopascals(101.325).to(atmospheres);
      expect(result.in(atmospheres)).toBeCloseTo(1, 6);
      expect(result.symbol).toBe("atm");
    });
  });

  describe("Temperature conversions (offset-based)", () => {
    it("celsius to kelvin", () => {
      const result = celsius(0).to(kelvin);
      expect(result.in(kelvin)).toBeCloseTo(273.15, 6);
      expect(result.symbol).toBe("K");
    });

    it("kelvin to celsius", () => {
      const result = kelvin(373.15).to(celsius);
      expect(result.in(celsius)).toBeCloseTo(100, 6);
      expect(result.symbol).toBe("°C");
    });

    it("celsius to fahrenheit", () => {
      const result = celsius(100).to(fahrenheit);
      expect(result.in(fahrenheit)).toBeCloseTo(212, 4);
      expect(result.symbol).toBe("°F");
    });

    it("fahrenheit to celsius", () => {
      const result = fahrenheit(32).to(celsius);
      expect(result.in(celsius)).toBeCloseTo(0, 6);
      expect(result.symbol).toBe("°C");
    });

    it("kelvin to fahrenheit", () => {
      const result = kelvin(273.15).to(fahrenheit);
      expect(result.in(fahrenheit)).toBeCloseTo(32, 4);
      expect(result.symbol).toBe("°F");
    });

    it("fahrenheit to kelvin", () => {
      const result = fahrenheit(212).to(kelvin);
      expect(result.in(kelvin)).toBeCloseTo(373.15, 4);
      expect(result.symbol).toBe("K");
    });

    it("body temperature roundtrip", () => {
      const body = fahrenheit(98.6).to(celsius);
      expect(body.toString()).toBe("37 °C");
      expect(body.to(fahrenheit).toString()).toBe("98.6 °F");
    });
  });

  describe("Frequency conversions", () => {
    it("hertz to kilohertz", () => {
      const result = hertz(1000).to(kilohertz);
      expect(result.in(kilohertz)).toBeCloseTo(1, 6);
      expect(result.symbol).toBe("kHz");
    });

    it("megahertz to hertz", () => {
      const result = megahertz(1).to(hertz);
      expect(result.in(hertz)).toBeCloseTo(1e6, 0);
      expect(result.symbol).toBe("Hz");
    });

    it("gigahertz to megahertz", () => {
      const result = gigahertz(2.4).to(megahertz);
      expect(result.in(megahertz)).toBeCloseTo(2400, 6);
      expect(result.symbol).toBe("MHz");
    });
  });

  describe("Voltage conversions", () => {
    it("volts to millivolts", () => {
      const result = volts(1).to(millivolts);
      expect(result.in(millivolts)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("mV");
    });

    it("kilovolts to volts", () => {
      const result = kilovolts(1).to(volts);
      expect(result.in(volts)).toBeCloseTo(1000, 6);
      expect(result.symbol).toBe("V");
    });
  });

  describe("Resistance conversions", () => {
    it("ohms to kilohms", () => {
      const result = ohms(4700).to(kilohms);
      expect(result.in(kilohms)).toBeCloseTo(4.7, 6);
      expect(result.symbol).toBe("kΩ");
    });

    it("megohms to ohms", () => {
      const result = megohms(1).to(ohms);
      expect(result.in(ohms)).toBeCloseTo(1e6, 0);
      expect(result.symbol).toBe("Ω");
    });

    it("kilohms to megohms", () => {
      const result = kilohms(1000).to(megohms);
      expect(result.in(megohms)).toBeCloseTo(1, 6);
      expect(result.symbol).toBe("MΩ");
    });
  });

  describe("Roundtrip conversions", () => {
    it("converting back and forth preserves the value", () => {
      const original = kilometers(42);
      const back = original.to(miles).to(kilometers);
      expect(back.value).toBe(original.value);
      expect(miles(original.in(miles)).in(kilometers)).toBeCloseTo(42, 6);
    });

    it("chain of conversions is consistent", () => {
      const end = meters(1000).to(kilometers).to(miles).to(meters);
      expect(end.toString()).toBe("1000 m");
    });
  });
});

describe("arithmetic after .to()", () => {
  it("keeps the quantity and changes only the displayed unit", () => {
    const km = meters(1000).to(kilometers);
    expect(km.value).toBe(1000);
    expect(km.toString()).toBe("1 km");
    expect(km.add(meters(1)).toString()).toBe("1.001 km");
    expect(km.equals(meters(1000))).toBe(true);
    expect(miles(1).to(kilometers).to(meters).value).toBe(1609.344);
    expect(kilometers(36).to(meters).div(hours(1).to(minutes)).value).toBe(10);
    expect(celsius(100).to(fahrenheit).toString()).toBe("212 °F");
    expect(celsius(100).to(fahrenheit).to(kelvin).value).toBe(373.15);
  });

  it("prints any unit's own number", () => {
    for (const [unit, , symbol] of DEFINITIONS) {
      const plain = new Unit(unit(12.5).value) as ReturnType<typeof unit>;
      expect(plain.to(unit).toString()).toBe(`12.5 ${symbol}`.trim());
    }
  });

  it("displays a caller's own unit that sets no display factor", () => {
    const yards = (v: number) => new Unit(v * 0.9144, "yd") as ReturnType<typeof meters>;
    expect(meters(9.144).to(yards).toString()).toBe("10 yd");
  });
});

describe(".in() conversion", () => {
  it("returns the number of target units", () => {
    expect(meters(1500).in(kilometers)).toBe(1.5);
    expect(hours(2).in(minutes)).toBe(120);
    expect(miles(1).in(meters)).toBe(1609.344);
    expect(celsius(100).in(fahrenheit)).toBeCloseTo(212, 12);
    expect(fahrenheit(32).in(celsius)).toBeCloseTo(0, 10);
    expect(kilowatts(11).mul(minutes(45)).in(kilojoules)).toBe(29700);
  });

  it("measures an offset unit that declares no display arguments", () => {
    const bare = (v: number) =>
      new Unit(((v - 32) * 5) / 9 + 273.15, "°F") as ReturnType<typeof celsius>;
    expect(Math.abs(bare(-193.1).in(bare) + 193.1)).toBeLessThan(5e-13);
  });

  it("round-trips through every constructor", () => {
    for (const [unit] of DEFINITIONS) expect(unit(12.5).in(unit)).toBeCloseTo(12.5, 10);
  });

  it("works with a caller's own constructor that sets no display factor", () => {
    const yards = (v: number) => new Unit(v * 0.9144, "yd") as ReturnType<typeof meters>;
    expect(meters(9.144).in(yards)).toBeCloseTo(10, 12);
  });
});

// ==========================================================================
// 4. Scale and Neg
// ==========================================================================

describe("scale and neg", () => {
  it("scale multiplies value by factor", () => {
    const u = meters(5).scale(3);
    expect(u.value).toBe(15);
    expect(u.symbol).toBe("m");
  });

  it("scale by zero gives zero", () => {
    const u = kilometers(100).scale(0);
    expect(u.value).toBe(0);
  });

  it("scale by negative factor", () => {
    const u = meters(10).scale(-2);
    expect(u.value).toBe(-20);
  });

  it("neg negates the value", () => {
    const u = meters(5).neg();
    expect(u.value).toBe(-5);
    expect(u.symbol).toBe("m");
  });

  it("double neg returns original value", () => {
    const u = meters(7).neg().neg();
    expect(u.value).toBe(7);
  });

  it("neg of zero is negative zero", () => {
    const u = meters(0).neg();
    expect(u.value).toBe(-0);
  });
});

// ==========================================================================
// 5. Equality
// ==========================================================================

describe("equals", () => {
  it("equal values return true", () => {
    expect(meters(10).equals(meters(10))).toBe(true);
  });

  it("different values return false", () => {
    expect(meters(10).equals(meters(11))).toBe(false);
  });

  it("equivalent units in different constructors are equal (SI comparison)", () => {
    expect(meters(1000).equals(kilometers(1))).toBe(true);
  });

  it("absorbs float rounding at any size by default", () => {
    expect(meters(0.1).add(meters(0.2)).equals(meters(0.3))).toBe(true);
    for (let i = 1; i <= 1000; i++) {
      const km = i * 1000.1;
      expect(kilometers(km).equals(miles(km / 1.609344))).toBe(true);
    }
  });

  it("allows one part in 10¹², at any size", () => {
    for (const size of [1e-9, 1, 1e9]) {
      expect(meters(size).equals(meters(size * (1 + 1e-13)))).toBe(true);
      expect(meters(size).equals(meters(size * (1 + 1e-11)))).toBe(false);
    }
  });

  it("counts a difference of exactly the tolerance, in any unit", () => {
    for (const [unit] of DEFINITIONS) {
      for (let n = 0; n <= 100; n++) {
        expect(unit(n).equals(unit(n + 1), unit(1))).toBe(true);
        expect(unit(n).equals(unit(n + 1), unit(0.999))).toBe(false);
      }
    }
  });

  it("tells small quantities apart", () => {
    expect(milligrams(0.00005).equals(milligrams(0.00001))).toBe(false);
    expect(meters(1e-12).equals(meters(0))).toBe(false);
  });

  it("takes an explicit tolerance as a quantity", () => {
    expect(meters(10).equals(meters(10.05), centimeters(10))).toBe(true);
    expect(meters(10).equals(meters(10.2), centimeters(10))).toBe(false);
    expect(meters(1e-12).equals(meters(0), millimeters(1))).toBe(true);
  });

  it("reads a temperature tolerance as a number of degrees", () => {
    expect(celsius(20).equals(celsius(20.4), celsius(0.5))).toBe(true);
    expect(celsius(20).equals(celsius(21), celsius(0.5))).toBe(false);
    expect(celsius(20).equals(celsius(21), fahrenheit(2))).toBe(true);
  });

  it("handles infinities and NaN", () => {
    expect(meters(Infinity).equals(meters(Infinity))).toBe(true);
    expect(meters(Infinity).equals(meters(1))).toBe(false);
    expect(meters(Infinity).equals(meters(-Infinity))).toBe(false);
    expect(meters(NaN).equals(meters(NaN))).toBe(false);
  });
});

describe("ordering", () => {
  it("compares quantities as numbers, whatever their display unit", () => {
    expect(meters(10) < meters(9)).toBe(false);
    expect(meters(5) < kilometers(1)).toBe(true);
    expect(kilometers(1) >= meters(1000)).toBe(true);
    const sorted = [kilometers(1), meters(5), meters(20), meters(9)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    expect(sorted.map(String)).toEqual(["5 m", "9 m", "20 m", "1 km"]);
  });

  it("still converts to text as text", () => {
    expect(`${meters(5)}`).toBe("5 m");
    expect("" + meters(5)).toBe("5 m");
  });
});

// ==========================================================================
// 6. toString
// ==========================================================================

describe("toString", () => {
  it("formats value with symbol", () => {
    expect(meters(5).toString()).toBe("5 m");
  });

  it("formats without symbol when none provided", () => {
    const u = new Unit(42);
    expect(u.toString()).toBe("42");
  });

  it("formats decimal values in the displayed unit", () => {
    expect(kilometers(2.5).toString()).toBe("2.5 km");
  });

  it("prints the value in the displayed unit, not the SI value (docs guides-c #5)", () => {
    expect(kilometers(1).toString()).toBe("1 km");
    expect(kilometers(1).value).toBe(1000); // storage stays SI
    expect(kilometersPerHour(100).toString()).toBe("100 km/h");
    expect(hours(2).toString()).toBe("2 h");
    expect(grams(250).toString()).toBe("250 g");
    expect(celsius(20).toString()).toBe("20 °C");
    expect(fahrenheit(212).toString()).toBe("212 °F");
    expect(units`100 km/h`.toString()).toBe("100 km/h");
  });

  it("prints temperatures without float noise", () => {
    const wrong: string[] = [];
    for (const [unit, symbol] of [
      [celsius, "°C"],
      [fahrenheit, "°F"],
    ] as const) {
      for (let tenths = -500; tenths <= 1500; tenths++) {
        const text = unit(tenths / 10).toString();
        if (text !== `${tenths / 10} ${symbol}`) wrong.push(text);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("keeps the digits of a caller's own unit with an offset", () => {
    const gauge = (v: number) => new Unit(v * 1e6 + 101325, "MPa(g)", 1e6, 101325);
    expect(gauge(1.2345678e-6).toString()).toBe("0.0000012345678 MPa(g)");
    const sinceEpoch = (v: number) => new Unit(v + 1.7e9, "s", 1, 1.7e9);
    expect(sinceEpoch(0.451037).toString()).toBe("0.451037 s");
  });

  it("arithmetic keeps the left operand's display unit", () => {
    expect(kilometers(1).add(meters(500)).toString()).toBe("1.5 km");
    expect(kilometers(3).scale(2).toString()).toBe("6 km");
    expect(kilometers(3).neg().toString()).toBe("-3 km");
    // a difference of absolute temperatures is a delta: no offset
    expect(celsius(30).sub(celsius(10)).toString()).toBe("20 °C");
    expect(fahrenheit(50).sub(fahrenheit(30)).toString()).toBe("20 °F");
  });

  it("formats negative values", () => {
    expect(meters(-3).toString()).toBe("-3 m");
  });

  it(".to() result formats with the target symbol", () => {
    expect(meters(1000).to(kilometers).toString()).toBe("1 km");
  });
});

// ==========================================================================
// 7. units Tagged Template (Runtime Fallback)
// ==========================================================================

describe("units tagged template", () => {
  it("parses integer value with unit", () => {
    const u = units`100 meters`;
    expect(u.value).toBe(100);
  });

  it("parses decimal value with unit", () => {
    const u = units`3.5 km`;
    expect(u.value).toBe(3500);
  });

  it("parses negative value", () => {
    const u = units`-5 m`;
    expect(u.value).toBe(-5);
  });

  it("parses scientific notation", () => {
    const u = units`1e3 m`;
    expect(u.value).toBe(1000);
  });

  it("parses velocity units", () => {
    const u = units`60 km/h`;
    expect(u.value).toBeCloseTo(60 / 3.6, 6);
  });

  it("parses short unit names", () => {
    expect(units`1 kg`.value).toBe(1);
    expect(units`1 lb`.value).toBe(0.45359237);
    expect(units`1 ft`.value).toBeCloseTo(0.3048, 6);
  });

  it("parses long unit names", () => {
    expect(units`5 kilometers`.value).toBe(5000);
    expect(units`2 hours`.value).toBe(7200);
    expect(units`10 pounds`.value).toBeCloseTo(4.53592, 4);
  });

  it("throws on invalid format", () => {
    expect(() => units`not a unit`).toThrow("Invalid unit literal");
  });

  it("throws on unknown unit", () => {
    expect(() => units`5 lightyears`).toThrow("Unknown unit");
  });

  it("parses dimensionless value", () => {
    const u = units`42`;
    expect(u.value).toBe(42);
  });
});

// ==========================================================================
// 8. Edge Cases
// ==========================================================================

describe("Edge cases", () => {
  it("zero value conversions", () => {
    const result = meters(0).to(kilometers);
    expect(result.in(kilometers)).toBe(0);
    expect(result.symbol).toBe("km");
  });

  it("very large values", () => {
    const result = meters(1e12).to(kilometers);
    expect(result.in(kilometers)).toBeCloseTo(1e9, 0);
  });

  it("very small values", () => {
    const result = meters(1e-9).to(millimeters);
    expect(result.in(millimeters)).toBeCloseTo(1e-6, 12);
  });

  it("converting to the same unit returns equivalent value", () => {
    const result = meters(42).to(meters);
    expect(result.in(meters)).toBeCloseTo(42, 6);
    expect(result.symbol).toBe("m");
  });

  it("arithmetic result can be converted", () => {
    const sum = meters(500).add(kilometers(1));
    const inKm = sum.to(kilometers);
    expect(inKm.in(kilometers)).toBeCloseTo(1.5, 6);
  });

  it("negative values convert correctly", () => {
    const result = meters(-1000).to(kilometers);
    expect(result.in(kilometers)).toBeCloseTo(-1, 6);
  });

  it("conversion preserves precision for simple ratios", () => {
    expect(kilograms(1).in(grams)).toBe(1000);
    expect(hours(1).in(minutes)).toBe(60);
    expect(days(1).in(hours)).toBe(24);
    expect(kilowatts(1).in(watts)).toBe(1000);
    expect(kilojoules(1).in(joules)).toBe(1000);
    expect(kilopascals(1).in(pascals)).toBe(1000);
  });

  it("mul then div by same unit returns original dimensions", () => {
    const distance = meters(100);
    const time = seconds(10);
    const velocity = distance.div(time);
    const backToDistance = velocity.mul(time);
    expect(backToDistance.value).toBeCloseTo(100, 6);
  });
});
