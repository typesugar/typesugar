# Operator Overloading

typesugar provides operator overloading via `@op` JSDoc on typeclass methods: standard JavaScript operators (`+`, `-`, `*`, `/`, `===`, etc.) dispatch to typeclass methods at compile time.

## Standard Operators via @op JSDoc

The only way to enable standard JavaScript operators is through typeclass instances with `@op` JSDoc tags on method signatures. For the standard typeclasses, operator syntax is off until you import the typeclass's `ops` activation module (PEP-052) — without it, `a + b` is left alone, and the transformer warns ([TS9804](../errors/TS9804.md)) when an instance in scope would have handled the operator, naming the import to add:

```typescript
import "@typesugar/std/syntax/numeric/ops"; // + - *
import "@typesugar/std/syntax/fractional/ops"; // /
import "@typesugar/std/syntax/ord/ops"; // < <= > >=
import { rational, rationalToString } from "@typesugar/math";

const a = rational(1n, 2n);
const b = rational(1n, 3n);

const sum = a + b; // Compiles to: numericRational.add(a, b)
const product = a * b; // Compiles to: numericRational.mul(a, b)
const quotient = a / b; // Compiles to: fractionalRational.div(a, b)
const comparison = a < b; // Compiles to: ordRational.lessThan(a, b)
rationalToString(sum); // "5/6"
```

The instances (`numericRational`, …) are imported for you when the call goes
through them. When the method is inlined instead, nothing is imported: a type you
import with `import type` stays a type-only dependency. TypeScript checks the
source as written, where `a * b` on two objects is an error (TS2362/TS2363, or TS2365
for `+` and comparisons) whose result it types as `number`, and `===` between two variants of
a union is one too (TS2367, "no overlap"). `typesugar check` and
`typesugar build` drop those errors where the operator is rewritten, and the TS2345 /
TS2322 of its value where the instance type is expected: an argument
(`rationalToString(product)`), a `return`, a field (`{ total: a * b }`), an arrow body
(`(x: Rational): Rational => x * x`). The other arguments of that call are still checked
(`g(a * b, 5)` with a `string` parameter is an error at `5`). So is the rest of the
literal: in `{ total: a * b }`, a missing field is an error, though the editor doesn't show it. A rewritten value used
as a number is an error, as it is in the compiled code: `(a * b).toFixed(2)` (TS2339),
`const n: number = a * b` (TS2322), `Math.sqrt(a * b)` (TS2345), and `a * b > 0` when
`>` itself isn't rewritten (TS2365). An overloaded function is judged by all its
overloads: with `f(x: number): string` and `f(x: Rational): Rational`, `f(a * b)` is
the `Rational` one (no error, nor for `const r: Rational = f(a * b)`), and only a
call no overload takes as rewritten is an error (TS2769). Other uses of `const product = a * b` are still
typed `number` by TypeScript (`product.num` is an error in the editor): annotate it,
`const product: Rational = a * b`. So is the result of a callback with no return type,
and `[a, b].map((x) => x * x)` is an error: write `(x): Rational => x * x`. So is a
literal TypeScript types before it meets the declared type, as in
`const line: Line = s ? { total: a * b } : other`: return it from a function instead.

The activation modules are
`@typesugar/std/syntax/<typeclass>/ops` for `eq` (`===`, `!==`, `==`, `!=`), `ord`, `semigroup`,
`monoid`, `group` (`+`), `numeric` (`+ - *`), `integral` (`/ %`) and `fractional` (`/`).
A typeclass you define in the same file with `@op` tags needs no activation import.

If you forget the import, the operator stays native JavaScript (`a + b` on two
objects concatenates strings; `p1 === p2` compares references), and you get:

```
warning [TS9804] Operator '+' on 'Complex' matches Numeric.add, but Numeric operator syntax is not activated in this file
  = help: Add `import "@typesugar/std/syntax/numeric/ops";` to rewrite it to Numeric.add(...). Without it the operator stays native JavaScript.
```

