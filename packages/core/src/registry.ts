/**
 * Macro Registry - Stores and retrieves macro definitions
 *
 * This module also provides a generic Registry<K, V> abstraction that can be
 * used across packages to replace ad-hoc Map-based registries with a consistent,
 * type-safe API.
 */

// ============================================================================
// Generic Registry<K, V> Abstraction
// ============================================================================

/**
 * Duplicate handling strategy for registry entries.
 */
export type DuplicateStrategy =
  | "error" // Throw error on duplicate (default)
  | "skip" // Silently skip if same entry exists
  | "replace" // Replace existing entry
  | "merge"; // Merge with existing entry (requires custom merge function)

/**
 * Options for creating a Registry instance.
 */
export interface RegistryOptions<K, V> {
  /** How to handle duplicate entries (default: "error") */
  duplicateStrategy?: DuplicateStrategy;

  /** Custom equality check for values (used with "skip" strategy) */
  valueEquals?: (a: V, b: V) => boolean;

  /** Merge function (required when duplicateStrategy is "merge") */
  merge?: (existing: V, incoming: V, key: K) => V;

  /** Name for error messages */
  name?: string;
}

/**
 * A generic, type-safe registry for key-value pairs.
 *
 * Provides a consistent API for storing and retrieving entries with
 * configurable duplicate handling strategies.
 *
 * @example
 * ```typescript
 * // Simple registry with error on duplicates (default)
 * const typeRegistry = createGenericRegistry<string, TypeInfo>();
 *
 * // Registry that skips duplicates
 * const instanceRegistry = createGenericRegistry<string, Instance>({
 *   duplicateStrategy: "skip",
 *   valueEquals: (a, b) => a.id === b.id,
 * });
 *
 * // Registry that merges duplicates
 * const annotationRegistry = createGenericRegistry<string, string[]>({
 *   duplicateStrategy: "merge",
 *   merge: (existing, incoming) => [...existing, ...incoming],
 * });
 * ```
 */
export interface GenericRegistry<K, V> extends Iterable<[K, V]> {
  /** Register a new entry */
  set(key: K, value: V): void;

  /** Get an entry by key */
  get(key: K): V | undefined;

  /** Check if a key exists */
  has(key: K): boolean;

  /** Delete an entry */
  delete(key: K): boolean;

  /** Get all entries */
  entries(): IterableIterator<[K, V]>;

  /** Get all keys */
  keys(): IterableIterator<K>;

  /** Get all values */
  values(): IterableIterator<V>;

  /** Number of entries */
  readonly size: number;

  /** Clear all entries */
  clear(): void;

  /** Iterate with forEach */
  forEach(fn: (value: V, key: K, registry: GenericRegistry<K, V>) => void): void;

  /** Make registry iterable (for...of support) */
  [Symbol.iterator](): IterableIterator<[K, V]>;
}

class GenericRegistryImpl<K, V> implements GenericRegistry<K, V> {
  private store = new Map<K, V>();
  private options: Required<Pick<RegistryOptions<K, V>, "duplicateStrategy" | "name">> &
    Pick<RegistryOptions<K, V>, "valueEquals" | "merge">;

  constructor(options: RegistryOptions<K, V> = {}) {
    this.options = {
      duplicateStrategy: options.duplicateStrategy ?? "error",
      name: options.name ?? "Registry",
      valueEquals: options.valueEquals,
      merge: options.merge,
    };

    if (this.options.duplicateStrategy === "merge" && !this.options.merge) {
      throw new Error(
        `${this.options.name}: merge function is required when duplicateStrategy is "merge"`
      );
    }
  }

  set(key: K, value: V): void {
    const existing = this.store.get(key);

    if (existing !== undefined) {
      switch (this.options.duplicateStrategy) {
        case "error":
          throw new Error(`${this.options.name}: entry for key '${String(key)}' already exists`);

        case "skip":
          if (this.options.valueEquals) {
            if (this.options.valueEquals(existing, value)) return;
            throw new Error(
              `${this.options.name}: different value for key '${String(key)}' already exists`
            );
          }
          return;

        case "replace":
          this.store.set(key, value);
          return;

        case "merge":
          this.store.set(key, this.options.merge!(existing, value, key));
          return;
      }
    }

    this.store.set(key, value);
  }

