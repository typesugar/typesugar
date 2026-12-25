/**
 * Contract Configuration
 *
 * Contracts configuration is managed through the unified typesugar config system.
 * This module provides contract-specific accessors and helpers.
 *
 * Configuration sources (all via the unified `@typesugar/core` config):
 * 1. Environment variables: TYPESUGAR_CONTRACTS_MODE, TYPESUGAR_CONTRACTS_PROVE_AT_COMPILE_TIME
 *    (mapped onto `contracts.*` by core)
 * 2. Config files: typesugar.config.ts, .typesugarrc, etc.
 * 3. Programmatic: config.set({ contracts: { ... } })
 * 4. Defaults: mode="full", proveAtCompileTime=false
 *
 * @example Environment variables
 * ```bash
 * TYPESUGAR_CONTRACTS_MODE=none pnpm build           # Strip all checks
 * TYPESUGAR_CONTRACTS_MODE=assertions pnpm build     # Only invariants
 * TYPESUGAR_CONTRACTS_PROVE_AT_COMPILE_TIME=1        # Enable proof elision
 * ```
 *
 * @example Config file (typesugar.config.ts)
 * ```typescript
 * import { defineConfig } from "typesugar";
 *
 * export default defineConfig({
 *   contracts: {
 *     mode: "full",
 *     proveAtCompileTime: true,
 *     strip: {
 *       preconditions: false,
 *       postconditions: false,
 *       invariants: false,
 *     },
 *   },
 * });
 * ```
 */

import type { ContractsConfig } from "@typesugar/core";
import type { ProverPlugin } from "./prover/index.js";

// ============================================================================
// Types
// ============================================================================

/**
 * Warning levels for decidability fallback.
 */
export type DecidabilityWarningLevel = "error" | "warn" | "info" | "off";

export interface ContractConfig {
  /**
   * Contract checking mode:
   * - "full": All checks enabled (default)
   * - "assertions": Only class invariants (`assert:` blocks are stripped)
   * - "none": All checks stripped
   */
  mode: "full" | "assertions" | "none";

  /**
   * Enable compile-time proof attempts.
   * When true, the prover tries to statically verify conditions
   * and omits runtime checks for proven ones.
   */
  proveAtCompileTime: boolean;

  /**
   * When proving, warn of each call whose `requires` could not be proven. A
   * call proven to break one is an error whatever this says.
   */
  warnOnUnprovenCallSite: "off" | "warn";

  /**
   * Fine-grained control per contract type.
   * When a key is true, that contract type is stripped; `preconditions`
   * covers `assert:` blocks too.
   */
  strip: {
    preconditions?: boolean;
    postconditions?: boolean;
    invariants?: boolean;
  };

  /**
   * Registered prover plugins.
   * Plugins are tried after the built-in proof layers.
   */
  proverPlugins: ProverPlugin[];

  /**
   * Warning configuration for decidability fallback (Coq-inspired).
   *
   * Controls what happens when a predicate marked as "compile-time"
   * decidable falls back to runtime checking.
   */
  decidabilityWarnings: {
    /** Emit warning when compile-time predicates fall back to runtime */
    warnOnFallback: DecidabilityWarningLevel;
    /** Emit info when decidable predicates need SMT solver */
    warnOnSMT: DecidabilityWarningLevel;
    /**
     * Refined types not to warn about, by type name. The contract macros
     * resolve each name at the parameter whose type is checked (through that
     * file's imports, aliases followed) and compare declarations, so a name
     * the file does not import, or imports under another name, matches
     * nothing. `emitDecidabilityWarning` (no checker) compares its `brand`
     * label as text.
     */
    ignoreBrands: string[];
  };
}

// ============================================================================
// Unified config (@typesugar/core)
// ============================================================================

/**
 * Where the `contracts.*` settings come from.
 *
 * The values live in the unified `@typesugar/core` config (config files,
 * `config.set(...)`, and the `TYPESUGAR_CONTRACTS_*` environment variables,
 * which core maps onto `contracts.*`). This module is part of the
 * `@typesugar/contracts` RUNTIME entry, which must not pull in
 * `@typesugar/core` (that would drag `typescript` into application bundles —
 * PEP-050), so the build-time `./macros` entry installs a synchronous
 * accessor for `config.get<ContractsConfig>("contracts")` when it loads.
 *
 * Previously this module tried to `require("../../../src/core/config.js")` —
 * a path that does not exist (and `require` is a throwing shim in ESM) — so
 * every `contracts.*` setting (mode "none", proveAtCompileTime, strip, ...)
 * was silently ignored (deep review 2026-10, effect-contracts #8).
 */
