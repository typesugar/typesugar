# @typesugar/reflect

> 📖 **Full documentation:** [Reflection guide](https://typesugar.org/guides/reflect). The microsite is the canonical reference; this README is a quickstart.

Compile-time type reflection macros — introspect types and extract metadata with zero runtime overhead.

## Installation

```bash
npm install @typesugar/reflect
```

## Quick Start

```typescript
import { typeInfo, fieldNames } from "@typesugar/reflect";

interface User {
  id: number;
  name: string;
  email?: string;
}

const fields = fieldNames<User>();
// Compiles to: ["id", "name", "email"]
```

## Documentation

- [Reflection guide](https://typesugar.org/guides/reflect) — full reference
- [Validation guide](https://typesugar.org/guides/validate) — run-time checks made from a type