  get(key: K): V | undefined {
    return this.store.get(key);
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  entries(): IterableIterator<[K, V]> {
    return this.store.entries();
  }

  keys(): IterableIterator<K> {
    return this.store.keys();
  }

  values(): IterableIterator<V> {
    return this.store.values();
  }

  get size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  forEach(fn: (value: V, key: K, registry: GenericRegistry<K, V>) => void): void {
    for (const [k, v] of this.store) {
      fn(v, k, this);
    }
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.store[Symbol.iterator]();
  }
}

/**
 * Create a new generic registry instance.
 *
 * @param options - Configuration options
 * @returns A new GenericRegistry instance
 *
 * @example
 * ```typescript
 * // Type-safe typeclass registry
 * interface TypeclassInfo {
 *   name: string;
 *   methods: string[];
 * }
 *
 * const typeclassRegistry = createGenericRegistry<string, TypeclassInfo>({
 *   name: "TypeclassRegistry",
 *   duplicateStrategy: "skip",
 *   valueEquals: (a, b) => a.name === b.name,
 * });
 *
 * typeclassRegistry.set("Show", { name: "Show", methods: ["show"] });
 * typeclassRegistry.set("Eq", { name: "Eq", methods: ["equals"] });
 *
 * const showInfo = typeclassRegistry.get("Show");
 * ```
 */
export function createGenericRegistry<K, V>(
  options?: RegistryOptions<K, V>
): GenericRegistry<K, V> {
  return new GenericRegistryImpl(options);
}

// ============================================================================
// Macro Registry Implementation
// ============================================================================

import {
  MacroDefinition,
  MacroRegistry,
  ExpressionMacro,
  AttributeMacro,
  DeriveMacro,
  TaggedTemplateMacroDef,
  TypeMacro,
  LabeledBlockMacro,
  type FolderOf,
  type LabelMacro,
  labelsOfMacro,
} from "./types.js";
import {
  packageFolderOfFile,
  packageNameOfFile,
  packageOfSpecifier,
  packageVersionIn,
} from "./package-identity.js";

type MacroKind = MacroDefinition["kind"];

const MACRO_KINDS: ReadonlySet<MacroKind> = new Set<MacroKind>([
  "expression",
  "attribute",
  "derive",
  "tagged-template",
  "type",
  "labeled-block",
]);

/** Identity key of a module-qualified macro: kind + module + export name. */
function moduleKey(kind: MacroKind, mod: string, exportName: string): string {
  return `${kind}\u0000${mod}::${exportName}`;
}

/** The names a non-labeled-block macro is found under: `name`, plus `exportName` if different. */
function namesOf(macro: MacroDefinition): string[] {
  return macro.exportName && macro.exportName !== macro.name
    ? [macro.name, macro.exportName]
    : [macro.name];
}

function addTo<T>(lists: Map<string, T[]>, key: string, value: T): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

function labelsOf(macro: LabeledBlockMacro): string[] {
  return Array.isArray(macro.label) ? [...macro.label] : [macro.label];
}

/** A labeled-block macro, or an attribute macro with trigger labels. */
function asLabelMacro(macro: MacroDefinition): LabelMacro | undefined {
  if (macro.kind === "labeled-block") return macro;
  if (macro.kind === "attribute" && macro.triggerLabels?.length) return macro;
  return undefined;
}

/**
 * The package that exports a label macro's labels: the package of its
 * `syntaxModule` (else of its `module`). Labels are exported by the syntax
 * module, and a reference resolved through the checker can only be traced to
 * a package (`packageNameOfFile`), so (package, label) is a label's identity.
 */
function labelPackageOf(macro: LabelMacro): string | undefined {
  const spec = macro.syntaxModule ?? macro.module;
  return spec ? packageOfSpecifier(spec) : undefined;
}

/** Identity key of a label: the package exporting it + the label. */
function labelKey(pkg: string, label: string): string {
  return `${pkg}::${label}`;
}

/** The package that a macro is one of: that of its `module`, or of a label's syntax module. */
function packageOfMacro(macro: MacroDefinition): string | undefined {
  const label = asLabelMacro(macro);
  return macro.module ? packageOfSpecifier(macro.module) : label && labelPackageOf(label);
}

function describeMacro(macro: MacroDefinition): string {
  return `module '${macro.module ?? asLabelMacro(macro)?.syntaxModule}'`;
}

/** Thrown by {@link MacroRegistry.register} for a macro whose definition has no `module` (TS9707). */
export class MissingMacroModuleError extends Error {
  override readonly name = "MissingMacroModuleError";

