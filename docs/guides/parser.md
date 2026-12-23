# Parser Combinators

Compile-time parser generation from PEG grammars — define grammars inline with tagged templates or build parsers programmatically with combinators.

> 🧊 **Frozen ([PEP-048](https://github.com/typesugar/typesugar/blob/main/peps/PEP-048-package-triage.md)).** `@typesugar/parser` is not under active development. It is still published to npm and builds, but is not part of typesugar's actively-maintained surface.

## Quick Start

```bash
npm install @typesugar/parser
```

```typescript
import { grammar } from "@typesugar/parser";

const ident = grammar`
  ident  = letter (letter | digit)*
  letter = 'a'..'z' | 'A'..'Z' | '_'
  digit  = '0'..'9'
`;

ident.parseAll("hello_42"); // succeeds
ident.parseAll("42nope"); // throws ParseError
```

When the transformer runs, the `grammar` template is parsed at build time and replaced with an inlined recursive-descent parser (built directly as AST), typed as the runtime tag is (`Grammar<unknown>`, so `g.parse(...)` is a `ParseResult`). A malformed grammar is a compile error. The template must be a plain template literal: interpolation (`${...}`) is an error. To build a grammar from a string at runtime, use `buildParser(parseGrammarDef(text))`.

## Grammar Syntax Reference

The `grammar` tagged template accepts PEG (Parsing Expression Grammar) syntax. The first rule is the start rule.

| Syntax               | Meaning                                                                          |
| -------------------- | -------------------------------------------------------------------------------- |
| `rule = expr`        | Rule definition                                                                  |
| `a b c`              | Sequence — match a, then b, then c                                               |
| `a \| b` or `a / b`  | Ordered alternation — try a first, then b                                        |
| `a*`                 | Zero or more                                                                     |
| `a+`                 | One or more                                                                      |
| `a?`                 | Optional                                                                         |
| `"text"` or `'text'` | String literal                                                                   |
| `'a'..'z'`           | Character range (inclusive)                                                      |
| `.`                  | Any single character                                                             |
| `!a b`               | Negative lookahead — succeed only if a fails, then match b                       |
| `&a b`               | Positive lookahead — succeed only if a matches, then match b from the same place |
| `(group)`            | Grouping                                                                         |
| `ruleName`           | Reference to another rule                                                        |
| `// comment`         | Line comment                                                                     |

PEG alternation is **ordered**: `a | b` tries `a` first. If it matches, `b` is never tried, so a grammar is never ambiguous. Put the longer alternative first: `"<" | "<="` never matches `<=`.

**Strings.** The escapes are ``\n \r \t \b \f \v \0 \\ \" \' \` \$ \/ \xHH \uHHHH \u{H…}``, and any other is an
error. Write them once in a template: `'\''` is a quote and `"\\"` is one backslash.

**Ranges** have a literal of one character on each side. A character above U+FFFF, such as an emoji, counts as two, and
can't be the end of a range.

**Lines.** A rule's expression may start on the line after `=`. After that a newline ends it, except inside
parentheses, or before or after a `|` or `/`. Defining a rule twice is an error.

### What a parse returns

A grammar has no actions, so a parse returns the matched text in nested arrays, typed `unknown`:

| Expression          | Value                                 |
| ------------------- | ------------------------------------- |
| literal, range, `.` | The matched string                    |
| `a b`               | An array, one entry for each element  |
| `a \| b`            | The value of the alternative it chose |
| `a*`, `a+`          | An array of values                    |
| `a?`                | The value, or `null`                  |
| `!a`, `&a`          | `""`                                  |

To compute values as you parse, use the combinators.

## Combinator API

For cases where you want programmatic control, build parsers from functions:

```typescript
import {
  literal,
  char,
  charRange,
  many,
  many1,
  alt,
  seq,
  map,
  sepBy,
  between,
  lazy,
  integer,
  token,
  optional,
} from "@typesugar/parser";

// Match a comma-separated list of integers
const csvRow = sepBy(integer(), char(","));
csvRow.parseAll("1,2,3"); // [1, 2, 3]

// Match a quoted string
const quoted = between(char('"'), many(charRange(" ", "~")), char('"'));

// Optional prefix
const signed = seq(optional(char("-")), integer());
```

### Primitives

| Function              | Description                     |
| --------------------- | ------------------------------- |
| `literal(s)`          | Exact string match              |
| `char(c)`             | Single character                |
| `charRange(from, to)` | Character in range `[from, to]` |
| `anyChar()`           | Any single character            |
| `regex(pattern)`      | Regex at current position       |
| `eof()`               | End of input                    |

### Combinators

| Function                                 | Description                   |
| ---------------------------------------- | ----------------------------- |
| `seq(a, b)` / `seq3(a, b, c)`            | Sequence, returns tuple       |
| `alt(a, b)`                              | Ordered alternation           |
| `many(p)` / `many1(p)`                   | Zero/one or more              |
| `optional(p)`                            | Returns `T \| null`           |
| `not(p)`                                 | Negative lookahead            |
| `map(p, f)`                              | Transform result              |
| `sepBy(item, sep)` / `sepBy1(item, sep)` | Separated list                |
| `between(open, p, close)`                | Parse between delimiters      |
| `lazy(f)`                                | Lazy evaluation for recursion |

### Convenience Parsers

`digit()`, `letter()`, `whitespace()`, `token(p)`, `integer()`, `float()`, `quotedString()`

## Building a JSON Parser

This parser reads JSON into plain values:

```typescript
import {
  alt,
  between,
  char,
  float,
  lazy,
  literal,
  map,
  quotedString,
  sepBy,
  seq3,
  token,
  type Parser,
} from "@typesugar/parser";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const value: Parser<Json> = lazy(() =>
  token(alt(alt(alt(string, float()), alt(array, object)), constant))
);
const string = quotedString();
const constant = alt(
  alt(
    map(literal("true"), () => true),
    map(literal("false"), () => false)
  ),
  map(literal("null"), () => null)
);
const array = between(char("["), sepBy(value, char(",")), token(char("]")));
const pair = map(seq3(token(string), char(":"), value), ([key, , value]) => [key, value] as const);
const object = map(between(char("{"), sepBy(pair, char(",")), token(char("}"))), (pairs) =>
  Object.fromEntries(pairs)
);

value.parseAll('{ "name": "Alice", "scores": [1, 2.5] }'); // { name: "Alice", scores: [1, 2.5] }
```

`lazy()` lets `value` refer to `array` and `object` before they are defined. A recursive parser needs
its type written out, because TypeScript can't infer a type that refers to itself.

`quotedString()` reads every JSON string. It is laxer than JSON in one way: it accepts control characters,
such as a line break, that JSON requires to be escaped.

## Error Handling

Parse failures include position and what was expected:

```
Parse error at line 1, col 6: expected '0'..'9'
```

- When a grammar's start rule fails, the error is at the furthest position where any rule failed. It names
  one thing that was expected there, not all of them.
- When the start rule matches only the beginning of the input, `parseAll` reports `end of input` where
  the match stopped. For `sum = digit ("+" digit)*`, `1+x` is reported at column 2, not at the `x`.
- Combinators report where the failing parser stopped. `alt` gives the further of its two positions and
  names both expectations.

Every parser — combinators, the runtime `grammar`/`buildParser`, and the parser the
transformer inlines for a `grammar` template — throws a `ParseError`. It carries `pos` (the
0-based offset), 1-based `line` and `col`, and `expected`. Its message is the line above
followed by a second line showing the input around the failure.

```typescript
import { ParseError } from "@typesugar/parser";

try {
  myParser.parseAll(input);
} catch (err) {
  if (err instanceof ParseError) {
    console.log(`${err.message} at ${err.line}:${err.col}`);
  }
}
```

## Limits

- **Backtracking can take exponential time.** A failed alternative starts again from the same position
  and remembers nothing. In `expr = term "+" expr | term`, where a `term` can be a parenthesised `expr`,
  every level of nesting doubles the work: 22 nested parentheses take over half a second. Write
  `expr = term ("+" term)*`, which parses each `term` once.
- **Nesting is limited by the call stack.** Input nested too deeply throws a `RangeError`, not a
  `ParseError`. An arithmetic grammar with three rules reaches it above 600 nested parentheses on Node's
  default stack. Check the depth or length of untrusted input first.
- **Left recursion is an error.** The grammar is rejected, with the rules that form the loop.

## Grammar DSL vs Combinators

|                  | Grammar DSL                       | Combinators                 |
| ---------------- | --------------------------------- | --------------------------- |
| Best for         | Declarative grammars, readability | Dynamic parser construction |
| Recursive rules  | Automatic by name reference       | Requires `lazy()`           |
| Result type      | `unknown`                         | Inferred by TypeScript      |
| Semantic actions | Not supported                     | `map()` on any parser       |

Use the grammar DSL when the structure is known upfront and readability matters. Use combinators when you need to build parsers dynamically or want full type inference on results.

## What's Next

- [API Reference](/reference/packages#parser)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/parser)
