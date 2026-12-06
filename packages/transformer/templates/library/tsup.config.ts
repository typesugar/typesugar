import { defineConfig } from "tsup";
import { withTypesugar } from "typesugar/tsup";

// withTypesugar adds typesugar's esbuild plugin, which expands the macros, and
// makes `dts: true` emit the declarations from the expanded program (tsup's own
// declaration step would type-check the unexpanded source). tsup bundles them
// into one .d.ts per entry, which keeps instances, derives, extractors and
// `@opaque` types working for consumers. If two `@opaque` types have methods
// of the same name, give each its own entry or ship per-module declarations
// and JavaScript (bundle: false, `typesugar build --emitDeclarationOnly`): see
// "Authoring & Shipping a typesugar Library".
export default defineConfig(
  withTypesugar({
    entry: ["src/index.ts"],
    format: ["cjs", "esm"],
    dts: true,
    sourcemap: true,
    clean: true,
  })
);