  constructor(
    /** The macro's name. */
    readonly macro: string
  ) {
    super(
      `The definition of '${macro}' has no \`module\`. Add the package that exports it, ` +
        `as in \`module: "my-macros"\``
    );
  }
}

/**
 * Macro registry.
 *
 * ## Identity (PEP-060 item 8)
 *
 * A macro is identified by **(kind, module, exportName ?? name)**. Two packages may register the same
 * name (@typesugar/validate's `assert<T>()` and @typesugar/testing's
 * `assert(cond)`): both stay registered, and the import the user wrote decides
 * which one expands — transformer-core resolves a call through the import's
 * declaring module ({@link getByModuleExport}), never by load order.
 *
 * A macro without a `module` is refused ({@link MissingMacroModuleError}): only its
 * name could say which import it belongs to.
 *
 * A label (a labeled-block macro's label, or an attribute macro's trigger
 * label) is identified by **(package of the macro's `syntaxModule`, label)**:
 * the syntax module exports each label under its own name, and a file brings
 * a label into scope by importing it (PEP-066 §6). Two packages may offer the
 * same label; the file's imports decide which one `foo:` means there
 * (`resolution-scope.ts` builds each file's label table). There is no
 * build-wide label → macro table.
 *
 * ## Re-registration and conflicts
 *
 * Registering a macro whose identity is already taken is idempotent when it is
 * the same definition — the same object, or a copy with the same kind, name,
 * module, exportName, labels and description (an ESM and a CJS build, or src
 * and dist, of one package). The first registration is kept. Any other
 * definition under a taken identity throws, naming both.
 *
 * ## Copies
 *
 * A project may have two versions of a macro package installed. The loader says
 * which folder a macro comes from ({@link loadFrom}), and each folder's macro is
 * kept. The import that the user wrote leads to one of the folders, which
 * {@link copyFor} asks for. Every other lookup gives the copy that was registered
 * first, which stands for its identity and says nothing of whose code to run.
 *
 * An import may lead to a folder that nothing was loaded from, though its macros are there: of two
 * folders with one version of a package, TypeScript reads only one, and not always the loader's.
 * So the loaded folder with the same version stands for it.
 *
 * A macro that is registered outside the loader, such as typesugar's own, is every folder's. What
 * the loader brings under its identity is left out: the transformer runs its own macros, whichever
 * `typesugar` a file imports, and another macro package may bring an older one.
 *
 * ## Bare-name lookups
 *
 * `getExpression(name)` and friends serve call sites that have only a name
 * (JSDoc tags, `@derive` arguments, decorator fallbacks). They return the
 * single macro of that name, or `undefined` when two or more modules provide
 * it, never whichever loaded first. {@link getCandidates} lists them all, for
 * callers that disambiguate by the file's imports.
 */
class MacroRegistryImpl implements MacroRegistry {
  /** Every registered macro, once, in registration order. */
  private macros: MacroDefinition[] = [];

  /** Per kind: name (and exportName alias) → every macro registered under it, in order. */
  private byName = new Map<MacroKind, Map<string, MacroDefinition[]>>();

  /** Identities: {@link moduleKey} → macro, one for each folder, in order. */
  private byModule = new Map<string, MacroDefinition[]>();

  /** Label identities: {@link labelKey} (package, label) → macro, one for each folder, in order. */
  private labelIdentities = new Map<string, LabelMacro[]>();

  /** The macros that the loader brought, with the package folder of each, where that is known. */
  private folders = new Map<MacroDefinition, string | undefined>();

  /** Package → its folders in {@link folders}. */
  private foldersOf = new Map<string, Set<string>>();

  /** Folder → the one that its macros were loaded for ({@link shareMacros}). */
  private sharedWith = new Map<string, string>();

  /** Set while the loader loads a package. */
  private folderNow: FolderOf | undefined;

