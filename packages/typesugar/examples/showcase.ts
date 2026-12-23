/**
 * typesugar Showcase
 *
 * An app's settings: defaults computed at build time, then loaded, checked,
 * compared and copied without writing any of that code by hand.
 *
 * Run: typesugar run examples/showcase.ts
 */

// The build fails if typesugar didn't run on this file.
import "typesugar/required";
import { assert, typeAssert, type Equal } from "@typesugar/testing";
import { comptime, derive, pipe, staticAssert, Clone, Debug, Eq, Json } from "typesugar";

// Each import turns on one piece of syntax, in this file only.
import "@typesugar/std/syntax/eq/ops"; // a === b
import "@typesugar/std/syntax/clone"; // a.clone()
import "@typesugar/std/syntax/debug"; // a.debug()
import "@typesugar/std/syntax/json"; // a.toJson(), Settings.fromJson()

// ============================================================================
// 1. Constants computed while building
// ============================================================================

// The output holds the number, not the loop.
const maxDelayMs = comptime(() => {
  let ms = 100;
  for (let attempt = 1; attempt < 5; attempt++) ms *= 2;
  return ms;
});
assert(maxDelayMs === 1600);

const requestTimeoutMs = 30_000;
const lockTimeoutMs = 60_000;
staticAssert(requestTimeoutMs < lockTimeoutMs, "a lock must outlive the request that holds it");

// ============================================================================
// 2. Compare, copy, print and parse, derived from the fields
// ============================================================================

/** @derive(Eq, Clone, Debug, Json) */
class Settings {
  constructor(
    public host: string,
    public retryMs: number
  ) {}
}

const saved = new Settings("localhost", maxDelayMs);
// Annotated: TypeScript can't type `.clone()` before expansion, and `===` needs the type.
const draft: Settings = saved.clone();

assert(draft === saved, "=== compares the fields, not the references");
draft.host = "example.com";
assert(draft !== saved);

assert(saved.debug() === 'Settings { host: "localhost", retryMs: 1600 }');

// Parsing checks every field.
const loaded = Settings.fromJson(JSON.parse(JSON.stringify(saved.toJson())));
assert(loaded.host === "localhost");

let message = "";
try {
  Settings.fromJson(JSON.parse('{"host":"localhost","retryMs":"soon"}'));
} catch (e) {
  message = (e as Error).message;
}
assert(message === "Field retryMs must be number");

// ============================================================================
// 3. Pipelines that compile to nested calls
// ============================================================================

// Compiles to: withPort(trim(" example.com "))
const trim = (s: string) => s.trim();
const withPort = (host: string) => ({ host, port: 443 });
const address = pipe(" example.com ", trim, withPort);

typeAssert<Equal<typeof address, { host: string; port: number }>>();
assert(address.host === "example.com" && address.port === 443);

console.log(saved.debug(), message, address);
