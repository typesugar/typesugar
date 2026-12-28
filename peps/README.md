# typesugar Enhancement Proposals (PEPs)

Design documents for typesugar. Each PEP captures the motivation, design, and
status of a feature or cleanup effort. New work starts as a PEP before it lands.

**Status legend:** _Draft_ (proposed, not started) · _In Progress_ ·
_Implemented_ / _Complete_ / _Done_ (shipped) · _Superseded_ / _Withdrawn_
(no longer the active plan; kept for history).

| PEP                                                     | Title                                                         | Status                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [001](PEP-001-sts-file-extension.md)                    | `.sts` File Extension for Sugared TypeScript                  | Superseded by [047](PEP-047-remove-sts.md)                                   |
| [002](PEP-002-oxc-native-macro-engine.md)               | Oxc-Native Macro Engine                                       | Complete                                                                     |
| [003](PEP-003-oxc-sts-parser.md)                        | Oxc-Based `.sts` Parser                                       | Withdrawn (depends on `.sts`, removed in [047](PEP-047-remove-sts.md))       |
| [004](PEP-004-source-based-typeclass-features.md)       | Source-Based Typeclass Features                               | Complete                                                                     |
| [005](PEP-005-type-safety-and-speed.md)                 | Type Safety and Speed — Matching the TypeScript DX            | Done                                                                         |
| [006](PEP-006-cspell-dictionary.md)                     | cSpell Dictionary for typesugar                               | Draft                                                                        |
| [007](PEP-007-hkt-boilerplate-reduction.md)             | HKT Boilerplate Reduction for `.ts` Files                     | Done                                                                         |
| [008](PEP-008-pattern-matching.md)                      | Scala-Style Pattern Matching                                  | Waves 1–9 Complete; 10–12 proposed (2026-10)                                 |
| [009](PEP-009-diff-typeclass.md)                        | Diff Typeclass                                                | Draft                                                                        |
| [010](PEP-010-match-type.md)                            | Type-Level Pattern Matching                                   | Draft                                                                        |
| [011](PEP-011-sfinae-diagnostic-resolution.md)          | SFINAE Diagnostic Resolution                                  | Done                                                                         |
| [012](PEP-012-type-macros.md)                           | Type Macros                                                   | Done                                                                         |
| [013](PEP-013-interactive-playground.md)                | Interactive Playground                                        | Complete (Wave 8 deferred)                                                   |
| [014](PEP-014-adt-macro.md)                             | ADT Macro for Zero-Cost Discriminated Unions                  | Withdrawn: `@adt` removed 2026-12-28                                                                         |
| [015](PEP-015-browser-compatible-transformer-core.md)   | Browser-Compatible Transformer Core                           | Done                                                                         |
| [016](PEP-016-server-backed-playground.md)              | Server-Backed Playground                                      | Done (superseded by [024](PEP-024-playground-architecture-consolidation.md)) |
| [017](PEP-017-derive-unification.md)                    | Unify `@derive`/`@deriving` — "Everything is a Typeclass"     | Done                                                                         |
| [019](PEP-019-output-quality.md)                        | Output Quality — Valid TypeScript, Cleaner Codegen            | Done                                                                         |
| [020](PEP-020-replace-binop-with-named-macros.md)       | Replace `__binop__` with Named Operator Macros                | Withdrawn (superseded by [047](PEP-047-remove-sts.md))                       |
| [021](PEP-021-codebase-hygiene.md)                      | Codebase Hygiene — Artifacts, Doc Consistency, Slop           | Implemented                                                                  |
| [022](PEP-022-tree-shaking-pure-annotations.md)         | Automatic Tree-Shaking via `/*#__PURE__*/`                    | Draft                                                                        |
| [023](PEP-023-playground-examples-overhaul.md)          | Playground Examples Overhaul                                  | Done                                                                         |
| [024](PEP-024-playground-architecture-consolidation.md) | Playground Architecture Consolidation                         | Done                                                                         |
| [025](PEP-025-match-api-consolidation.md)               | Match API Consolidation                                       | Implemented                                                                  |
| [026](PEP-026-macro-module-decomposition.md)            | Macro Module Decomposition                                    | Draft                                                                        |
| [027](PEP-027-use-extension-emit-registration.md)       | Emit Extension Registration from `"use extension"`            | Complete                                                                     |
| [028](PEP-028-symbolic-type-hierarchy-fix.md)           | Fix Symbolic Expression Type Hierarchy                        | Implemented                                                                  |
| [029](PEP-029-ci-performance.md)                        | CI Performance Improvements                                   | Implemented                                                                  |
| [030](PEP-030-transformer-robustness.md)                | Transformer & Macro Robustness                                | Implemented                                                                  |
| [031](PEP-031-standalone-lsp-and-zed-extension.md)      | Standalone LSP Server & Zed Extension                         | Implemented (scope reduced by [047](PEP-047-remove-sts.md))                  |
| [032](PEP-032-macro-expansion-import-emission.md)       | Self-Contained Macro Expansions via Companion Objects         | Implemented                                                                  |
| [033](PEP-033-production-readiness.md)                  | Production Readiness — CLI, Macro Registration, Docs          | Done (all waves + N1–N6 resolved 2026-06-28)                                 |
| [034](PEP-034-language-service-parity.md)               | Language Service Parity — Unified SFINAE & IDE Infra          | Implemented                                                                  |
| [035](PEP-035-emit-pipeline-architecture.md)            | Emit Pipeline Architecture                                    | Implemented                                                                  |
| [036](PEP-036-source-map-red-team.md)                   | Source Map Red Team — Error Positioning Accuracy              | Done                                                                         |
| [037](PEP-037-editor-integration-testing.md)            | Editor Integration Testing Framework                          | Draft                                                                        |
| [038](PEP-038-lsp-diagnostic-pipeline-fix.md)           | LSP Diagnostic Pipeline Fix                                   | Partially Implemented (Waves 1–2C done; 2D–2G open)                          |
| [039](PEP-039-core-hardening.md)                        | Core Hardening — Bug Fixes, Codegen, Test Coverage            | Complete (all 6 waves)                                                       |
| [040](PEP-040-tool-schemas.md)                          | `@tool` — Compile-Time Agent Tool Schemas                     | Draft                                                                        |
| [041](PEP-041-compile-time-di.md)                       | Compile-Time Dependency Injection                             | Draft                                                                        |
| [042](PEP-042-fusion-kernels.md)                        | Fusion Phase 2+ — Typed-Array Loops & GPU Kernels             | Draft                                                                        |
| [043](PEP-043-sql-schema-verification.md)               | Compile-Time SQL Schema Verification                          | Draft                                                                        |
| [044](PEP-044-typed-i18n.md)                            | Type-Checked i18n with Compile-Time Extraction                | Draft                                                                        |
| [045](PEP-045-taint-tracking.md)                        | Compile-Time Taint Tracking as a Security Product             | Draft                                                                        |
| [046](PEP-046-zero-cost-state-machines.md)              | Zero-Cost Verified State Machines                             | Draft                                                                        |
| [047](PEP-047-remove-sts.md)                            | Remove the `.sts` Extension and Custom Surface Syntax         | Done                                                                         |
| [048](PEP-048-package-triage.md)                        | Package Triage — Keep, Freeze, or Remove                      | Done                                                                         |
| [049](PEP-049-cruft-cleanup.md)                         | Cruft Cleanup — Plans, Docs Drift, Test Debt, Security        | Done                                                                         |
| [050](PEP-050-shipping-typesugar-libraries.md)          | Authoring & Shipping Standalone typesugar Libraries           | Done                                                                         |
| [051](PEP-051-readme-guide-consolidation.md)            | README → Guide Consolidation (one set of docs)                | Done                                                                         |
| [052](PEP-052-import-scoped-macro-activation.md)        | Import-Scoped Macro Activation (cats-style syntax)            | In Progress                                                                  |
| [053](PEP-053-always-on-specialization.md)              | Always-On Specialization (no explicit `specialize` API)       | Implemented                                                                  |
| [054](PEP-054-diagnostic-suppression-rules-naming.md)   | Rename "SFINAE Rules" to "Diagnostic Suppression Rules"       | Implemented                                                                  |
| [055](PEP-055-macro-package-discovery.md)               | Macro-Package Discovery via `package.json`                    | Implemented                                                                  |
| [056](PEP-056-transformer-pipeline-unification.md)      | Transformer Pipeline Unification — One Engine, Not Two        | Implemented (Waves 1–5)                                                      |
| [057](PEP-057-ast-purity-exception-list-audit.md)       | AST-Purity Exception List Audit — Closing the Gap             | Draft                                                                        |
| [058](PEP-058-production-release-readiness.md)          | Production Release Readiness — Pipeline, AI, Onboarding       | In Progress (Wave 1)                                                         |
| [059](PEP-059-1.0-readiness.md)                         | 1.0 Readiness — Deep Review Outcome and the Road to 1.0       | Draft (review fixes on `deep-review-1.0`)                                    |
| [060](PEP-060-architecture-for-1.0.md)                  | Architecture for 1.0 — What to Settle Before the Freeze       | Draft (decisions pending)                                                    |
| [061](PEP-061-wasm-and-rust-backed-libraries.md)        | WebAssembly Interop and Rust-Backed Libraries                 | Draft (backlog, exploration; use cases 2026-12-06; not a 1.0 item)           |
| [062](PEP-062-typeclass-dispatch-everywhere.md)         | Typeclass Dispatch Everywhere                                 | Draft (audit + plan; `match()` part in PEP-008 Waves 10–11)                  |
| [063](PEP-063-typed-wrappers-from-interfaces.md)        | Typed Wrappers from Interfaces (around-advice, `forward`)     | Implemented                                                                  |
| [064](PEP-064-extension-import-opt-in.md)               | Extension Objects Need an Import-Site `@extension` Opt-In     | Implemented (#97, #98)                                                       |
| [065](PEP-065-match-switch-guards-and-tests.md)         | `match: switch` — Guards, Nested Tests, No Silent Value Cases | Accepted                                                                     |
| [066](PEP-066-labeled-block-expressions.md)             | Labeled-Block Macros in Expression Position                   | Accepted (D1–D4 decided); Waves 0–3 implemented                              |
| [067](PEP-067-schema-providers.md)                      | Schema Providers — Compile-Time Types from Schemas            | In Progress (steps 1–4 implemented; packages private; not a 1.0 item)        |
| [068](PEP-068-compiled-pipes.md)                        | Compiling a Library's `pipe` into One Loop                    | Implemented (Waves 1-2; Wave 3 = remeda case study Stage 2)                  |
| [069](PEP-069-contract-facts.md)                        | Contract Facts Beyond Parameter Types                         | All six waves implemented                                                    |
| [070](PEP-070-one-form-per-feature.md)                  | One Form per Feature                                          | Implemented                                                                  |
| [071](PEP-071-typescript-7.md)                          | TypeScript 7 and Newer Language Features                      | Accepted; Waves 1, 2 and most of 4 built; 3 is next; 5 is now PEP-072        |
| [072](PEP-072-macros-on-typescript-7.md)                | Macros on TypeScript 7.1's Type Checker                       | Accepted (D1–D3); Waves 1–4 built                                            |
| [073](PEP-073-generic-instances.md)                     | Generic Instances                                             | Accepted; Waves 0 and 1 built                                                |
| [074](PEP-074-copying-generic-functions.md)             | What typesugar Copies When It Specializes a Call              | Accepted; Waves 1 and 2 built (#320, #325)                                   |
| [075](PEP-075-one-cache.md)                             | One Cache, and One Record of What a Result Depends On         | Implemented (Waves 1-3)                                                      |
| [076](PEP-076-finding-instances.md)                     | Finding Instances, and the Types They Decide                  | Implemented (Waves 1–4)                                                      |
| [077](PEP-077-sql-connection.md)                        | sql Runs on the Driver's Own Client                           | Draft                                                                        |
| [078](PEP-078-schemas-of-other-libraries.md)            | One `Schema` Typeclass for Every Validation Library           | Implemented                                                                  |
| [079](PEP-079-graph-and-collections.md)                 | One Graph API and Collections for Any Library                 | Accepted; Waves 1 and 2 built                                                |
| [080](PEP-080-desugared-files.md)                       | Desugared Files                                               | Accepted (D1, D2); not built                                                 |