  /** Label macros by exact `syntaxModule` specifier, for hosts that cannot resolve imports. */
  private bySyntaxModule = new Map<string, LabelMacro[]>();

  /**
   * Bumped whenever {@link getAll}'s contents change (a macro is added, or
   * {@link clear}), so callers can memoise an index derived from it without
   * copying it on every call (transformer-core `isMacroModuleSpecifier`).
   */
  version = 0;

  filesFoundFor: MacroRegistry["filesFoundFor"] = () => [];

  loadFrom<T>(folderOf: FolderOf, load: () => T): T {
    const outer = this.folderNow;
    this.folderNow = folderOf;
    try {
      return load();
    } finally {
      this.folderNow = outer;
    }
  }

  shareMacros(folder: string, loadedFor: string): void {
    this.sharedWith.set(folder, loadedFor);
  }

  loadedFolders(): ReadonlySet<string> {
    return new Set([...this.foldersOf.values()].flatMap((folders) => [...folders]));
  }

  copyFor<M extends MacroDefinition>(macro: M, files: Iterable<string>): M | undefined {
    if (macro.kind === "labeled-block") return macro;
    const folder = this.folderFor(packageOfSpecifier(macro.module), files);
    if (folder === undefined) return macro;
    const key = moduleKey(macro.kind, macro.module, macro.exportName ?? macro.name);
    return this.copyIn(this.byModule.get(key), folder) as M | undefined;
  }

  /**
   * The folder of `pkg` that `files` lead to: the first that is loaded, else the first. Undefined when
   * no file is one of the package's, or the loader brought no macro of it.
   */
  private folderFor(pkg: string, files: Iterable<string>): string | undefined {
    if (!this.foldersOf.has(pkg)) return undefined;
    let first: string | undefined;
    for (const file of files) {
      const folder = packageNameOfFile(file) === pkg ? packageFolderOfFile(file) : undefined;
      if (folder === undefined) continue;
      const loaded = this.loadedFolderFor(pkg, folder);
      if (loaded !== undefined) return loaded;
      first ??= folder;
    }
    return first;
  }

  /** The folder that the macros of `pkg` in `folder` were loaded from: itself, or one that stands for it. */
  private loadedFolderFor(pkg: string, folder: string): string | undefined {
    const loaded = this.foldersOf.get(pkg);
    if (!loaded || loaded.has(folder)) return loaded && folder;
    const shared = this.sharedWith.get(folder);
    if (shared !== undefined && loaded.has(shared)) return shared;
    const version = packageVersionIn(folder);
    return version === undefined
      ? undefined
      : [...loaded].find((other) => packageVersionIn(other) === version);
  }

  private copyIn<M extends MacroDefinition>(
    copies: readonly M[] | undefined,
    folder: string | undefined
  ): M | undefined {
    return copies?.find((copy) => this.isFrom(copy, folder));
  }

  /** Is `macro` the one that `folder` has? One without a folder is every folder's. */
  private isFrom(macro: MacroDefinition, folder: string | undefined): boolean {
    const own = this.folders.get(macro);
    return own === folder || own === undefined || folder === undefined;
  }

  /**
   * Whether `existing` keeps its identity when `incoming` is registered under it, without a
   * conflict: they are the same, or the loader brings `incoming` and didn't bring `existing`.
   */
  private stands(existing: MacroDefinition, incoming: MacroDefinition): boolean {
    const isOutsideLoader = this.folderNow !== undefined && !this.folders.has(existing);
    return isOutsideLoader || this.isSameMacro(existing, incoming);
  }

  /**
   * Whether `incoming` is the same definition as `existing`, which already
   * holds its identity: the same object, or a copy of it (an ESM/CJS or
   * src/dist duplicate of one package re-registering on load).
   */
  private isSameMacro(existing: MacroDefinition, incoming: MacroDefinition): boolean {
    if (existing === incoming) return true;
    const fingerprint = (m: MacroDefinition) =>
      JSON.stringify([
        m.kind,
        m.name,
        m.module ?? null,
        m.exportName ?? null,
        m.kind === "labeled-block" ? labelsOf(m) : null,
        m.kind === "attribute" ? (m.triggerLabels ?? null) : null,
        "syntaxModule" in m ? (m.syntaxModule ?? null) : null,
        m.description ?? null,
      ]);
    return fingerprint(existing) === fingerprint(incoming);
  }