The warning only fires when activating the typeclass would actually change the
expression: never on primitive operands, on types with no instance in scope, in
files that already activate the typeclass or declare it, or in
`"use no typesugar"` files. Where the native operator is intended, add
`// @ts-no-typesugar operators` to the line. For reference identity, write
`Object.is(a, b)` instead: it is a call, so it is never rewritten, in a file that
activates Eq or one that doesn't.

<!-- remove-in 1.0.0: the next two paragraphs and the code between them, with TS9805 -->

An operator uses an instance of its own typeclass only. `Ord` extends `Eq`, but a type that has
just an `Ord` keeps JavaScript's `===`, with a warning ([TS9805](/errors/TS9805)):

```
warning [TS9805] This === compares references: no instance for `Eq<Version>` in scope
  = help: `ordVersion` is an `Ord<Version>`, which extends `Eq<Version>`. To use it here, declare: /** @impl */ const eqVersion: Eq<Version> = ordVersion;
```

Declare that instance, or derive an `Eq` if `===` should compare all fields.

Typeclasses define methods with `@op` JSDoc tags, which the transformer uses to dispatch operators:

```typescript
/** @typeclass */
interface Numeric<A> {
  /** @op + */
  add(a: A, b: A): A;

  /** @op * */
  mul(a: A, b: A): A;

  /** @op - */
  sub(a: A, b: A): A;
}
```

This approach is **zero-cost** — the operator is transformed directly to the method call with no wrapper.

### Several Operators on One Method

A method can carry more than one `@op` tag, one per operator it handles. Use this
for equivalent spellings of the same operation: std's `Eq` maps both `===` and `==`
to `equals`, and both `!==` and `!=` to `notEquals`, so `a == b` and `a === b`
compile to the same call:

```typescript
/** @typeclass */
interface Eq<A> {
  /**
   * @op ===
   * @op ==
   */
  equals(a: A, b: A): boolean;
  /**
   * @op !==
   * @op !=
   */
  notEquals(a: A, b: A): boolean;
}
```

Every tag maps its operator to that method, and the rules below (unary vs binary
by parameter count, the right-operand check) apply to each tag alike. Keep it to
spellings that mean the same thing; two different operations belong on two methods.

---

## Supported Operators

### Arithmetic

| Operator | Typical Method          | Example  |
| -------- | ----------------------- | -------- |
| `+`      | `add`, `plus`           | `a + b`  |
| `-`      | `sub`, `minus`          | `a - b`  |
| `*`      | `mul`, `times`, `scale` | `a * b`  |
| `/`      | `div`                   | `a / b`  |
| `%`      | `mod`, `rem`            | `a % b`  |
| `**`     | `pow`                   | `a ** b` |

Operators chain. A method whose result is the typeclass's own type
(`add(a: A, b: A): A`) makes its operator expression that type, so the next
operator dispatches on it too:

```typescript
a + b + c; // numericRational.add(numericRational.add(a, b), c)
a + b < c; // ordRational.lessThan(numericRational.add(a, b), c)
a + b * c; // numericRational.add(a, numericRational.mul(b, c))
a - (b - c); // numericRational.sub(a, numericRational.sub(b, c))
```

Either operand can be such an expression, so precedence and parentheses work as
they do for numbers.

When the instance's methods are inlined (an `@impl` whose bodies are simple
expressions), a whole chain becomes one expression, with no intermediate
objects and no function calls:

```typescript
/** @impl Numeric<Point> */
const numericPoint: Numeric<Point> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
};

const sum = a + b + c;
// const sum = ({ x: (a.x + b.x) + c.x, y: (a.y + b.y) + c.y });
```