export interface ContractsConfigSource {
  get(): (ContractsConfig & Record<string, unknown>) | undefined;
  set(values: Record<string, unknown>): void;
}

// Shared across the CJS/ESM copies of this module (see type-facts.ts).
const SOURCE_KEY = Symbol.for("@typesugar/contracts/config-source");
const sourceHolder = globalThis as unknown as Record<symbol, ContractsConfigSource | undefined>;

/** @internal Installed by `@typesugar/contracts/macros`. */
export function setContractsConfigSource(source: ContractsConfigSource | undefined): void {
  sourceHolder[SOURCE_KEY] = source;
}

function getSource(): ContractsConfigSource | undefined {
  return sourceHolder[SOURCE_KEY];
}

// ============================================================================
// Internal State (for prover plugins which aren't in the core config)
// ============================================================================

const proverPlugins: ProverPlugin[] = [];

// ============================================================================
// Public API
// ============================================================================

/**
 * Local config cache for when core config is not available (runtime-only
 * use without the macros entry loaded).
 */
let localConfigCache: Partial<ContractConfig> | null = null;

const DEFAULT_DECIDABILITY: ContractConfig["decidabilityWarnings"] = {
  warnOnFallback: "warn",
  warnOnSMT: "info",
  ignoreBrands: [],
};

/**
 * Get the current contract configuration.
 * Reads from the unified typesugar config system.
 */
export function getContractConfig(): ContractConfig {
  const source = getSource();

  if (source) {
    const c = source.get() ?? {};
    const dw = (c.decidabilityWarnings ?? {}) as Partial<ContractConfig["decidabilityWarnings"]>;
    return {
      mode: c.mode ?? "full",
      proveAtCompileTime: c.proveAtCompileTime ?? false,
      warnOnUnprovenCallSite: c.warnOnUnprovenCallSite ?? "off",
      strip: {
        preconditions: c.strip?.preconditions ?? false,
        postconditions: c.strip?.postconditions ?? false,
        invariants: c.strip?.invariants ?? false,
      },
      proverPlugins,
      decidabilityWarnings: { ...DEFAULT_DECIDABILITY, ...dw },
    };
  }

  const defaultConfig: ContractConfig = {
    mode: "full",
    proveAtCompileTime: false,
    warnOnUnprovenCallSite: "off",
    strip: {},
    proverPlugins,
    decidabilityWarnings: { ...DEFAULT_DECIDABILITY },
  };

  if (localConfigCache) {
    return {
      ...defaultConfig,
      ...localConfigCache,
      proverPlugins,
      strip: { ...defaultConfig.strip, ...localConfigCache.strip },
      decidabilityWarnings: {
        ...defaultConfig.decidabilityWarnings,
        ...localConfigCache.decidabilityWarnings,
      },
    };
  }

  return defaultConfig;
}

// remove-in 1.0.0: setContractConfig
/**
 * Set contract configuration programmatically.
 * This updates the unified config system.
 *
 * @deprecated Use `config.set({ contracts: { ... } })` from typesugar instead
 */
export function setContractConfig(contractConfig: Partial<ContractConfig>): void {
  const source = getSource();

  if (source) {
    // Core's config.set deep-merges, so spell out every `strip` key: passing
    // `strip: {}` must clear an earlier `strip: { preconditions: true }`
    // (the replace-the-given-keys semantics this function always had).
    const contracts: Record<string, unknown> = {};
    if (contractConfig.mode !== undefined) contracts.mode = contractConfig.mode;
    if (contractConfig.proveAtCompileTime !== undefined) {
      contracts.proveAtCompileTime = contractConfig.proveAtCompileTime;
    }
    if (contractConfig.warnOnUnprovenCallSite !== undefined) {
      contracts.warnOnUnprovenCallSite = contractConfig.warnOnUnprovenCallSite;
    }
    if (contractConfig.strip !== undefined) {
      contracts.strip = {
        preconditions: contractConfig.strip.preconditions ?? false,
        postconditions: contractConfig.strip.postconditions ?? false,
        invariants: contractConfig.strip.invariants ?? false,
      };
    }
    if (contractConfig.decidabilityWarnings !== undefined) {
      contracts.decidabilityWarnings = {
        ...DEFAULT_DECIDABILITY,
        ...contractConfig.decidabilityWarnings,
      };
    }
    source.set({ contracts });
  }

  // Always update local cache as fallback (runtime-only use)
  localConfigCache = { ...localConfigCache, ...contractConfig };

  // Always update prover plugins locally
  if (contractConfig.proverPlugins) {
    proverPlugins.length = 0;
    proverPlugins.push(...contractConfig.proverPlugins);
  }
}