  private conflict(what: string, existing: MacroDefinition, incoming: MacroDefinition): Error {
    return new Error(
      `${what} is already registered by a different definition ` +
        `(existing: ${describeMacro(existing)}, incoming: ${describeMacro(incoming)}). ` +
        `Two definitions cannot share one identity: macros from different modules coexist, ` +
        `so give each its own \`module\`, or rename one. If both are copies of the ` +
        `same package (two installed versions, or a stale dist), deduplicate or rebuild it.`
    );
  }

  private index(kind: MacroKind, name: string, macro: MacroDefinition): void {
    let names = this.byName.get(kind);
    if (!names) this.byName.set(kind, (names = new Map()));
    const list = names.get(name);
    if (!list) names.set(name, [macro]);
    else if (!list.includes(macro)) list.push(macro);
  }

  register(macro: MacroDefinition): void {
    if (!MACRO_KINDS.has(macro.kind)) {
      throw new Error(`Unknown macro kind: ${(macro as MacroDefinition).kind}`);
    }
    const origin = packageOfMacro(macro);
    // One that a package passes on to another keeps the folder that it came from.
    const folder = this.folders.get(macro) ?? (origin && this.folderNow?.(origin));
    // The type asks for one, but a definition may come from JavaScript.
    if (macro.kind !== "labeled-block" && !macro.module) {
      throw new MissingMacroModuleError(macro.name);
    }

    if (macro.kind === "labeled-block") {
      if (!macro.expand && !macro.expandExpression) {
        throw new Error(
          `Labeled block macro '${macro.name}' defines neither \`expand\` nor \`expandExpression\``
        );
      }
      if (macro.expandExpression && macro.statement === "switch") {
        throw new Error(
          `Labeled block macro '${macro.name}' defines \`expandExpression\`, which works only for ` +
            `labels on a block, not \`statement: "switch"\``
        );
      }
    }

    // Label identities (package of the syntax module, label), for both kinds
    // that have labels. Checked before anything is recorded, so a conflict
    // leaves the registry unchanged.
    const labelMacro = asLabelMacro(macro);
    let labelKeys: string[] = [];
    if (labelMacro) {
      const pkg = labelPackageOf(labelMacro);
      if (!pkg) {
        throw new Error(
          `Label macro '${macro.name}' offers the labels ${labelsOfMacro(labelMacro)
            .map((l) => `'${l}'`)
            .join(", ")} but declares no \`syntaxModule\`. A file brings a label into ` +
            `scope by importing it from the syntax module that exports it (PEP-066 §6), so ` +
            `the macro needs one.`
        );
      }
      labelKeys = labelsOfMacro(labelMacro).map((label) => labelKey(pkg, label));
      for (const key of labelKeys) {
        const existing = this.copyIn(this.labelIdentities.get(key), folder);
        if (existing && !this.stands(existing, macro)) {
          throw this.conflict(
            `Label '${key.slice(pkg.length + 2)}' of package '${pkg}'`,
            existing,
            macro
          );
        }
      }
    }

    if (macro.kind === "labeled-block") {
      const fresh = labelKeys.filter((key) => !this.copyIn(this.labelIdentities.get(key), folder));
      if (fresh.length === 0) return;
      this.noteFolder(macro, origin, folder);
      const added = labelsOf(macro).filter((_, i) => !this.labelIdentities.has(labelKeys[i]));
      for (const key of fresh) addTo(this.labelIdentities, key, macro);
      this.version++;
      if (added.length === 0) return;
      for (const label of added) this.index("labeled-block", label, macro);
      // Some labels were already held by this same macro (it gained labels
      // since it was registered): it is already in `macros` and indexed by
      // its syntax module — only the new labels needed adding.
      if (fresh.length < labelKeys.length) return;
    } else {
      const kindLabel = `${macro.kind[0].toUpperCase()}${macro.kind.slice(1)} macro`;
      const key = moduleKey(macro.kind, macro.module, macro.exportName ?? macro.name);
      const existing = this.copyIn(this.byModule.get(key), folder);
      if (existing) {
        if (this.stands(existing, macro)) return;
        throw this.conflict(
          `${kindLabel} '${macro.exportName ?? macro.name}' of module '${macro.module}'`,
          existing,
          macro
        );
      }
      this.noteFolder(macro, origin, folder);
      const isCopy = this.byModule.has(key);
      addTo(this.byModule, key, macro);
      if (labelMacro) for (const key of labelKeys) addTo(this.labelIdentities, key, labelMacro);
      this.version++;
      if (isCopy) return;
      for (const name of namesOf(macro)) this.index(macro.kind, name, macro);
    }

    this.macros.push(macro);

    // The exact syntax-module specifier, for hosts that cannot resolve the
    // import to the module's exports (in-memory/playground hosts).
    if (labelMacro?.syntaxModule) {
      const list = this.bySyntaxModule.get(labelMacro.syntaxModule);
      if (list) list.push(labelMacro);
      else this.bySyntaxModule.set(labelMacro.syntaxModule, [labelMacro]);
    }
  }