Each operand is still evaluated once, in order. A value the next method reads
more than once (a rational's denominator) is bound to a `const` just before the
statement when the chain is evaluated first in it (a declaration's initializer,
a `return`, an expression statement). So is an operand with side effects, but
only when nothing at all is evaluated before it in the statement except
literals, `this` and `const` names: in `pos + (step() + step())`, where `pos`
is a `let` or a property, the statement reads `pos` before the calls, and moving
the calls in front of the statement could change what it reads. Elsewhere (an
arrow's expression body, a `?:` branch, after such a read) that level is applied
as a function call instead, in place.

A method that returns something else (`equals(a: A, b: A): boolean`) ends the
chain: `(a === b) === flag` compares booleans natively.

### Generic Code

In a generic function the operands' type is a type parameter, which has no
instance of its own. The instance is the function's dictionary: an operator on
`A` dispatches to a parameter or `const` in scope whose type is the typeclass
applied to `A`, the call you would write by hand:

```typescript
function addThenScale<A>(c: Numeric<A>, a: A, b: A, k: A): A {
  return (a + b) * k; // Compiles to: c.mul(c.add(a, b), k)
}

function adder<A>(calculator: Numeric<A>) {
  return (a: A, b: A) => a + b; // calculator.add(a, b)
}
```

The dictionary can be an enclosing function's parameter (as in `adder`), an
`= implicit()` parameter, a `const` declared above the operator (destructured
too: `const { calculator } = holder`), or typed through an alias
(`type MyCalc<T> = Numeric<T>`). A binding an inner scope shadows is not used,
and with no dictionary in scope the operator stays JavaScript's own, which
TypeScript reports (TS2365). Two dictionaries for the same typeclass and type
parameter in scope are an ambiguity error. Specializing the function for a
known instance inlines that instance's methods for these operators as it does
for `c.add(a, b)` written out ([Specialization](./specialize.md)), so
`addThenScale(numericPoint, p, q, r)` compiles to one object literal.

### Comparison

| Operator | Typical Method              | Example   |
| -------- | --------------------------- | --------- |
| `===`    | `equals`, `eq`              | `a === b` |
| `==`     | `equals`, `eq`              | `a == b`  |
| `!==`    | `notEquals`, `neq`          | `a !== b` |
| `!=`     | `notEquals`, `neq`          | `a != b`  |
| `<`      | `lessThan`, `lt`            | `a < b`   |
| `<=`     | `lessThanOrEqual`, `lte`    | `a <= b`  |
| `>`      | `greaterThan`, `gt`         | `a > b`   |
| `>=`     | `greaterThanOrEqual`, `gte` | `a >= b`  |

A comparison with `null` or `undefined` (`a == null`, `a !== undefined`) is never
rewritten, so the usual nullish checks keep their JavaScript meaning. To compare
references in a file that activates Eq, use `Object.is(a, b)`.

An operand whose type admits `null` or `undefined` (`c: Point | undefined`) is
dispatched to the instance only when it holds a value, so the instance is never called
with `null` and a comparison that never threw before the rewrite doesn't throw after it.
When an operand is nullish, `===`, `!==`, `==` and `!=` give the native operator's
result; `<`, `<=`, `>` and `>=` give `false` (TypeScript rejects those comparisons on a
possibly-nullish operand anyway). The expansion keeps TypeScript's narrowing, so
`if (c === p) return c.x;` still type-checks after it (`typesugar build --check=expanded`):

```typescript
c === p; // c === p || (c != null && Point.Eq.equals(c, p))
c !== p; // c !== p && (c == null || Point.Eq.notEquals(c, p))
c < p; // c != null && Point.Ord.lessThan(c, p)
f() === p; // ((l, r) => l === r || (l != null && Point.Eq.equals(l, r)))(f(), p): f() runs once
```

The native comparison first is the instance's own answer when it holds (a lawful `Eq`
is reflexive), so the result is the same as calling the instance with two values.
Operands with non-null types compile to the plain call. This follows the checker, so it
needs `strictNullChecks` (part of `strict`): without it TypeScript sees no type as
nullable, and every operand is passed to the instance as it is.

### Bitwise

| Operator | Typical Method | Example  |
| -------- | -------------- | -------- |
| `&`      | `and`          | `a & b`  |
| `\|`     | `or`           | `a \| b` |
| `^`      | `xor`          | `a ^ b`  |
| `<<`     | `shl`          | `a << b` |
| `>>`     | `shr`          | `a >> b` |

## Operator Precedence

Operators respect JavaScript operator precedence:

```typescript
a + b * c; // → add(a, mul(b, c))
(a + b) * c; // → mul(add(a, b), c)
```

## Pipe Operator

The `pipe()` function chains operations:

```typescript
import { pipe } from "typesugar";

const result = pipe(
  5,
  (x) => x * 2,
  (x) => x + 1,
  (x) => x.toString()
);
// result: "11"
```

## Compose

Compose functions right-to-left:

```typescript
import { compose } from "typesugar";

const f = (x: number) => x * 2;
const g = (x: number) => x + 1;

const h = compose(f, g); // x => f(g(x))
h(5); // 12 (5 + 1 = 6, 6 * 2 = 12)
```

## Unary Operators

Put `@op` on a ONE-parameter method to dispatch the prefix-unary form. The same
token can map a binary method too; the parameter count decides which form each one
handles:

```typescript
/** @typeclass */
interface VecOps<A> {
  /** @op - */
  sub(a: A, b: A): A; // v - w  → vecOps.sub(v, w)
  /** @op - */
  negate(a: A): A; // -v     → vecOps.negate(v)
}
```

Prefix `-`, `+`, `!` and `~` can be dispatched. `++`/`--` never are, and a unary
operator on a primitive (`-n` for a `number`) stays plain JavaScript.

The operand can be another operator's result, and the result another's operand: `-(v + w)` is
`vecOps.negate(vecOps.add(v, w))`, and `-v + w` is `vecOps.add(vecOps.negate(v), w)`.
Where a unary operator's result is used as a number, `const n: number = -v`, only
`typesugar check --strict` reports it.

::: warning `NaN` without a message
The operand has to be a value of the type, an operator's result, or a `const` bound to one.
Any other expression whose value comes from a unary operator stays JavaScript's, and gives
`NaN`: `-q` after `let q = -a`, `-f()` for `const f = () => -a`, `-(cond ? -a : a)` and `-(-a)!`.
Give the result its type first: `const q: Vec2 = -a;`, then `-q`.
:::

## Comparison with @derive

`@op` and `@derive(Eq, Ord)` serve different purposes:

```typescript
// @derive generates the implementation
/** @derive(Eq, Ord) */
class Point { ... }

// @op maps syntax to a method of a typeclass: it goes on the interface, not the class
/** @typeclass */
interface VecOps<A> {
  /** @op + */
  add(a: A, b: A): A;
}
```

## Type Safety

Dispatch picks the instance from the left operand's type. When the method's right
parameter is the typeclass's type parameter (`add(a: A, b: A)`), the right operand
must have the instance type too; otherwise the operator is left native and reported:

```typescript
const sum = vec + other; // OK: vecOps.add(vec, other)
const bad = vec + 5; // error: Operator '+' on 'Vec2' dispatches to VecOps.add, whose right
//                      operand must also be 'Vec2', but it is 'number'.
```

A method whose right parameter has some other type (`scale(a: A, k: number)`) is not
checked here. Set the bundler plugin's `strict: true` to have the expanded code
type-checked (see [Type Safety](./type-safety.md)).

## Performance

Operators compile away completely:

```typescript
// Source
const result = a + b * c;

// Compiled
const result = numericInstance.add(a, numericInstance.mul(b, c));
```

No runtime overhead.

## Limitations

### What @op Doesn't Support

- Assignment operators (`+=`, `-=`, etc.)
- Increment/decrement (`++`, `--`)
- Logical operators (`&&`, `||`)
- Ternary operator (`? :`)

### Values Without a Type Yet

An operator needs the types of its operands before the macros run. What you make from a derived constructor, as in `Point(1) + Point(2)`, has none then: see [Values Made from a Derived One](./derive.md#values-made-from-a-derived-one).

## Best Practices

### Do

- Use descriptive method names (`add`, `multiply`)
- Keep operator semantics intuitive
- Document what operators your type supports
- Use `@op` on typeclass methods for typeclass-based operator dispatch

### Don't

- Overload operators with surprising behavior
- Use operators everywhere (only where they improve readability)