/**
 * Register a prover plugin.
 */
export function registerProverPlugin(plugin: ProverPlugin): void {
  proverPlugins.push(plugin);
}

/**
 * Should a runtime check be emitted for the given contract type?
 */
export function shouldEmitCheck(type: "precondition" | "postcondition" | "invariant"): boolean {
  const config = getContractConfig();

  if (config.mode === "none") return false;
  if (config.mode === "assertions" && type !== "invariant") return false;

  const stripKey = {
    precondition: "preconditions" as const,
    postcondition: "postconditions" as const,
    invariant: "invariants" as const,
  }[type];

  return !config.strip[stripKey];
}

// ============================================================================
// Decidability Warning Helpers (Coq-inspired)
// ============================================================================

/**
 * Information about a decidability fallback event.
 */
export interface DecidabilityFallbackInfo {
  brand: string;
  expectedStrategy: "compile-time" | "decidable" | "runtime" | "undecidable";
  actualStrategy: string;
  reason?: string;
}

/**
 * The level and message configuration gives a decidability fallback event,
 * or undefined when it is "off". `ignoreBrands` is not consulted here: the
 * prover matches it by declaration (see `emitFallbackWarning` in
 * `prover/index.ts`).
 */
export function decidabilityWarningFor(
  info: DecidabilityFallbackInfo
): { level: Exclude<DecidabilityWarningLevel, "off">; message: string } | undefined {
  const { decidabilityWarnings } = getContractConfig();
  let level: DecidabilityWarningLevel = "off";
  let message = "";

  if (
    info.expectedStrategy === "compile-time" &&
    info.actualStrategy !== "constant" &&
    info.actualStrategy !== "type"
  ) {
    // Compile-time predicate fell back to runtime strategy
    level = decidabilityWarnings.warnOnFallback;
    message = `Predicate "${info.brand}" marked as compile-time decidable fell back to ${info.actualStrategy}`;
    if (info.reason) message += `: ${info.reason}`;
  } else if (info.actualStrategy === "plugin") {
    // Had to use external prover plugin
    level = decidabilityWarnings.warnOnSMT;
    message = `Predicate "${info.brand}" required external prover for verification`;
    if (info.reason) message += `: ${info.reason}`;
  }

  return level === "off" ? undefined : { level, message };
}

/**
 * Emit a decidability warning to the console, based on configuration.
 *
 * A standalone helper for callers without a macro context: `info.brand` is
 * the caller's own label, matched against `ignoreBrands` as text. The
 * contract macros do not use it; they report through the macro context and
 * resolve `ignoreBrands` names to declarations.
 */
export function emitDecidabilityWarning(info: DecidabilityFallbackInfo): void {
  if (getContractConfig().decidabilityWarnings.ignoreBrands.includes(info.brand)) return;
  const warning = decidabilityWarningFor(info);
  if (!warning) return;

  const prefix = "[typesugar/contracts decidability]";
  switch (warning.level) {
    case "error":
      console.error(`${prefix} ERROR: ${warning.message}`);
      break;
    case "warn":
      console.warn(`${prefix} WARN: ${warning.message}`);
      break;
    case "info":
      if (typeof process !== "undefined" && process.env?.NODE_ENV === "development") {
        console.info(`${prefix} INFO: ${warning.message}`);
      }
      break;
  }
}

/**
 * Check if a predicate's decidability allows compile-time proving.
 */
export function canProveAtCompileTime(
  decidability: "compile-time" | "decidable" | "runtime" | "undecidable"
): boolean {
  return decidability === "compile-time" || decidability === "decidable";
}

/**
 * Check if a predicate must always be checked at runtime.
 */
export function mustCheckAtRuntime(
  decidability: "compile-time" | "decidable" | "runtime" | "undecidable"
): boolean {
  return decidability === "runtime" || decidability === "undecidable";
}