  private noteFolder(
    macro: MacroDefinition,
    pkg: string | undefined,
    folder: string | undefined
  ): void {
    if (!this.folderNow) return;
    this.folders.set(macro, folder);
    if (pkg === undefined || folder === undefined) return;
    const folders = this.foldersOf.get(pkg);
    if (folders) folders.add(folder);
    else this.foldersOf.set(pkg, new Set([folder]));
  }

  getCandidates(name: string, kind: MacroKind): readonly MacroDefinition[] {
    return [...(this.byName.get(kind)?.get(name) ?? [])];
  }

  hasKind(kind: MacroKind): boolean {
    return (this.byName.get(kind)?.size ?? 0) > 0;
  }

  /** The bare-name rule: the sole provider, or none (ambiguous). */
  private byBareName(name: string, kind: MacroKind): MacroDefinition | undefined {
    const candidates = this.byName.get(kind)?.get(name);
    return candidates?.length === 1 ? candidates[0] : undefined;
  }

  getExpression(name: string): ExpressionMacro | undefined {
    return this.byBareName(name, "expression") as ExpressionMacro | undefined;
  }

  getAttribute(name: string): AttributeMacro | undefined {
    return this.byBareName(name, "attribute") as AttributeMacro | undefined;
  }

  getDerive(name: string): DeriveMacro | undefined {
    return this.byBareName(name, "derive") as DeriveMacro | undefined;
  }

  getTaggedTemplate(name: string): TaggedTemplateMacroDef | undefined {
    return this.byBareName(name, "tagged-template") as TaggedTemplateMacroDef | undefined;
  }

  getType(name: string): TypeMacro | undefined {
    return this.byBareName(name, "type") as TypeMacro | undefined;
  }

  getLabelMacro(
    pkg: string,
    exportName: string,
    files: Iterable<string> = []
  ): LabelMacro | undefined {
    const copies = this.labelIdentities.get(labelKey(pkg, exportName));
    if (!copies) return undefined;
    // The macro may be in another package than the syntax module that exports the label.
    return this.copyIn(copies, this.folderFor(packageOfMacro(copies[0]) ?? pkg, files));
  }

  getLabelMacrosForSyntaxModule(specifier: string): readonly LabelMacro[] {
    return this.bySyntaxModule.get(specifier) ?? [];
  }

  findLabelMacros(label: string): readonly LabelMacro[] {
    const out: LabelMacro[] = [];
    for (const macro of this.macros) {
      const labelMacro = asLabelMacro(macro);
      if (labelMacro && labelsOfMacro(labelMacro).includes(label)) out.push(labelMacro);
    }
    return out;
  }

  /**
   * Look up a macro by its identity: source module and export name (and,
   * optionally, kind). Without `kind`, returns the first kind registered
   * under that module and export name.
   */
  getByModuleExport(
    mod: string,
    exportName: string,
    kind?: MacroKind
  ): MacroDefinition | undefined {
    if (kind) return this.byModule.get(moduleKey(kind, mod, exportName))?.[0];
    for (const k of MACRO_KINDS) {
      const macro = this.byModule.get(moduleKey(k, mod, exportName))?.[0];
      if (macro) return macro;
    }
    return undefined;
  }

