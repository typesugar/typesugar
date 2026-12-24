---
"@typesugar/effect": minor
---

Importing `@typesugar/effect` no longer loads the TypeScript compiler when your program runs.

**Breaking:** the `EFFECT0xx` diagnostics are for macros, so they are now exported from `@typesugar/effect/macros`: `EFFECT001` to `EFFECT040`, `effectDiagnostics`, `getEffectDiagnostic`, `EffectDiagnosticCategory`, `EffectDiagnosticDescriptor` and `reportEffectDiagnostic`.

**Breaking:** removed `EffectDiagnosticBuilder`, `formatEffectDiagnosticCLI`, `toTsDiagnostic` and their types `EffectRichDiagnostic`, `EffectLabeledSpan` and `EffectCodeSuggestion`. No macro used them. To report one of these diagnostics from a macro of your own, use the `DiagnosticBuilder` that `reportEffectDiagnostic(ctx, EFFECT001)` returns.
