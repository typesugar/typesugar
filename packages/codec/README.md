# @typesugar/codec

> 📖 **Full documentation:** [Versioned Codecs guide](https://typesugar.org/guides/codec). The microsite is the canonical reference; this README is a quickstart.

> Status: experimental — API may change before 1.0.

Versioned codec generation with schema evolution and automatic migration chains -- in the spirit of serde and Protocol Buffers.

## Installation

```bash
npm install @typesugar/codec
```

## Quick Start

```typescript
import { schema } from "@typesugar/codec";

const userCodec = schema<{ name: string; email: string; theme: string }>("UserProfile", 3)
  .field("name", "string")
  .field("email", "string", { since: 2, defaultValue: "" })
  .field("theme", "string", { since: 3, defaultValue: "light" })
  .buildCodec();

const json = userCodec.encode({ name: "Alice", email: "alice@example.com", theme: "dark" });

// Decode v1 data -- migrations apply automatically
const bob = userCodec.decodeAny('{"__v": 1, "name": "Bob"}');
// { name: "Bob", email: "", theme: "light" }
```

With the typesugar transformer, the schema can come from a type:

```typescript
import { codecSchema, createJsonCodec } from "@typesugar/codec";

interface User {
  name: string;
  /** @since(2) @defaultValue("") */
  email: string;
}

// {} holds defaults that aren't literals, such as { email: DEFAULT_EMAIL }
const UserSchema = codecSchema<User>(2, {});
const codec = createJsonCodec<User>(UserSchema);
```

## Documentation

- [Versioned Codecs guide](https://typesugar.org/guides/codec) -- full reference
- [`@typesugar/validate`](https://typesugar.org/guides/validate) -- check decoded data: decoding refuses a missing field but doesn't check field types