  getAll(): MacroDefinition[] {
    return [...this.macros];
  }

  /** Clear all registered macros (useful for testing) */
  clear(): void {
    this.macros = [];
    this.byName.clear();
    this.byModule.clear();
    this.labelIdentities.clear();
    this.folders.clear();
    this.foldersOf.clear();
    this.sharedWith.clear();
    this.bySyntaxModule.clear();
    this.version++;
  }
}

/**
 * Global macro registry singleton.
 *
 * Stored on globalThis so that ESM and CJS copies of @typesugar/core share the
 * same instance. Without this, the macro-loader (which uses createRequire /
 * CJS) writes to a different MacroRegistryImpl than the transformer (ESM),
 * causing macros from @typesugar/std, @typesugar/contracts etc. to silently
 * fail to register.
 */
const GLOBAL_REGISTRY_KEY = "__typesugar_globalRegistry__";
export const globalRegistry: MacroRegistry =
  (globalThis as any)[GLOBAL_REGISTRY_KEY] ??
  ((globalThis as any)[GLOBAL_REGISTRY_KEY] = new MacroRegistryImpl());

/** Create a new isolated registry (for testing or scoped usage) */
export function createRegistry(): MacroRegistry {
  return new MacroRegistryImpl();
}

// ============================================================================
// Macro Definition Helpers
// ============================================================================

/**
 * Define an expression macro with type inference
 */
export function defineExpressionMacro(definition: Omit<ExpressionMacro, "kind">): ExpressionMacro {
  return {
    ...definition,
    kind: "expression",
  };
}

/**
 * Define an attribute macro with type inference
 */
export function defineAttributeMacro(definition: Omit<AttributeMacro, "kind">): AttributeMacro {
  return {
    ...definition,
    kind: "attribute",
  };
}

/**
 * Define a derive macro with type inference
 */
export function defineDeriveMacro(definition: Omit<DeriveMacro, "kind">): DeriveMacro {
  return {
    ...definition,
    kind: "derive",
  };
}

/**
 * Define a tagged template macro with type inference
 */
export function defineTaggedTemplateMacro(
  definition: Omit<TaggedTemplateMacroDef, "kind">
): TaggedTemplateMacroDef {
  return {
    ...definition,
    kind: "tagged-template",
  };
}

/**
 * Define a type macro with type inference
 */
export function defineTypeMacro(definition: Omit<TypeMacro, "kind">): TypeMacro {
  return {
    ...definition,
    kind: "type",
  };
}

/**
 * Define a labeled block macro with type inference
 */
export function defineLabeledBlockMacro(
  definition: Omit<LabeledBlockMacro, "kind">
): LabeledBlockMacro {
  return {
    ...definition,
    kind: "labeled-block",
  };
}

/**
 * Register multiple macros at once
 */
export function registerMacros(registry: MacroRegistry, ...macros: MacroDefinition[]): void {
  for (const macro of macros) {
    registry.register(macro);
  }
}

// ============================================================================
// Standalone extension calls (Scala 3-style concrete type enrichment)
// ============================================================================
//
// There is no registry of extension methods: which extension a call uses is
// decided per file, from the functions it imports and its own `@extension`
// declarations (PEP-060 D2; @typesugar/macros' extension-imports.ts).

import type { StandaloneExtensionInfo } from "./types.js";
import * as ts from "typescript";

/**
 * Build the AST for a standalone extension method call.
 *
 * Given `extend(receiver).method(args)` and a resolved StandaloneExtensionInfo,
 * generates either:
 *   - `Qualifier.method(receiver, args)` (if qualifier is set)
 *   - `method(receiver, args)` (if no qualifier — bare function)
 */
export function buildStandaloneExtensionCall(
  factory: ts.NodeFactory,
  ext: StandaloneExtensionInfo,
  receiver: ts.Expression,
  extraArgs: readonly ts.Expression[]
): ts.CallExpression {
  let callee: ts.Expression;
  if (ext.qualifier) {
    callee = factory.createPropertyAccessExpression(
      factory.createIdentifier(ext.qualifier),
      ext.methodName
    );
  } else {
    callee = factory.createIdentifier(ext.methodName);
  }

  return factory.createCallExpression(callee, undefined, [receiver, ...extraArgs]);
}
