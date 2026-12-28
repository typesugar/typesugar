/**
 * What `@typesugar/fp` registers with the transformer when it loads this
 * package's `./macros` entry.
 */

import { registerSyntaxMarkerFallback } from "@typesugar/core";

// PEP-052 Wave 6: resolution-free fallback for fp's `@syntax-methods Show`
// marker, so it activates in hosts that cannot resolve modules via the
// checker (mirrors std's registrations in `std/src/macros/index.ts`). The
// typeclass is std's: fp re-exports it (PEP-060 item 13). Lives in this
// compile-time entry, not the runtime `.` barrel, because importing
// `@typesugar/core` loads `typescript` and cosmiconfig.
registerSyntaxMarkerFallback("@typesugar/fp/syntax/show", {
  methods: [{ module: "@typesugar/std", name: "Show" }],
});
