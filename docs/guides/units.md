# Units of Measure

Type-safe physical units with compile-time dimensional analysis. Catch dimension mismatches before runtime.

`@typesugar/units` provides a compile-time unit system inspired by `boost::units`. Perform arithmetic on physical quantities with automatic unit tracking — the compiler catches dimension mismatches before runtime.

> 🧊 **Frozen ([PEP-048](https://github.com/typesugar/typesugar/blob/main/peps/PEP-048-package-triage.md)).** Not under active development. It is still published to npm and builds, but is not part of typesugar's actively-maintained surface.

## Quick Start

```bash
npm install @typesugar/units
```

```typescript
import { meters, seconds, kilograms } from "@typesugar/units";

const distance = meters(100);
const time = seconds(10);
const mass = kilograms(5);

// Division produces derived units
const velocity = distance.div(time);
// Type: Unit<Velocity> (m/s)

// Multiplication combines dimensions
const force = mass.mul(velocity.div(time));
// Type: Unit<Force> (N = kg·m/s²)
```

## Type-Safe Arithmetic

Use the `add`, `sub`, `mul` and `div` methods. The dimensions are checked by
TypeScript itself, so this works with or without the transformer:

```typescript
import { meters, seconds } from "@typesugar/units";

const d1 = meters(100);
const d2 = meters(50);
const t = seconds(10);

const total = d1.add(d2); // ✓ 150 m
const diff = d1.sub(d2); // ✓ 50 m
const velocity = d1.div(t); // ✓ Unit<Velocity>
const invalid = d1.add(t); // ✗ Compile error (TS2345): can't add meters and seconds
```

There is no operator syntax for units: `d1 + d2` is plain JavaScript `+` on two
objects (it concatenates their strings), and `d1 === d2` is reference equality.
Use `d1.equals(d2)` to test for equality. It ignores float rounding (one part in
10¹²); `d1.equals(d2, centimeters(1))` allows a fixed difference. Only zero equals
zero by default, so pass a tolerance when you compare a difference with zero.

`<`, `>`, `<=` and `>=` do work. They compare SI values, and TypeScript rejects
two different dimensions:

```typescript
import { kilometers, meters } from "@typesugar/units";

meters(10) > meters(9); // true
meters(500) < kilometers(1); // true
[kilometers(1), meters(20), meters(5)].sort((a, b) => (a < b ? -1 : 1)); // 5 m, 20 m, 1 km
```

## Unit Literals

```typescript
import { units } from "@typesugar/units";

// Parse unit literals at compile time
const speed = units`100 km/h`; // expands to kilometersPerHour(100)
const mass = units`5.5 kg`; // expands to kilograms(5.5)
const energy = units`1000 J`; // expands to joules(1000)
```

The macro rewrites each literal to a call to the matching typed constructor (`kilometersPerHour(100)` returns `Unit<Velocity>`), and adds the import for you. In your source, though, TypeScript type-checks the call against the runtime fallback signature, `units(strings): Unit<any>`: the dimension depends on the literal's text, which a `TemplateStringsArray` cannot express. So ``units`100 km/h` `` is statically `Unit<any>` and gets no dimension checking in the editor. It is assignable to any `Unit<D>` annotation, such as ``const d: Unit<Velocity> = units`100 km/h` ``. For a precisely typed value in source, call the constructor (`kilometersPerHour(100)`) directly. Substitutions (`${...}`) in the template are an error. A literal with no unit, such as ``units`42` ``, is `dimensionless(42)`.

## Unit Values and Display

All units store values internally in SI base units. Access the raw value with `.value`:

```typescript
import { meters, kilometers, feet } from "@typesugar/units";

const d = kilometers(1);
console.log(d.value); // 1000 (stored as meters internally)
console.log(d.symbol); // "km"
console.log(d.toString()); // "1 km" — printed in the displayed unit

const f = feet(1);
console.log(f.value); // 0.3048 (stored as meters)
```

## Conversion

`.in()` returns the number of another unit of the same dimension. `.to()` returns
the same quantity, printed in that unit:

```typescript
import { kilometers, meters, feet, miles } from "@typesugar/units";

const marathon = kilometers(42.195);

marathon.in(meters); // 42195
marathon.in(miles); // 26.218...
marathon.to(feet).toString(); // "138435.039370079 ft"
```

Both take a unit constructor (like `meters`, `feet`, `miles`), not a string, and only one with the same dimensions:

```typescript
import { hours, minutes, meters } from "@typesugar/units";

const workday = hours(8);

workday.in(minutes); // 480
workday.to(minutes).toString(); // "480 min"

// workday.in(meters);  // ✗ Compile error: can't convert time to length
```

`.to()` doesn't change `.value`, which is always in SI units, so its result works in further arithmetic:
`meters(1000).to(kilometers).add(meters(1))` is `1.001 km`.

Temperatures convert with their offset: `celsius(0).in(kelvin)` is `273.15`. `sub` on two temperatures gives a difference
that prints without the offset, but `.in()` and `.to()` treat it as a temperature and apply the offset again.

## Available Units

### Length

| Unit        | Function         | Symbol |
| ----------- | ---------------- | ------ |
| Meters      | `meters(n)`      | m      |
| Kilometers  | `kilometers(n)`  | km     |
| Centimeters | `centimeters(n)` | cm     |
| Millimeters | `millimeters(n)` | mm     |
| Feet        | `feet(n)`        | ft     |
| Inches      | `inches(n)`      | in     |
| Miles       | `miles(n)`       | mi     |

### Mass

| Unit       | Function        | Symbol |
| ---------- | --------------- | ------ |
| Kilograms  | `kilograms(n)`  | kg     |
| Grams      | `grams(n)`      | g      |
| Milligrams | `milligrams(n)` | mg     |
| Pounds     | `pounds(n)`     | lb     |

### Time

| Unit         | Function          | Symbol |
| ------------ | ----------------- | ------ |
| Seconds      | `seconds(n)`      | s      |
| Minutes      | `minutes(n)`      | min    |
| Hours        | `hours(n)`        | h      |
| Days         | `days(n)`         | d      |
| Milliseconds | `milliseconds(n)` | ms     |

### Derived Units

| Dimension     | Functions and symbols                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| Dimensionless | `dimensionless(n)`, for a ratio or `1 / t`: `dimensionless(1).div(seconds(2))`                         |
| Velocity      | `metersPerSecond(n)` m/s, `kilometersPerHour(n)` km/h, `milesPerHour(n)` mph                           |
| Acceleration  | `metersPerSecondSquared(n)` m/s²                                                                       |
| Force         | `newtons(n)` N                                                                                         |
| Energy        | `joules(n)` J, `kilojoules(n)` kJ, `calories(n)` cal, `kilocalories(n)` kcal (thermochemical, 4.184 J) |
| Power         | `watts(n)` W, `kilowatts(n)` kW                                                                        |
| Pressure      | `pascals(n)` Pa, `kilopascals(n)` kPa, `atmospheres(n)` atm                                            |
| Temperature   | `kelvin(n)` K, `celsius(n)` °C, `fahrenheit(n)` °F                                                     |
| Frequency     | `hertz(n)` Hz, `kilohertz(n)` kHz, `megahertz(n)` MHz, `gigahertz(n)` GHz                              |
| Voltage       | `volts(n)` V, `millivolts(n)` mV, `kilovolts(n)` kV                                                    |
| Resistance    | `ohms(n)` Ω, `kilohms(n)` kΩ, `megohms(n)` MΩ                                                          |

## API Reference

### `Unit<D>`

```typescript
class Unit<D extends Dimensions> {
  readonly value: number; // Value in SI base units
  readonly symbol: string; // Display symbol (e.g., "km", "m/s")
  readonly displayFactor: number; // SI units per display unit (1000 for km)
  readonly displayOffset: number; // SI value of the display unit's zero (273.15 for °C)

  // Same-dimension operations
  add(other: Unit<D>): Unit<D>;
  sub(other: Unit<D>): Unit<D>;

  // Cross-dimension operations (dimensions combine)
  mul<D2>(other: Unit<D2>): Unit<MulDimensions<D, D2>>;
  div<D2>(other: Unit<D2>): Unit<DivDimensions<D, D2>>;

  // Conversion (same dimensions, different units)
  in(unit: (v: number) => Unit<D>): number;
  to(targetConstructor: (v: number) => Unit<D>): Unit<D>;

  // Scalar operations
  scale(factor: number): Unit<D>;
  neg(): Unit<D>;

  // Comparison
  equals(other: Unit<D>, tolerance?: Unit<D>): boolean;

  // Display
  toString(): string; // "value symbol", value in the displayed unit
}
```

### Dimensions

The type-level dimension tracking:

```typescript
type Dimensions<
  Mass, Length, Time, Current, Temperature, Amount, Luminosity
>
```

### Tagged Template

```typescript
function units(strings: TemplateStringsArray): Unit<any>;
```

## How It Works

Each unit carries its dimensions at the type level:

```typescript
meters(1); // Unit<Dimensions<0, 1, 0, ...>>  (length=1)
seconds(1); // Unit<Dimensions<0, 0, 1, ...>>  (time=1)

// meters / seconds:
// Unit<Dimensions<0, 1, -1, ...>>  (length=1, time=-1 = velocity)
```

When you add or subtract, dimensions must match exactly. When you multiply or divide, dimensions combine:

- `m × m = m²`
- `m / s = m·s⁻¹` (velocity)
- `kg × m / s² = kg·m·s⁻²` (force)

## License

MIT

## Learn More

- [API Reference](/reference/packages#units)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/units)
