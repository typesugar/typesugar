/**
 * Diagnostics System for typesugar
 *
 * Provides Rust/Elm-quality error messages with:
 * - Structured error codes in TS custom range (9001-9999)
 * - Rich diagnostics with multiple labeled spans
 * - Machine-applicable code suggestions
 * - Builder API for macro authors
 *
 * @example
 * ```typescript
 * ctx.diagnostic(TS9001)
 *   .at(callExpr)
 *   .withArgs({ typeclass: "Eq", type: "Point" })
 *   .label(fieldNode, "this field has type `Color`")
 *   .note("Eq<Color> is required because Point has a `color: Color` field")
 *   .help("Add @derive(Eq) to Color")
 *   .suggestion(fieldNode, "add-derive-eq", "@derive(Eq)\ninterface Color {")
 *   .emit();
 * ```
 */

import type * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { diagnosticDataFromRich, type DiagnosticFix } from "./diagnostic-data.js";

// ============================================================================
// Diagnostic Categories
// ============================================================================

export enum DiagnosticCategory {
  TypeclassResolution = "typeclass",
  MacroSyntax = "syntax",
  MacroExpansion = "expansion",
  DeriveFailed = "derive",
  ImportResolution = "import",
  Comptime = "comptime",
  Configuration = "config",
  HKT = "hkt",
  Extension = "extension",
  Operator = "operator",
  Contract = "contract",
  OptOut = "opt-out",
  Internal = "internal",
}

// ============================================================================
// Diagnostic Descriptor (Error Catalog Entry)
// ============================================================================

export interface DiagnosticDescriptor {
  /** Unique error code in range 9001-9999 */
  readonly code: number;

  /**
   * Default severity (can be overridden per-emit). A `warning` means that the
   * user should change something. `info` asks for no change: `typesugar expand`
   * prints it and the editor shows it as a hint; a build, a check, a run and a
   * bundler leave it out.
   */
  readonly severity: "error" | "warning" | "info";

  /** Category for filtering and grouping */
  readonly category: DiagnosticCategory;

  /** Message template with {placeholders} for interpolation */
  readonly messageTemplate: string;

  /** Long-form explanation for docs and --explain */
  readonly explanation: string;

  /** URL to documentation page */
  readonly seeAlso?: string;
}

// ============================================================================
// Rich Diagnostic Types
// ============================================================================

/**
 * A labeled span pointing at specific code with a message.
 * Used for secondary annotations like Rust's "defined here" notes.
 */
export interface LabeledSpan {
  /** The node to point at */
  node: ts.Node;
  /** Message to display at this span */
  message: string;
  /** Whether this is the primary span (default: false) */
  primary?: boolean;
}

/**
 * A machine-applicable code suggestion (fix).
 * The IDE can apply this automatically.
 */
export interface CodeSuggestion {
  /** Unique identifier for this suggestion type */
  id: string;
  /** Human-readable description of the fix */
  description: string;
  /** The node to replace */
  node: ts.Node;
  /** The replacement text */
  replacement: string;
  /** Whether this is the preferred/default fix */
  isPreferred?: boolean;
}

/**
 * Rich diagnostic with multiple spans, notes, help, and suggestions.
 * This is the structured form that renders to CLI/IDE/ESLint output.
 */
export interface RichDiagnostic {
  /** The error code from the catalog */
  code: number;

  /** Severity level */
  severity: "error" | "warning" | "info";

  /** Category for filtering */
  category: DiagnosticCategory;

  /** Primary message (with placeholders interpolated) */
  message: string;

  /** The primary span (main error location) */
  primarySpan?: {
    node: ts.Node;
    sourceFile: ts.SourceFile;
  };

  /** Secondary labeled spans (additional context) */
  labels: LabeledSpan[];

  /** Additional notes (not attached to spans) */
  notes: string[];

  /** Help text (actionable suggestion in prose); see {@link helpLines} */
  help?: string;

  /** Machine-applicable code suggestions */
  suggestions: CodeSuggestion[];

  /** Fixes as text edits (diagnostic-data.ts), set by {@link DiagnosticBuilder.fix} */
  fixes?: DiagnosticFix[];

  /** Long-form explanation from the catalog */
  explanation?: string;

  /** URL to documentation */
  seeAlso?: string;
}

// ============================================================================
// Diagnostic Builder
// ============================================================================

/**
 * Fluent builder for constructing rich diagnostics.
 *
 * @example
 * ```typescript
 * new DiagnosticBuilder(TS9001, sourceFile, emitter)
 *   .at(callExpr)
 *   .withArgs({ typeclass: "Eq", type: "Point" })
 *   .label(fieldNode, "this field has type `Color`")
 *   .note("Eq<Color> is required for all fields")
 *   .help("Add @derive(Eq) to Color")
 *   .emit();
 * ```
 */
export class DiagnosticBuilder {
  private diagnostic: RichDiagnostic;
  private args: Record<string, string> = {};

  constructor(
    private readonly descriptor: DiagnosticDescriptor,
    private readonly sourceFile: ts.SourceFile,
    private readonly emitter: (diagnostic: RichDiagnostic) => void
  ) {
    this.diagnostic = {
      code: descriptor.code,
      severity: descriptor.severity,
      category: descriptor.category,
      message: descriptor.messageTemplate,
      labels: [],
      notes: [],
      suggestions: [],
      explanation: descriptor.explanation,
      seeAlso: descriptor.seeAlso,
    };
  }

  /**
   * Set the primary span for this diagnostic.
   */
  at(node: ts.Node): this {
    this.diagnostic.primarySpan = { node, sourceFile: this.sourceFile };
    return this;
  }

  /**
   * Provide arguments for message template interpolation.
   */
  withArgs(args: Record<string, string | number | undefined>): this {
    for (const [key, value] of Object.entries(args)) {
      if (value !== undefined) {
        this.args[key] = String(value);
      }
    }
    return this;
  }

  /**
   * Add a secondary labeled span.
   */
  label(node: ts.Node, message: string): this {
    this.diagnostic.labels.push({ node, message, primary: false });
    return this;
  }

  /**
   * Add a note (not attached to a specific span).
   */
  note(message: string): this {
    this.diagnostic.notes.push(message);
    return this;
  }

  /**
   * Set the help text (actionable suggestion in prose): one line for each of
   * several ways out.
   */
  help(...messages: string[]): this {
    this.diagnostic.help = messages.join("\n");
    return this;
  }

  /**
   * Add a machine-applicable code suggestion.
   */
  suggestion(
    node: ts.Node,
    id: string,
    replacement: string,
    description?: string,
    isPreferred?: boolean
  ): this {
    this.diagnostic.suggestions.push({
      id,
      description: description ?? `Apply fix: ${id}`,
      node,
      replacement,
      isPreferred,
    });
    return this;
  }

  /** Add a fix as text edits; `undefined` (nothing to offer here) is ignored. */
  fix(fix: DiagnosticFix | undefined): this {
    if (fix) (this.diagnostic.fixes ??= []).push(fix);
    return this;
  }

  /** Override the descriptor's severity for this diagnostic. */
  severity(severity: RichDiagnostic["severity"]): this {
    this.diagnostic.severity = severity;
    return this;
  }

  /**
   * Interpolate a catalog template with provided arguments.
   */
  private interpolate(template: string): string {
    // Single pass with a replacer FUNCTION: values are inserted literally (no
    // `$&`/`$$` replacement patterns) and never re-scanned for placeholders
    // (deep review core #46). Unknown placeholders are left as written.
    return template.replace(/\{(\w+)\}/g, (m, key: string) =>
      Object.prototype.hasOwnProperty.call(this.args, key) ? this.args[key] : m
    );
  }

  /**
   * Emit the diagnostic via the registered emitter.
   */
  emit(): void {
    this.diagnostic.message = this.interpolate(this.descriptor.messageTemplate);
    // A package's own descriptor may have no explanation.
    if (this.diagnostic.explanation !== undefined) {
      this.diagnostic.explanation = this.interpolate(this.diagnostic.explanation);
    }
    this.emitter(this.diagnostic);
  }
}

// ============================================================================
// Error Catalog: Typeclass Resolution (9001-9099)
// ============================================================================

export const TS9001: DiagnosticDescriptor = {
  code: 9001,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "No instance found for `{typeclass}<{type}>`",
  explanation: `The typeclass system could not find or auto-derive an instance.

Possible causes:
1. The type has no @derive, @impl or derived<...>() instance for this
   typeclass in scope (declared in this file or in a module it imports)
2. There is a value for it without an \`@impl\` tag, which nothing uses by itself.
   A note names it
3. There is an instance for the container, but none for what is in it:
   \`Eq<Set<Money>>\` uses \`eqSet\`, which needs an \`Eq<Money>\`. The notes show the way
4. There is an instance only for a union that the type is a part of:
   \`Eq<string | number>\` isn't an \`Eq<string>\`
5. There is one in a module that this file doesn't import. The help has the import
6. The type is a type parameter of the function around the call, so only the caller
   has the instance. The help has the parameter to add
7. Auto-derivation failed (e.g., a field lacks a required instance)
8. The type is opaque or from a library without typeclass support

Solutions:
- Add @derive({typeclass}) to the type definition
- Write the instance by hand, with a tag:
  /** @impl */ const eqMoney: Eq<Money> = { ... };
- For a type you don't own (from a library), declare its instance once in a
  module of your own and import that module: by hand with @impl, or derived with
  export const x = derived<Typeclass<Type>>();
- Check that all fields have the required instances`,
  seeAlso: "https://typesugar.org/errors/TS9001",
};

export const TS9002: DiagnosticDescriptor = {
  code: 9002,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "@impl must annotate a const or function declaration",
  explanation: `@impl registers a typeclass instance.

Correct (a JSDoc tag on a const, or on a function that makes an instance from others):
  /** @impl */
  const showPoint: Show<Point> = { show: (p) => \`(\${p.x}, \${p.y})\` };

  /** @impl */
  function showBox<A>(S: Show<A>): Show<Box<A>> { ... }

Incorrect:
  /** @impl Show<Point> */  // ✗ Not a const or a function
  class ShowPoint { ... }`,
  seeAlso: "https://typesugar.org/errors/TS9002",
};

export const TS9003: DiagnosticDescriptor = {
  code: 9003,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "@impl requires explicit type annotation (e.g., Typeclass<Type>)",
  explanation: `The @impl macro needs to know both the typeclass and the type.

Correct (a JSDoc tag on a const; decorators are not valid on a const in TypeScript):
  /** @impl Show<Point> */
  const showPoint: Show<Point> = { ... };

The JSDoc comment specifies the typeclass and type directly.

Incorrect:
  /** @impl */
  const showPoint = { ... };  // Missing type in JSDoc or annotation`,
  seeAlso: "https://typesugar.org/errors/TS9003",
};

export const TS9004: DiagnosticDescriptor = {
  code: 9004,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "@impl type must be a generic type reference (e.g., Show<Point>)",
  explanation: `The @impl JSDoc tag or type annotation must reference a registered typeclass with a type argument.

Correct forms:
  /** @impl Show<Point> */   — typeclass Show, for type Point
  /** @impl Eq<User> */      — typeclass Eq, for type User
  /** @impl Ord<Date> */     — typeclass Ord, for type Date

Incorrect:
  /** @impl Point */         — not a typeclass reference
  /** @impl Show */          — missing the type argument`,
  seeAlso: "https://typesugar.org/errors/TS9004",
};

export const TS9005: DiagnosticDescriptor = {
  code: 9005,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "summon requires a type argument: summon<Typeclass<Type>>()",
  explanation: `summon<T>() resolves a typeclass instance at compile time.

Correct:
  summon<Show<Point>>()   — resolves Show instance for Point
  summon<Eq<User>>()      — resolves Eq instance for User

Incorrect:
  summon()               — missing type argument
  summon<Point>()        — Point is not a typeclass`,
  seeAlso: "https://typesugar.org/errors/TS9005",
};

export const TS9006: DiagnosticDescriptor = {
  code: 9006,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Duplicate instance {typeclass}<{type}> registered",
  explanation: `Two or more instances of {typeclass}<{type}> have been registered.

This creates ambiguity in instance resolution. The transformer will use
the first registered instance, but this may not be the intended behavior.

To fix:
1. Remove duplicate @impl declarations
2. Or use explicit instance selection with summon()`,
  seeAlso: "https://typesugar.org/errors/TS9006",
};

export const TS9007: DiagnosticDescriptor = {
  code: 9007,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "summon type argument '{typeArg}' is not a registered typeclass",
  explanation: `summon<T>() expects T to be a typeclass name that was registered with @typeclass.

Common typeclasses: Show, Eq, Ord, Clone, Hash, Default, Json

If you're using a custom typeclass, tag it with @typeclass:
  /** @typeclass */
  interface MyTypeclass<A> { ... }`,
  seeAlso: "https://typesugar.org/errors/TS9007",
};

export const TS9008: DiagnosticDescriptor = {
  code: 9008,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "summon type argument must be a type reference like Show<Point>",
  explanation: `summon<T>() expects T to be a typeclass applied to a type.

Correct:
  summon<Show<Point>>()
  summon<Eq<User>>()

Incorrect:
  summon<Point>()       // Point is not a typeclass
  summon<Show>()        // Missing the type argument
  summon<string>()      // Primitive, not a typeclass`,
  seeAlso: "https://typesugar.org/errors/TS9008",
};

// remove-in 2.0.0: TS9009, and the derivation in place by `summon` and `implicit()` that it warns about
export const TS9009: DiagnosticDescriptor = {
  code: 9009,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "No instance for `{typeclass}<{type}>` in scope; derived one here",
  explanation: `\`summon<{typeclass}<{type}>>()\` (or an \`= implicit()\` parameter) found no
instance for {type} in scope, so it derived one from the type's structure,
right here. Each such call site gets its own copy of the instance, and
nothing else in the program can find it.

This fallback is deprecated: a later release makes \`summon\` and
\`implicit()\` find instances only, and this call will then fail with TS9001.

Declare the instance once instead, in a module of your own, and import that
module where the instance is used:

  \`export const cloneFeature = derived<Clone<Feature>>();\`   // instances.ts

\`derived<TC<T>>()\` emits the same code that \`@derive(TC)\` generates, and the
const it initializes is an instance that \`summon\`, \`= implicit()\` and method
syntax find in every file that imports the module. For a type you own,
\`@derive(TC)\` on its declaration does the same.

When the warning points at a summon that initializes a top-level const
(\`export const cloneFeature = summon<Clone<Feature>>()\`), that const is
already the declaration: write \`derived<Clone<Feature>>()\` there instead.`,
  seeAlso: "https://typesugar.org/errors/TS9009",
};

export const TS9010: DiagnosticDescriptor = {
  code: 9010,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "derived<{typeclass}<{type}>>() must initialize a top-level const",
  explanation: `\`derived<TC<T>>()\` declares an instance: the const it initializes is the
instance that \`summon\`, \`= implicit()\` and method syntax find. So it must be
the whole initializer of a \`const\` at the top level of a module:

  \`export const cloneFeature = derived<Clone<Feature>>();\`
  \`export const cloneFeature: Clone<Feature> = derived();\`   // the same, typed by the annotation

Anywhere else (inside a function, an array or an object, or as a \`let\` or
\`var\`) there would be no declaration for other code to find, and each
evaluation would build a new copy. To get an instance as a value, summon it.`,
  seeAlso: "https://typesugar.org/errors/TS9010",
};

export const TS9011: DiagnosticDescriptor = {
  code: 9011,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate:
    "derived<{typeclass}<{type}>>(): instances for generic types are not supported yet",
  explanation: `The type argument names a type parameter, so there is no concrete type to
derive the instance for. typesugar has no generic instances yet (one
\`Clone<Feature<G>>\` for every \`G\`), so \`derived<...>()\` takes a concrete type:

  \`export const cloneFeature = derived<Clone<Feature>>();\`               // Feature's defaults
  \`export const clonePointFeature = derived<Clone<Feature<Point>>>();\`   // one instantiation

Declare one instance per concrete type you need, or write the generic
function by hand and pass its instances explicitly.`,
  seeAlso: "https://typesugar.org/errors/TS9011",
};

export const TS9012: DiagnosticDescriptor = {
  code: 9012,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "This @impl tag can't work: {reason}",
  explanation: `An \`@impl\` tag makes a constant or a function an instance. Which instance it is
comes from the type beside it:

  /** @impl */ export const eqMoney: Eq<Money> = { ... };
  /** @impl */ export function eqSet<A>(E: Eq<A>): Eq<Set<A>> { ... }

The tag may name the instance as well, and must then name the same one. Without a
type beside it, a bare tag says nothing, so either write the type, or name the
instance in the tag: \`/** @impl Eq<Money> */\`.

The two are compared as types. Another spelling of one type agrees with it:
\`Eq<Array<number>>\` and \`Eq<number[]>\`, or an alias and what it stands for. A tag may
also name a typeclass that the constant's own extends, such as \`Eq<Money>\` above an
\`Ord<Money>\`: the constant is then an instance of \`Eq\` only.

typesugar calls a tagged function where it needs that instance, and passes it the
instances for its parameters. So the function has to meet these rules:

- Its return type is written, and is a typeclass applied to a type, or to several
- Each parameter is a typeclass applied to one of the function's own type
  parameters, and to nothing else, such as \`E: Eq<A>\`. Nothing else can be filled in. A typeclass has
  a \`@typeclass\` tag, unless it is the one that the function returns
- Each type parameter is in the return type. If the typeclass is applied to several
  types, it is in the first. In
  \`eqBox<A, B>(E: Eq<B>): Eq<Box<A>>\` nothing says what \`B\` is
- The return type is for a named type, an array or a tuple, or for a type parameter
  with a bound, \`S extends ZodType\`. \`Eq<A>\` would fit every type, as would a bound
  like \`{}\`, and \`Eq<{ v: A }>\` has no name to find it by. Nor has the \`A | null\` in
  \`Eq<Pair<A, A | null>>\`: give it one, as in \`type Maybe<A> = A | null\`
- It isn't for a union with \`null\` or \`undefined\`, which TypeScript merges with that
  of an optional field
- The constraint of a type parameter is another one (\`B extends A\`), or has none in it

A function that can't meet them needs no tag: call it by hand, and tag the constant
that holds the result.`,
  seeAlso: "https://typesugar.org/errors/TS9012",
};

export const TS9013: DiagnosticDescriptor = {
  code: 9013,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate:
    "removeComments drops the @impl tags of {count} from the .d.ts files, {first} first",
  explanation: `The compiler option \`removeComments\` also removes the comments of the \`.d.ts\`
files, and with them the \`@impl\` tags. A project that installs the package then
doesn't find its instances.

Turn \`removeComments\` off in the tsconfig that builds the package. A bundler or a
minifier can still remove the comments from the JavaScript.`,
  seeAlso: "https://typesugar.org/errors/TS9013",
};

export const TS9014: DiagnosticDescriptor = {
  code: 9014,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "This call has `{said}` where `{instance}` has `{has}`",
  explanation: `The function takes an instance of a typeclass that is applied to several types,
such as \`GraphLike<G, N, E>\`. The first type of the call has an instance, and one of the
arguments, or the place that the result goes to, is of another type than that instance has:

  has(links, "one") // the nodes of \`links\` are numbers

Use the instance's type. If you meant another instance, pass that
by hand, in the place of its parameter.`,
  seeAlso: "https://typesugar.org/errors/TS9014",
};

export const TS9015: DiagnosticDescriptor = {
  code: 9015,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate:
    "The type of this call has `unknown` in it, as typesugar couldn't pass `{instance}` before TypeScript checked it",
  explanation: `Where only an instance says what a call gives, typesugar writes the instance into
the call before TypeScript checks it. It couldn't do that here. The call gets the
instance when it runs, but its type has \`unknown\` in it. The usual reasons are:

- Another variable has the instance's name where the call is
- The instance is a default export
- The call has a spread argument, or its function isn't called by a name
- A macro made the call
- The types of the call kept changing, because it depends on others that also need
  an instance
- ts-patch or ts-jest made the program: they check the text as it is written

Pass the instance by hand. If another variable has its name there, rename one of
the two.`,
  seeAlso: "https://typesugar.org/errors/TS9015",
};

export const TS9016: DiagnosticDescriptor = {
  code: 9016,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "No call can fill in `{name}`, so its default `implicit()` throws",
  explanation: `typesugar fills in a parameter whose default is \`implicit()\` and nothing else,
at each call that leaves it out. Where a call can't see such a parameter, \`implicit()\`
runs, and that only throws. This is so for a default that

- is part of a destructured parameter: \`{ S = implicit() }: { S?: Show<A> }\`
- does more: \`S: Show<A> = given ?? implicit()\`
- only the implementation of an overloaded function has
- the type of the function doesn't show: \`const f: (a: A) => string = (a, S = implicit()) => …\`

Make it a parameter of its own with \`= implicit()\`. In an overload or a function
type, write \`S?: Implicit<Show<A>>\`. A caller can still pass another instance by hand.`,
  seeAlso: "https://typesugar.org/errors/TS9016",
};

export const TS9017: DiagnosticDescriptor = {
  code: 9017,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "{value} is passed for `{name}`, and its default `implicit()` then throws",
  explanation: `typesugar fills in a parameter with \`= implicit()\` only at a call that leaves it
out. For an argument that is \`undefined\`, JavaScript runs the default, which throws.

Leave the argument out to get the instance that is in scope. For a value that may be
\`undefined\`, which is a warning, decide first what to do without one:

  given ? show(user, given) : show(user)`,
  seeAlso: "https://typesugar.org/errors/TS9017",
};

export const TS9018: DiagnosticDescriptor = {
  code: 9018,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "`{function}` loses its instance `{name}` here. A call of it would throw",
  explanation: `typesugar fills in a parameter with \`= implicit()\` at each call of the function.
Here the function goes into a place whose type doesn't have that parameter, and a call
of what is in that place leaves it out:

  const make: (pool: Pool) => Transactor = fromPool;
  make(pool); // fromPool would run without its instance

Write a function that calls it. The instance is filled in there:

  const make: (pool: Pool) => Transactor = (pool) => fromPool(pool);

It is the same for a function inside another value. Write the function where it is put in:

  const table = { make: fromPool };
  const api: { make: (pool: Pool) => Transactor } = table; // the error is here

What takes a function can compare it with another one. For a listener that is removed
again, write one function with a name, and pass it both times.

For a class, write one that extends it, with a constructor that calls \`super()\`.`,
  seeAlso: "https://typesugar.org/errors/TS9018",
};

// Coherence Checking (9050-9059)

export const TS9050: DiagnosticDescriptor = {
  code: 9050,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Conflicting instance of `{typeclass}` for type `{type}`",
  explanation: `Multiple instances of the same typeclass exist for this type.

Typesugar requires coherence: each (typeclass, type) pair must have exactly one instance.
This error occurs when:
1. Two @impl declarations exist for the same typeclass and type
2. Both @derive and @impl are used for the same pair
3. Two libraries provide conflicting instances

The error shows both instance locations. To fix:
- Remove one of the instances
- Use a newtype wrapper if you need different behaviors
- Configure instance priority in typesugar.config.ts`,
  seeAlso: "https://typesugar.org/errors/TS9050",
};

export const TS9051: DiagnosticDescriptor = {
  code: 9051,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Instance of `{typeclass}` for `{type}` shadows imported instance",
  explanation: `A local instance definition shadows an instance from an imported module.

This is usually intentional (to provide a custom implementation), but can be surprising
if you expected the imported instance to be used.

The warning shows both instances:
- First: the imported instance being shadowed
- Second: the local instance that takes precedence

To silence this warning:
- Remove the local instance if you want the imported one
- Add a comment \`// @ts-expect-error TS9051\` if shadowing is intentional`,
  seeAlso: "https://typesugar.org/errors/TS9051",
};

export const TS9052: DiagnosticDescriptor = {
  code: 9052,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "{count} instances fit {typeclass}<{type}> equally well",
  explanation: `There is more than one instance to use for a type, and nothing decides between
them. The notes name them and say where each comes from.

\`summon\`, \`implicit()\`, an instance's method and a derive choose in this order:
1. The best match: an instance for the type itself, before one for a wider type,
   such as \`Eq<string>\` for \`"s" | "m"\`. A more specific generic instance comes
   before a more general one: \`Eq<Pair<A, string>>\` before \`Eq<Pair<A, B>>\`
2. The nearest: the file's own, then those it imports by name, then the others
   that come from a module it imports, then those of the typeclass's own package

To choose one:
- Import the one to use by name, if they come from modules that the file imports
  for something else
- Or declare it in the file, which is nearer than any import:
  /** @impl */ const eqNames: Eq<string[]> = eqBag;
- For two in the file itself, remove the \`@impl\` tag from one`,
  seeAlso: "https://typesugar.org/errors/TS9052",
};

export const TS9053: DiagnosticDescriptor = {
  code: 9053,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "{fields} {uses} {instance}, which {module} also exports, not {instead}",
  explanation: `The file imports a module for something else, and the module also exports an
instance that is now used: by \`summon\`, by \`implicit()\`, or by a derive for the
fields it names. Without that import another instance would be used. The warning
names both.

To keep the instance, import it by name, or a default export under any name:
\`typesugar fix\` does that. It is then nearer than before, so other uses in the file
can change too. The help also says how to use the other one, if one line in the
project can do that.

An instance that comes with its own type is expected: no warning for \`eqColor\` when
\`import { Color } from "./color.js"\` brings both.`,
  seeAlso: "https://typesugar.org/errors/TS9053",
};

// remove-in 0.7.0: TS9054, with `previous-answers.ts` and `field-changes.ts` in @typesugar/macros, and its page
export const TS9054: DiagnosticDescriptor = {
  code: 9054,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "{subject} now {answer}. typesugar 0.5 {before}",
  explanation: `The code does something else than it did with typesugar 0.5. This warning is for the
upgrade only, and goes in a later release. There are four reasons for it.

1. A value has no \`@impl\` tag. In 0.5 its type was enough. Now nothing uses it by
itself, and the code gets another instance, or none:

  const caseless: Eq<string> = { ... };
  summon<Eq<string>>();   // now eqString. In 0.5: caseless

To use it as before, add the tag: \`typesugar fix\` does that. A value from a package
can't be given one, so declare it in your file, as the help shows. To keep the new
answer, declare that one. For an operator that is meant to compare references, write
\`Object.is(a, b)\`.

2. Another instance is a better match. 0.5 used the nearest, and now the best match
comes first: \`Eq<Pair<A, string>>\` before one for a type with the same fields. To use
the other one, declare it for this type, or remove the tag from the new one, which
changes its other uses too. The help shows the line. If no line would do it, a note
says what type each instance is for. A derived \`Clone\` could also copy a field with
the instance of a type that is only similar, and lose what that type doesn't have.

An optional field uses the instance for the type as written: \`a?: X\` the \`Eq<X>\`, and
no longer an \`Eq<X | undefined>\`.

3. A derived field uses an instance that 0.5 ignored. For a field that is a primitive,
a literal, an enum, a brand, an array or a tuple, 0.5 wrote the code itself, whatever
was in scope. \`Clone\` also did so for a function, and for a type that only has the same
fields as the instance's:

  /** @impl */ const caseless: Eq<string> = { ... };
  /** @derive(Eq) */ interface User { name: string }   // 0.5: a.name === b.name

To keep the new behavior, do nothing. To go back, remove the \`@impl\` tag from the
instance, or declare another one in the file, as the help shows.

With an instance of \`Json\`, the stored form changes too: JSON that an earlier
version wrote may no longer be read back.

4. A method call runs something else. \`x.m()\` and \`extend(x).m()\` now run the instance
that \`summon\` gives. In 0.5, \`x.m()\` ran the first import with a long tag, such as
\`/** @impl Show<P> */\`, also one for a wider type. If no instance fits now and the
value has the method itself, as a \`Record<string, any>\` can, that is called. To call
the value's own method where an instance has one too, write \`x["m"]()\`. A method that
the type itself declares always comes first in \`x.m()\`: to call an instance's, write
\`showP.show(x)\`. An imported function \`m\` can also be what ran before, or what runs
now: to call it, write \`m(x)\`.

It doesn't warn where 0.5 found no instance and derived one in place, which was
TS9009. If one in scope fits now, that one is used.`,
  seeAlso: "https://typesugar.org/errors/TS9054",
};

// ============================================================================
// Error Catalog: Import Suggestions (9060-9069)
// ============================================================================

export const TS9060: DiagnosticDescriptor = {
  code: 9060,
  severity: "warning",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Typeclass `{name}` is not in scope",
  explanation: `The typeclass \`{name}\` is used but not imported.

typesugar typeclasses must be imported to be used:

  import { {name} } from "@typesugar/std";
  // or
  import { {name} } from "typesugar";

Common typeclasses:
- Eq, Ord, Show, Clone, Debug, Hash, Default — from @typesugar/std
- Functor, Monad, Applicative — from @typesugar/fp`,
  seeAlso: "https://typesugar.org/errors/TS9060",
};

export const TS9061: DiagnosticDescriptor = {
  code: 9061,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Macro `{name}` is not defined",
  explanation: `The macro \`{name}\` is called but not imported.

typesugar macros must be imported to be used:

  import { {name} } from "typesugar";

Common macros:
- comptime — compile-time evaluation
- match — pattern matching
- derive — auto-derive instances
- cfg — conditional compilation`,
  seeAlso: "https://typesugar.org/errors/TS9061",
};

export const TS9062: DiagnosticDescriptor = {
  code: 9062,
  severity: "error",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Method `{method}` does not exist on type `{type}`",
  explanation: `A \`{type}\` has no \`{method}\` when the program runs. \`@typesugar/std/globals\` only declares it,
so that a ts-patched tsc, which checks the source before typesugar runs, accepts a call of std's
function as a method.

typesugar makes that call a function call where the file imports the function:

  import { {method} } from "@typesugar/std";`,
  seeAlso: "https://typesugar.org/errors/TS9062",
};

export const TS9063: DiagnosticDescriptor = {
  code: 9063,
  severity: "info",
  category: DiagnosticCategory.TypeclassResolution,
  messageTemplate: "Did you mean to import `{symbol}` from `{module}`?",
  explanation: `typesugar found a symbol \`{symbol}\` that matches your usage.

Suggested import:
  import { {symbol} } from "{module}";

This is a suggestion, not an error. The symbol is available but not imported.`,
  seeAlso: "https://typesugar.org/errors/TS9063",
};

// ============================================================================
// Error Catalog: Derive Failures (9100-9199)
// ============================================================================

export const TS9101: DiagnosticDescriptor = {
  code: 9101,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate:
    "Cannot auto-derive {typeclass}<{type}>: field `{field}` has type `{fieldType}` which lacks {typeclass}",
  explanation: `Auto-derivation constructs a {typeclass} instance from the instances of each field.

To derive {typeclass}<{type}>, every field must have a {typeclass} instance.
Field \`{field}\` has type \`{fieldType}\`, which has no {typeclass} instance.

Solutions:
1. Add @derive({typeclass}) to {fieldType}
2. Provide a manual @impl {typeclass}<{fieldType}> instance
3. If {fieldType} comes from a library, write that instance in a module of
   your own and import it (see "Instances for types you don't own" in the
   typeclasses guide)`,
  seeAlso: "https://typesugar.org/errors/TS9101",
};

export const TS9102: DiagnosticDescriptor = {
  code: 9102,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "@derive({typeclass}) requires an interface, class, or type alias",
  explanation: `@derive (the JSDoc tag or the decorator) describes a type, so it can only be
applied to:
- interface declarations
- class declarations
- type alias declarations

On anything else (a const, a function, an enum) it derives nothing, and is
reported instead of being ignored. A \`@derive(X)\` line followed by prose
(\`@derive(Read) — derives a Read instance\`) on such a declaration is
documentation, not a tag, as is one in a fenced example. A line-start
\`@derive(X)\` after an unfenced \`@example\` is a real tag: JSDoc ends the
example there, so fence example code that shows \`@derive\`. For a type you don't own, declare its instance
with \`export const eqT = derived<Eq<T>>();\` in a module of your own.`,
  seeAlso: "https://typesugar.org/errors/TS9102",
};

export const TS9103: DiagnosticDescriptor = {
  code: 9103,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "@derive on union types requires a discriminant field",
  explanation: `When deriving typeclasses for discriminated unions (sum types),
each variant must have a common discriminant field.

Example of correct usage:
  type Shape =
    | { kind: "circle"; radius: number }
    | { kind: "rect"; width: number; height: number };
                ^^^^
                Common discriminant field "kind"

Without a discriminant, the runtime cannot determine which variant to use.`,
  seeAlso: "https://typesugar.org/errors/TS9103",
};

export const TS9104: DiagnosticDescriptor = {
  code: 9104,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "Cannot derive {typeclass}: type {type} has no fields",
  explanation: `Product type derivation requires at least one field.

Empty types like \`interface Empty {}\` cannot derive most typeclasses
because there's nothing to compare, hash, clone, etc.

Solutions:
1. Add fields to the type
2. Provide a manual @impl instance
3. Use a singleton pattern if the type is intentionally empty`,
  seeAlso: "https://typesugar.org/errors/TS9104",
};

export const TS9105: DiagnosticDescriptor = {
  code: 9105,
  severity: "warning",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "@derive(Builder) is not applicable to sum types",
  explanation: `The Builder derive generates a fluent builder pattern for product types.
Sum types (discriminated unions) have multiple variants, each potentially
needing its own builder.

For sum types, consider:
1. Deriving Builder for each variant type separately
2. Using smart constructors instead of builders`,
  seeAlso: "https://typesugar.org/errors/TS9105",
};

export const TS9106: DiagnosticDescriptor = {
  code: 9106,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "Cannot derive {typeclass} for '{type}'",
  explanation: `A generic derivation strategy exists for {typeclass}, but it could not build an
instance for {type}. The notes show the resolution trace: which step failed and why.

Common causes:
1. A field's type has no {typeclass} instance (e.g. \`unknown\`, a function type, or a
   type with no @derive/@impl of its own)
2. The type is generic (e.g. \`Box<T>\`): deriving for generic types is not yet supported.
   Declare an instance for one use of it: derived<{typeclass}<Box<number>>>()
3. The type's shape could not be read (no fields, or an unsupported type form)
4. The type can't be built field by field at all, and the note says why: a built-in
   type from TypeScript's lib (Array, Map, Date: use a library's instance; the lib's
   utility types such as Readonly<T>, Partial<T> and Record<K, V> over an ordinary
   object type do derive; over a built-in, as in Readonly<Map<K, V>>, they are built-ins too),
   or Clone of a class that has #private members or extends Error
5. A built-in container is underneath the type, as in interface Tags extends Set<string>:
   only its methods reach what it holds. Make it a field, { items: Set<string> }

Solutions:
- Use a concrete field type, or add @derive({typeclass}) / an @impl to the field's type
- For a container field (Set, Map, Record), Eq and Clone use the instance for its contents. The
  notes show the way to the one that is missing: it is the last of them that needs a declaration
- Ord, Hash and Show look up an instance only for a primitive, an array or a tuple: for a
  type with another object in it, write the instance by hand
- Write the {typeclass} instance by hand with /** @impl {typeclass}<{type}> */`,
  seeAlso: "https://typesugar.org/errors/TS9106",
};

export const TS9107: DiagnosticDescriptor = {
  code: 9107,
  severity: "error",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate:
    "Cannot derive {typeclass}<{type}>: field `{field}` has type `{fieldType}`, which has no {typeclass} instance and can't be derived",
  explanation: `\`derived<{typeclass}<{type}>>()\` builds the instance field by field. For the
field named in the message there is no {typeclass} instance in scope, and
{typeclass}'s derivation can't build one from the field's type: it compares or
combines primitives, arrays and tuples inline, and everything else through an
instance.

Give the field's type an instance, with an \`@impl\` tag and in scope where
\`derived<...>()\` is written, and it is used for that field. Each such field needs one:

  \`/** @impl */ export const eqGeometry: Eq<Geometry> = { ... };\`
  \`/** @impl */ export const eqProperties: Eq<GeoJsonProperties> = { ... };\`
  \`export const eqFeature = derived<Eq<Feature>>();\`   // compares each field with its instance

or derive one for it first (\`derived<{typeclass}<FieldType>>()\`, or \`@derive\` on
a type you own), or write the whole instance by hand, with \`/** @impl */\` above it.`,
  seeAlso: "https://typesugar.org/errors/TS9107",
};

export const TS9109: DiagnosticDescriptor = {
  code: 9109,
  severity: "warning",
  category: DiagnosticCategory.DeriveFailed,
  messageTemplate: "{fields} compared by {instance}, but hashed as if by ===",
  explanation: `The type derives \`Eq\` and \`Hash\`. Its \`Eq\` uses an instance of the project for
these fields, and its \`Hash\` doesn't. Two values can then be equal and have different
hashes, and a \`HashMap\` or \`HashSet\` doesn't find one by the other.

Write the \`Hash\` that agrees with the \`Eq\`: equal values must give equal hashes.

  /** @impl */ const caseless: Eq<string> = {
    equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
    notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
  };
  /** @impl */ const hashCaseless: Hash<string> = {
    hash: (a) => hashString.hash(a.toLowerCase()),
  };`,
  seeAlso: "https://typesugar.org/errors/TS9109",
};

// ============================================================================
// Error Catalog: Macro Syntax (9200-9299)
// ============================================================================

export const TS9201: DiagnosticDescriptor = {
  code: 9201,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} expects {expected} argument(s), got {received}",
  explanation: `The macro was called with the wrong number of arguments.

Check the macro documentation for the correct signature.`,
  seeAlso: "https://typesugar.org/errors/TS9201",
};

export const TS9202: DiagnosticDescriptor = {
  code: 9202,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} argument {index} must be a {expected}, got {received}",
  explanation: `The macro received an argument of the wrong type.

Macros have specific requirements for their arguments that are
checked at compile time.`,
  seeAlso: "https://typesugar.org/errors/TS9202",
};

export const TS9203: DiagnosticDescriptor = {
  code: 9203,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} can only be applied to {expected}",
  explanation: `This decorator/attribute macro has restrictions on what it can decorate.

Check the macro documentation for valid targets.`,
  seeAlso: "https://typesugar.org/errors/TS9203",
};

export const TS9204: DiagnosticDescriptor = {
  code: 9204,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} requires {expected} type argument(s)",
  explanation: `The macro requires type arguments to be provided.

Example: typeInfo<User>() instead of typeInfo()`,
  seeAlso: "https://typesugar.org/errors/TS9204",
};

export const TS9205: DiagnosticDescriptor = {
  code: 9205,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Expected a compile-time constant string literal",
  explanation: `This argument must be a string literal known at compile time.

Correct:
  cfg("debug", x, y)
  includeStr("./template.txt")

Incorrect:
  let path = "./template.txt";
  includeStr(path)  // A variable, which can change

The include macros also take a constant of the file. If it is a member of an
object or array that the file may change, the note names the line.`,
  seeAlso: "https://typesugar.org/errors/TS9205",
};

export const TS9206: DiagnosticDescriptor = {
  code: 9206,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Function must have a name for {macro}",
  explanation: `This macro requires a named function declaration.

Correct:
  /** @tailrec */
  function factorial(n: number): number { ... }

Incorrect:
  /** @tailrec */
  const factorial = (n: number) => { ... }`,
  seeAlso: "https://typesugar.org/errors/TS9206",
};

export const TS9207: DiagnosticDescriptor = {
  code: 9207,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Function must have a body for {macro}",
  explanation: `This macro requires a function with an implementation body.

Incorrect:
  /** @tailrec */
  declare function factorial(n: number): number;  // No body`,
  seeAlso: "https://typesugar.org/errors/TS9207",
};

export const TS9208: DiagnosticDescriptor = {
  code: 9208,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Invalid argument type: expected {expected}",
  explanation: `The macro received an argument of an unexpected type.

Check the macro documentation for the correct argument types.`,
  seeAlso: "https://typesugar.org/errors/TS9208",
};

export const TS9209: DiagnosticDescriptor = {
  code: 9209,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Cannot evaluate expression at compile time",
  explanation: `This expression cannot be evaluated at compile time.

Compile-time evaluation requires:
- Literal values (numbers, strings, booleans)
- Simple arithmetic and string operations
- Pure functions without side effects
- No references to runtime values

comptime(expression) can use the file's constants. An object or array counts as
constant only if the file does nothing but read it; otherwise the note names the
line, and "as const" is the way out unless that line changes the value.

comptime(() => ...) runs apart from the file and can't use its names.`,
  seeAlso: "https://typesugar.org/errors/TS9209",
};

export const TS9210: DiagnosticDescriptor = {
  code: 9210,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Macro {macro} is not registered",
  explanation: `The referenced macro name is not found in the registry.

Check that:
1. The macro is imported from the correct package
2. The macro name is spelled correctly
3. The macro package is installed`,
  seeAlso: "https://typesugar.org/errors/TS9210",
};

export const TS9211: DiagnosticDescriptor = {
  code: 9211,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} expects exactly {expected} argument(s)",
  explanation: `This macro has strict argument count requirements.`,
  seeAlso: "https://typesugar.org/errors/TS9211",
};

export const TS9212: DiagnosticDescriptor = {
  code: 9212,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Failed to read file: {path}",
  explanation: `The compile-time file read operation failed.

Check that:
1. The file path is correct and relative to the source file
2. The file exists and is readable
3. The path uses forward slashes (/) on all platforms`,
  seeAlso: "https://typesugar.org/errors/TS9212",
};

export const TS9213: DiagnosticDescriptor = {
  code: 9213,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Failed to parse JSON from file: {path}",
  explanation: `The file was read but contains invalid JSON.

Check that:
1. The file contains valid JSON syntax
2. The file is not truncated or corrupted`,
  seeAlso: "https://typesugar.org/errors/TS9213",
};

export const TS9214: DiagnosticDescriptor = {
  code: 9214,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Macro expansion failed: {reason}",
  explanation: `The macro's expand function threw an error or returned an invalid result.

This might be a bug in the macro implementation.`,
  seeAlso: "https://typesugar.org/errors/TS9214",
};

export const TS9215: DiagnosticDescriptor = {
  code: 9215,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "@operator must be inside a class declaration",
  explanation: `The @operator decorator registers a method as an operator implementation.
It must be placed on a method inside a class.

Correct:
  class Vector {
    @operator("+")
    add(other: Vector): Vector { ... }
  }`,
  seeAlso: "https://typesugar.org/errors/TS9215",
};

export const TS9216: DiagnosticDescriptor = {
  code: 9216,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{macro} requires at least {min} argument(s)",
  explanation: `This macro requires a minimum number of arguments.`,
  seeAlso: "https://typesugar.org/errors/TS9216",
};

export const TS9217: DiagnosticDescriptor = {
  code: 9217,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Static assertion failed: {message}",
  explanation: `A staticAssert() or compileError() check failed.

The condition evaluated to false at compile time, or compileError()
was reached unconditionally.`,
  seeAlso: "https://typesugar.org/errors/TS9217",
};

export const TS9218: DiagnosticDescriptor = {
  code: 9218,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Compile-time warning: {message}",
  explanation: `A compileWarning() was triggered.

This is an advisory message from the compile-time code.`,
  seeAlso: "https://typesugar.org/errors/TS9218",
};

export const TS9219: DiagnosticDescriptor = {
  code: 9219,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "staticAssert condition must be a compile-time constant",
  explanation: `The condition in staticAssert() must be evaluable at compile time.

Correct:
  staticAssert(1 + 1 === 2, "math works")
  const LIMITS = { max: 5 };
  staticAssert(LIMITS.max > 0, "max must be positive")

Incorrect:
  staticAssert(fetchData().length > 0, "...")  // Runtime call

An object or array counts as constant only if the file does nothing but read it.
Otherwise the note names the line:

  const LIMITS = { max: 5 };
  configure(LIMITS);  // may change it
  staticAssert(LIMITS.max > 0, "...")

Declare it "as const" to say that no such line changes it. An assignment like
LIMITS.max = 9 always counts as a change.`,
  seeAlso: "https://typesugar.org/errors/TS9219",
};

export const TS9220: DiagnosticDescriptor = {
  code: 9220,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "@tailrec: {reason}",
  explanation: `The @tailrec macro requires functions to be in tail-recursive form.

A tail-recursive call must be:
1. The last expression before returning
2. Not wrapped in other operations (like x + recurse(...))
3. Actually present (the function must call itself)`,
  seeAlso: "https://typesugar.org/errors/TS9220",
};

export const TS9223: DiagnosticDescriptor = {
  code: 9223,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "`yield:` cannot be used as a continuation label inside a generator function",
  explanation: `The \`yield:\` continuation of a \`seq:\` or \`par:\` comprehension
collides with the \`yield\` keyword inside a generator function (\`function*\` or
method generator), so TypeScript cannot parse it as a label.

Use \`pure:\` as the continuation instead:

  function* g() {
    const result = seq: {
      x << effect1()
    }
    pure: { x + 1 }
    yield result
  }`,
  seeAlso: "https://typesugar.org/errors/TS9223",
};

export const TS9222: DiagnosticDescriptor = {
  code: 9222,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Result of {label}: comprehension is discarded",
  explanation: `A do-comprehension (seq:/yield:, par:/yield:) was used at
statement position and its result is not assigned to anything. The
comprehension computed a value, but nothing uses it.

If the underlying type is lazy (Effect, Iterable, AsyncIterable), this
means no side effects will run and the computation is silently dropped.
Even for eager types, the computed value is wasted.

Fix one of:
1. Assign it:   const result = seq: { ... } yield: { ... }
2. Return it:   return seq: { ... } yield: { ... }
3. Use it where the value is needed: await seq: { ... } yield: { ... }, or
   as an argument: run(seq: { ... } yield: { ... })
4. If nothing needs the value, replace the comprehension with ordinary code.`,
  seeAlso: "https://typesugar.org/errors/TS9222",
};

export const TS9224: DiagnosticDescriptor = {
  code: 9224,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "'{label}:' matches the {macro} macro, but this file does not import it",
  explanation: `A labeled block matched a label that a registered labeled-block (or
trigger-label) macro offers, but the file does not import that label
(PEP-066 §6: a label means a macro only in a file that imports it). Without
the import the label is left as ordinary JavaScript — a plain labeled
statement — which almost certainly does not do what the block was written to
do (do-notation binds like \`x << effect()\` become bit-shift expressions;
contract blocks become dead code).

The same applies to a comprehension in expression position
(\`const f = (x) => par: { ... } yield: { ... }\`): without the import it is
not rewritten, and TypeScript reports a syntax error there.

Import the labels with a side-effect import of the macro's syntax module,
which brings in all of its labels under their own names:

  import "@typesugar/std/syntax/do";        // seq: and par: comprehensions
  import "@typesugar/contracts/syntax";     // requires:/ensures:/assert: contract blocks

or import one by name to give it another name in this file:

  import { seq as doSeq } from "@typesugar/std/syntax/do";   // doSeq: { ... }

If the labeled statement is intentional plain JavaScript, rename the label or
opt out with \`"use no typesugar macros"\`.`,
  seeAlso: "https://typesugar.org/errors/TS9224",
};

export const TS9225: DiagnosticDescriptor = {
  code: 9225,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "No {typeclass} instance for '{brand}' is in scope",
  explanation: `A do-notation comprehension (seq:/yield:, par:/yield:) inferred its
type constructor, but no matching instance is visible from this file
(PEP-052: instance resolution is scope-based — an instance must be declared
in this file or exported by some module this file imports; there is no
global registry).

Fix one of:
1. Import the module that provides the instance, e.g.:
     import "@typesugar/effect/syntax/do";   // Effect, and its Option, Either, Stream, STM
   (the std builtins — Array, Promise, Iterable, AsyncIterable — come with
   the "@typesugar/std/syntax/do" marker you already import for the labels)
2. Declare an instance in this file:
     /** @impl FlatMap<MyType> */
     const flatMapMyType = { map: ..., flatMap: ... };
   A union or an object type needs a name for that: type MyType<A> = Ok<A> | Err;
3. For a third-party monad, import any module that exports its
   @impl-annotated instance.`,
  seeAlso: "https://typesugar.org/errors/TS9225",
};

export const TS9227: DiagnosticDescriptor = {
  code: 9227,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{message}",
  explanation: `This file's imports give a label two meanings (PEP-066 §6). Either two
side-effect imports of syntax modules both offer the label (the label is
then left unexpanded in this file), or a label imported from one package is
also a continuation label (\`yield:\`, \`pure:\`) of another label in scope.

Labels are imported names: import the one you mean by name, and rename the
other if the file needs both:

  import "@typesugar/std/syntax/do";
  import { let as effLet } from "other-package/syntax";

A named import of a label always beats a side-effect import of the same
label. Nothing is checked across files: two packages offering the same label
conflict only in a file that imports both under one name.`,
  seeAlso: "https://typesugar.org/errors/TS9227",
};

export const TS9229: DiagnosticDescriptor = {
  code: 9229,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "'{label}:' cannot be used as a value here: {why}",
  explanation: `A labeled block in the middle of an expression (an argument, an operand, an
array element) can't contain code that leaves the block: a \`return\`, a
\`break\` or \`continue\` of a loop around it, or a \`yield\` of the generator it
is in. One on the line after its \`return\` can't be an operand either.

  for (const id of ids) {
    show(sum: { if (!id) continue; id; });
  }

Assign the block to a \`const\` first:

  for (const id of ids) {
    const total = sum: { if (!id) continue; id; };
    show(total);
  }`,
  seeAlso: "https://typesugar.org/errors/TS9229",
};

export const TS9226: DiagnosticDescriptor = {
  code: 9226,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "Non-exhaustive match — missing {what}: {missing}",
  explanation: `A fluent match(value).case(...).then(...) chain, or a match: switch
statement, does not cover every value of the scrutinee's type, and has no
fallback arm. The macro checks literal unions (including booleans and
null/undefined members) and discriminated unions, and lists the cases or
variants no arm handles. A
scrutinee whose values can't be enumerated (number, string, arrays, object
types without a discriminant) always needs a fallback; a tuple type is
covered by an arm of its length whose elements are all bindings ([x, y]).

In the fluent form, every property an object pattern names is tested for
presence. An arm that names a field its variant declares optional
(.case({ kind: "b", extra }) with extra?: string) matches only the values
that have that key, so it doesn't cover the variant; the message names the
field. Add an arm for the variant without it after that one.

Fix one of:
1. Add an arm for each missing case or variant.
2. End the chain with .else(handler) to handle every remaining value
   (in a match: switch, add a default: that does more than throw).
3. Add a catch-all .case(_).then(...) arm.`,
  seeAlso: "https://typesugar.org/errors/TS9226",
};

export const TS9228: DiagnosticDescriptor = {
  code: 9228,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate:
    "'{member}' of @opaque type '{type}' was not erased, and the value it is read from has no '{member}' at run time",
  explanation: `A value of an @opaque type is its underlying value at run time: the members
its interface declares don't exist on it. typesugar rewrites each use of one
(b.value becomes b, o.map(f) becomes a call of the companion function). This
use was left in the generated code, where it reads undefined or throws.

Reported when the expanded code is checked (typesugar check --check=expanded,
and the checks that use it). A method call is reported by every check and build
where the file can't import the companion function (7), or no single call of one
takes the value (a union in 4).

The uses typesugar doesn't rewrite:
1. Inside the module that declares the type. Convert there instead:
     export const double = (b: Box<number>) => Box((b as unknown as number) * 2);
2. Destructuring, a key in brackets, or a method that isn't called:
   const { value } = b, b["value"], xs.map(m.plus). Write b.value, or
   xs.map((x) => m.plus(x)).
3. A member with no companion function exported from the declaring module.
   Export one: export function plus(a: Meters, b: Meters): Meters { ... }
   A reserved word (export { within as in }) can't be imported: use another name.
4. A member of a type that only includes the @opaque one. For a mapped view
   (Readonly<Box<number>>), an interface that extends it, or two @opaque types
   that both have the method, say which type you mean:
     (b as Box<number>).value
   The same goes for a method of a union that no single call of the companion
   function takes:
     (o as Option<number | string>).toArray()  // o: Option<number> | Option<string>
   With a type that has the member at run time (Box<number> | { value: number },
   or the same with &) no single read is right: a cast would give the wrong
   value for the other type. Make both values the same type first.
5. A value whose type is known only once a macro has run. Give it a type, then
   read it:
     const b: Box<number> = match(job)...; b.value  // also what match, seq: bind
     const c: Num = a + b; c.value                  // an operator with an @op
     const n: Num = yield* s.size(); n.value        // a @service tag in a layer
   In a contract, convert result instead:
     ensures: { (result as unknown as number) >= 0 }
   Where another variable in scope has a name that match or seq: binds, the
   code inside is typed by that variable: a member can be erased by the wrong
   type, and one of a narrowed or branded value is left. Rename one of them:
     seq: { b << records; } yield: b.value  // and const b = Box(1) outside
6. A write to a value nothing else holds: Box(n).value = 1. Or a deletion:
   delete b.value. Or a member of super.
7. A call of a method of a type from a .d.ts whose companion function the file
   can't import. The note says why:
   - Only another package has the library installed. Add it to the project's
     dependencies.
   - The file would import another copy of the library. Install one copy.
   - No entry of the library that the project loads exports the function.
     Import a module that does, or ask its author to export the companions next
     to the type.
   - The library's exports have nothing for a file of this module format. Make
     the file an ES module (or a CommonJS one).
   - None of the library's entries that typesugar tried leads to the
     function. Import a module that exports it, or compare the library's
     exports with "moduleResolution" and "customConditions" in tsconfig.json.
   - The type is declared in a .d.ts of the project that no relative import
     leads to. Import the type from that file.
   - "moduleResolution": "node10" doesn't read the library's exports. In
     tsconfig.json, for a CommonJS project:
       "module": "nodenext", "moduleResolution": "nodenext"  // or node16 for both
       "module": "commonjs", "moduleResolution": "bundler"   // from TypeScript 6

A value given to a type that asks for one of these members, or copied by a
spread, is TS9230.`,
  seeAlso: "https://typesugar.org/errors/TS9228",
};

export const TS9230: DiagnosticDescriptor = {
  code: 9230,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "A value of @opaque type '{type}' has no '{member}' at run time, {consequence}",
  explanation: `A value of an @opaque type is its underlying value at run time: the members
its interface declares don't exist on it. typesugar rewrites a member where the code reads it from
the type itself (box.value becomes box). It can't where the value was given to
another type that asks for the member, so the code there reads undefined or
throws. TypeScript accepts the value, because the interface has the member.

Reported when the expanded code is checked (typesugar check --check=expanded,
and the checks that use it), at the value or at the type argument:

  const total = (xs: { value: number }[]) => ...;
  total([meters]);                       // an argument, or anything in one
  const v: { value: number } = meters;   // an assignment, a field, a return
  class Repo<Id extends { value: string }> { ... }
  new Repo<Slug>();                      // a constraint, or T extends Comparable<T>
  inc(Some(1));                          // inc takes anything with a map
  const copy = { ...meters };            // a spread, or const { ...rest } = meters

Fix one of:
1. Pass an object that has the member:
     total([{ value: meters.value }])
2. Write the code for the type itself, where the member is rewritten:
     const total = (xs: Meters[]) => xs.reduce((sum, x) => sum + x.value, 0);
3. For a method, pass the function: min(a, b, (x, y) => x.lt(y)), or use a
   typeclass (T with an Ord instance) instead of a constraint.
4. If the code never reads the member, make it optional in that type, or say
   so with a cast: meters as { value: number }.

Only members that typesugar rewrites count: an accessor, or a method with a
companion function. A member it doesn't rewrite can be a brand, there to tell two
types apart (readonly __currency: "USD"), so a type that requires it accepts the
value. A direct read of one is TS9228.

Not reported:
- a type that takes the member as optional, and a cast;
- a type argument that is only in a type (const r: Repo<Slug>);
- a member the interface inherits (interface Meters extends HasValue<number>);
- a copy that keeps some of the members, and Object.assign({}, meters);
- a call that another overload would accept without the member;
- a second value in the same call: fix the first, and it is reported next.`,
  seeAlso: "https://typesugar.org/errors/TS9230",
};

export const TS9231: DiagnosticDescriptor = {
  code: 9231,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate:
    "'{name}' in this pattern is a new name that matches any value, not the constant '{name}'",
  explanation: `A name in a pattern of a match() chain binds the value that is there. It is
never compared with a variable of the same name, so an arm written to test for
a constant matches everything:

  const ADMIN = "admin";
  match(role).case(ADMIN).then(1).else(0);   // always 1

In a match: switch, a name alone is compared (case ADMIN:), as in every switch.
Inside a pattern it binds (case { role: ADMIN }:).

Reported for the name of a const that holds one known value, on its own or
inside a pattern: { role: ADMIN }, [ADMIN, rest], Some(ADMIN). Not where the
name must be meant to bind: the value has a type that can't equal the constant,
the arm's own guard reads the name, or the constant has no value there yet (it
is declared further down, or in another case of the switch).

Fix one of:
1. Compare in a guard:
     match(role).case(v).if(v === ADMIN).then(1).else(0)
     .case({ role: v }).if(v === ADMIN)
     case { role: v } && v === ADMIN:       // in a match: switch
   An arm with a guard covers no value, so the match may need an .else(), or
   the switch a default: that doesn't throw.
2. Write the literal, .case("admin"), or a member of an enum or of an
   "as const" object, .case(Role.Admin): both are compared, and count towards
   covering a type that lists its values ("admin" | "user").
3. If the arm is meant to match any value, use a name that no constant has.`,
  seeAlso: "https://typesugar.org/errors/TS9231",
};

// remove-in 1.0.0: TS9232, `reportRetiredForm` and what the old names still do after it
export const TS9232: DiagnosticDescriptor = {
  code: 9232,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "{form} was removed: {instead}",
  explanation: `Each feature of typesugar has one form. This is an older one, which no longer works.

\`typesugar fix\` renames the names, and turns a decorator into its tag. For the
rest, the help line of the error says what to write. The name of a macro or a
label is reported once per file. Any other form is reported at each use.

Names:
- let: and all: blocks       -> seq: and par:
- includeText(...)           -> includeStr(...)
- @instance, @deriving       -> /** @impl ... */, /** @derive(...) */
- registerExtension(s)(...)  -> /** @extension */ on the declaration
- "use extension"            -> nothing: it has no effect
- @contract                  -> import "@typesugar/contracts/syntax": requires: and
                                ensures: blocks are enough

Decorators:
- @derive(Eq), @impl(...) and the others that have a tag
                             -> /** @derive(Eq) */ above the declaration
- @mock                      -> mock<T>()
- @testCases(...)            -> testCases(test, [[...], [...]])
- @layer(Service, ...)       -> layer<Service, [Requires]>(...)
- @laws(...), @verifyLaws    -> laws(instance, myLaws, ...) in a test file

Forms:
- match(value, { a: f })     -> match(value).case("a").then(...)`,
  seeAlso: "https://typesugar.org/errors/TS9232",
};

export const TS9233: DiagnosticDescriptor = {
  code: 9233,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "This ?. can't be kept: {why}",
  explanation: `A ?. before a call that typesugar rewrites (an extension, a typeclass method,
a method of an @opaque type) means what it means in JavaScript: when the
value is missing, nothing after the ?. runs, the arguments included, and the
whole chain is undefined. In two forms that can't be done, and the call would
do something else without a word:

1. A missing value and a value of the type are the same at run time. An
   Option<User> on @opaque User | null is null when it is None, so in an
   Option<User> | null nothing can tell None from a missing one:

     declare const boss: Option<User> | null;
     boss?.map((u) => u.name);          // error
     declare const boss: Option<User> | undefined;
     boss?.map((u) => u.name);          // undefined, None or a name

   Use the other one of null and undefined for a missing value, or None alone.
   Only None alone will do for an Option<string | undefined>, which can be
   either one itself. A box?.value.k on a Box<User | null> | null is the same.

   The types decide this. They don't say that a value can be missing or null
   with strictNullChecks off, for an element past the end of an array (without
   noUncheckedIndexedAccess), and in a function for any T, called with a T that
   can be null or undefined. There is no error there.

2. A method called through parentheses around the chain. They end the chain, and
   the method would lose its object:

     (user?.profile().save)();          // error
     user?.profile().save();`,
  seeAlso: "https://typesugar.org/errors/TS9233",
};
export const TS9234: DiagnosticDescriptor = {
  code: 9234,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate:
    "This par: doesn't use the ParCombine instance '{instance}', which may be meant for its binds",
  explanation: `A par: block combines its binds with the ParCombine instance for their type.
One is in scope that may be meant for them, but its tags don't say so, or don't
say how, so it isn't used. The binds are then combined in another way, mostly one
after another through a FlatMap instance. That stops at the first failure, so a
ParCombine that collects every error has no effect:

  type Result<T, E> = Ok<T> | Err<E>;
  type Checked = Ok<number> | Err<string[]>;
  interface ResultF { readonly _tag: "Result" }
  /** @impl FlatMap<Checked> ... */
  /** @impl ParCombine<ResultF> ... */
  seq: {
    par: { a << Result.parse(x); b << Result.parse(y); }   // only the first error
  }
  yield: { a + b }

It happens in three cases:
- The instance is for a tag (ResultF), and the binds go by another name, such as
  an alias (Checked), or the tag is in a namespace (Tags.ResultF). A tag says
  nothing about the type that it stands for.
- The binds' type is an alias with a FlatMap instance of its own, and the
  ParCombine is for the class that every member of the alias is.
- The instance is for Array, Promise, Iterable or AsyncIterable, and has no all=
  in its @do-methods tag. par: then uses its own output for that type.

Fix one of:
1. To combine the binds, declare the ParCombine for their type:
     /** @impl ParCombine<Checked> ... */
   A ParCombine for the union that the alias is made of (Result) works too.
2. To run them one after another, write them in seq:, without par:.
3. For a built-in type, say what combines the binds, or remove the instance:
     /** @impl ParCombine<Array>
      *  @do-methods all=all map=map style=static receiver=mine */`,
  seeAlso: "https://typesugar.org/errors/TS9234",
};
export const TS9235: DiagnosticDescriptor = {
  code: 9235,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate:
    "The {typeclass} instance '{instance}' isn't for every value of this bind: it doesn't take {types}",
  explanation: `seq: gives the values of its binds to the functions of a FlatMap instance, and par:
to the all function of a ParCombine instance. This bind can hold a value of a type
that the instance isn't declared for, so the function would fail on it, or go on
as if it had succeeded:

  type Loading = Task<number> | Failed;
  /** @impl ParCombine<Task>
   *  @do-methods all=all map=map style=static receiver=tasks */
  par: { a << Task.load(); b << Task.load(); }   // Task.load(): Loading
  yield: { a + b }

A type that has every member that Task requires counts as one. Not checked are an
instance for a tag, which doesn't say its type (interface TaskF { _tag: "Task" }),
one for an alias of an object type, one for a built-in type (Promise.all takes
any value), and one whose methods are called on the value itself (without
style=static or all=), as TypeScript finds those missing.

Fix one of:
1. Declare the instance for the whole type, with functions that handle each member
   (also when the one you have does so already):
     /** @impl ParCombine<Loading> ... */
2. Turn the other values into the type that the instance takes, in the bind:
     a << toTask(Task.load());`,
  seeAlso: "https://typesugar.org/errors/TS9235",
};

export const TS9236: DiagnosticDescriptor = {
  code: 9236,
  severity: "error",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "'{name}' isn't expanded here: it only works {where}",
  explanation: `A macro is replaced where the file uses it, before the program runs. A constant,
a parameter or a property that holds it is not such a use, so the call through it
would reach the function that the package exports for the types' sake. That one
throws, or does nothing at all:

  import { comptime } from "typesugar";
  import { is, parse, guardSchema } from "@typesugar/validate";

  const atBuild = comptime;             // error
  const checks = { is };                // error
  parse(is<User>, data, guardSchema()); // error

So is a call or a tag that is written in a form that isn't expanded, through two
namespaces (P.T.comptime(…)), or a template's tag through one (T.regex\`…\`).

Call the macro, and pass on what it gives:

  const isUser = is<User>();
  parse(isUser, data, guardSchema());

For another name, or to offer a macro from a file of your own, use the import and
the export themselves. They keep it a macro:

  import { comptime as atBuild } from "typesugar";
  export { is } from "@typesugar/validate";

An object of macros is a namespace: export * as checks from "./checks.js".

A macro whose function does the same job when it runs, such as pipe, can be used
as a value. A macro package says which of its macros can't, with mustExpand.`,
  seeAlso: "https://typesugar.org/errors/TS9236",
};

export const TS9238: DiagnosticDescriptor = {
  code: 9238,
  severity: "warning",
  category: DiagnosticCategory.MacroSyntax,
  messageTemplate: "'{operator}' is JavaScript's own here: the type of {operands} isn't known",
  explanation: `An operator uses a typeclass instance when its left operand's type has one. For what
a seq: or par: block gives, what a match arm binds, and some of what is made from the
names that a block binds, typesugar doesn't know the type before the macro is
expanded. The other operand has a type with an instance, or an unknown type too, so
an instance may be meant:

  import "@typesugar/std/syntax/eq/ops";
  const points = seq: { a << load(); } yield: { a };
  points[0] === home;   // compares references

For numbers, strings and other primitives JavaScript's operator is the right one,
and stating the type only removes the warning.

State the type of the left operand:

  (points[0] as Point) === home;

or of the constant:

  const points: Point[] = seq: { a << load(); } yield: { a };`,
  seeAlso: "https://typesugar.org/errors/TS9238",
};

// ============================================================================
// Error Catalog: HKT Issues (9300-9399)
// ============================================================================

export const TS9301: DiagnosticDescriptor = {
  code: 9301,
  severity: "error",
  category: DiagnosticCategory.HKT,
  messageTemplate:
    'Higher-kinded type {type} must define a \`_\` property that uses \`this["__kind__"]\`',
  explanation: `Type-level functions for HKT must be parameterized via the \`_\` property using \`this["__kind__"]\`.

Correct:
  interface ArrayF extends TypeFunction { _: Array<this["__kind__"]> }
  interface MapF<K> extends TypeFunction { _: Map<K, this["__kind__"]> }

Incorrect:
  interface StringF extends TypeFunction { _: string }  // Not parameterized!

If Kind<F, A> always resolves to the same type regardless of A,
the HKT encoding is phantom/unsound.`,
  seeAlso: "https://typesugar.org/errors/TS9301",
};

export const TS9302: DiagnosticDescriptor = {
  code: 9302,
  severity: "error",
  category: DiagnosticCategory.HKT,
  messageTemplate: "@hkt can only be applied to interfaces or type aliases",
  explanation: `The @hkt macro marks a type as a higher-kinded type constructor.
It can only be applied to interface or type alias declarations.`,
  seeAlso: "https://typesugar.org/errors/TS9302",
};

export const TS9303: DiagnosticDescriptor = {
  code: 9303,
  severity: "error",
  category: DiagnosticCategory.HKT,
  messageTemplate: "@hkt type alias must contain `_` placeholder",
  explanation: `The @hkt macro on a type alias expects the RHS to contain the \`_\` marker type
from @typesugar/type-system. The \`_\` marks where \`this["__kind__"]\` should go
in the generated TypeFunction interface.

Correct:
  import type { _ } from "@typesugar/type-system";
  /** @hkt */
  type ArrayF = Array<_>;

Incorrect:
  /** @hkt */
  type ArrayF = Array<number>;  // No _ placeholder`,
  seeAlso: "https://typesugar.org/errors/TS9303",
};

export const TS9304: DiagnosticDescriptor = {
  code: 9304,
  severity: "error",
  category: DiagnosticCategory.HKT,
  messageTemplate: "@hkt must contain exactly one `_` placeholder, found {count}",
  explanation: `The @hkt macro requires exactly one \`_\` marker in the type alias RHS.
Multiple \`_\` markers create ambiguity about which position is the HKT hole.

Correct:
  /** @hkt */
  type MapF<K> = Map<K, _>;   // One _ — K is fixed, _ is the hole

Incorrect:
  /** @hkt */
  type PairF = [_, _];        // Two _ — which is the hole?

For multi-arity type constructors, fix all but one parameter:
  /** @hkt */
  type MapF<K> = Map<K, _>;   // Fix K, vary the value type`,
  seeAlso: "https://typesugar.org/errors/TS9304",
};

export const TS9305: DiagnosticDescriptor = {
  code: 9305,
  severity: "error",
  category: DiagnosticCategory.HKT,
  messageTemplate: "Cannot resolve type constructor `{type}` for HKT instance",
  explanation: `The @impl macro could not resolve \`{type}\` as a valid type constructor.

For HKT typeclasses like Functor and Monad, the type argument must be a generic
type constructor (a type that takes at least one type parameter).

Valid:
  /** @impl Functor<Option> */      // Option<A> has one type param
  /** @impl Functor<Array> */       // Array<A> has one type param
  /** @impl Functor<Either<string>> */  // Partially applied: fixes E, varies A
  /** @impl Functor<OptionF> */     // interface OptionF { __kind__: unknown; _: Option<this["__kind__"]> }

Invalid:
  /** @impl Functor<number> */      // number is not a type constructor
  /** @impl Functor<UnknownType> */ // Type not found in scope`,
  seeAlso: "https://typesugar.org/errors/TS9305",
};

// ============================================================================
// Error Catalog: Extension Methods (9400-9499)
// ============================================================================

export const TS9401: DiagnosticDescriptor = {
  code: 9401,
  severity: "error",
  category: DiagnosticCategory.Extension,
  messageTemplate: "No extension method '{method}' found for type '{type}'",
  explanation: `The called method is not available as an extension on this type.

Extension methods come from:
1. Typeclass instances (@impl, @derive)
2. Functions this file imports (or objects imported with an @extension tag)
3. This file's own @extension declarations

Check that the required typeclass or extension is imported in this file.`,
  seeAlso: "https://typesugar.org/errors/TS9401",
};

// ============================================================================
// Error Catalog: Comptime (9500-9599)
// ============================================================================

export const TS9501: DiagnosticDescriptor = {
  code: 9501,
  severity: "error",
  category: DiagnosticCategory.Comptime,
  messageTemplate: "Compile-time evaluation failed: {error}",
  explanation: `The comptime() block threw an error during compile-time evaluation.

This could be:
1. A runtime error in the evaluated code
2. An operation not supported in compile-time context
3. A dependency on runtime values`,
  seeAlso: "https://typesugar.org/errors/TS9501",
};

export const TS9502: DiagnosticDescriptor = {
  code: 9502,
  severity: "error",
  category: DiagnosticCategory.Comptime,
  messageTemplate: "comptime() requires exactly 1 argument (a function to evaluate)",
  explanation: `comptime() evaluates a function at compile time.

Correct:
  comptime(() => fibonacci(10))

Incorrect:
  comptime(fibonacci, 10)  // Too many args
  comptime()               // Missing arg`,
  seeAlso: "https://typesugar.org/errors/TS9502",
};

// ============================================================================
// Error Catalog: Specialization (9600-9699)
// ============================================================================

export const TS9602: DiagnosticDescriptor = {
  code: 9602,
  severity: "info",
  category: DiagnosticCategory.MacroExpansion,
  messageTemplate: "Auto-specialization of {fn} skipped — {reason}",
  explanation: `A call that passes a typeclass instance (explicitly, or filled in by
= implicit()) is normally specialized: the function body is copied with the
instance's methods inlined, so no dictionary is passed at run time. When the
transformer can't do that soundly, the call keeps dictionary passing. The
result is correct, just not zero-cost. Nothing has to change: typesugar expand
prints this, and the editor shows it as a hint at the call.

Reasons:
- The instance is a package's (passed explicitly or found by = implicit()). A
  package's code stays in the package, also when it ships its .ts source; from
  a .d.ts, there are no method bodies to inline. For a hot path, declare the
  instance in your own source.
  A call that makes an instance from others, such as eqSet(eqString), is not
  reported outside a function, where it runs once.
- The function is declared in another file: only a function of the file with
  the call is specialized, since its body could use helpers private to its
  own module.
- The call is written as a method (xs.sortedBy(numberOrd), an extension). For a
  hot path, declare the function in the same file and call it:
  sortedBy(xs, numberOrd).
- The function body can't be resolved: declare the function as a const arrow
  function or a named function.
- The body needs the instance itself: it passes the instance to another function
  or stores it, or it calls a method whose code can't take the call's place,
  such as one with a loop or try/catch.
- The body calls another = implicit() function without passing its instance,
  relying on it being propagated; the specialized copy couldn't pass it on.
- The body, or a parameter's default, uses syntax typesugar rewrites: a labeled
  block (requires:), a macro call or decorator, an extension method, a method
  of an @opaque type, or an operator that has an instance (p === q with
  Eq's operators imported). It is rewritten in the function itself, not in a
  copy of it.
- The function, or an instance's method, uses a name that isn't in scope at the
  top of the module, where the copy goes, or is something else there: a
  variable, helper or type declared inside a function, a private member of a
  namespace, a helper private to the instance's module, one it imports and
  your module doesn't, or a class your module imports only as a type.
- The function can be given another value later: it is declared with let, or
  something assigns to it. Declare it as a const or a function.
- The copy can't be given its types: the function has overloads, its declared
  type is generic or a type guard, or it asks which type a value has
  (typeof x === "string").

Only a call whose parameter takes an instance (ord: Ord<A>) is reported, not
console.log(ordNumber).

To opt a call out of specialization, write this before it on the same line, or
on a comment line directly above:
  // @no-specialize`,
  seeAlso: "https://typesugar.org/errors/TS9602",
};

// ============================================================================
// Error Catalog: Import/Module Resolution (9700-9799)
// ============================================================================

export const TS9701: DiagnosticDescriptor = {
  code: 9701,
  severity: "error",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate: "Did you mean to import '{suggestion}' from '{module}'?",
  explanation: `An unresolved identifier matches a known typeclass or extension.

The symbol exists but isn't imported. Add the suggested import
to resolve this error.`,
  seeAlso: "https://typesugar.org/errors/TS9701",
};

export const TS9702: DiagnosticDescriptor = {
  code: 9702,
  severity: "warning",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate: "Operator `{operator}` on {type} is not rewritten in explicit mode",
  explanation: `Reserved: not emitted. It belonged to the "explicit" resolution mode,
which typesugar doesn't have (the config's resolution.mode is not read; see PEP-052).

An operator on a type with an instance is rewritten only in a file that
activates the typeclass's operator syntax, e.g.
  import "@typesugar/std/syntax/eq/ops";
Without that import the operator stays native and TS9804 says which import to add.`,
  seeAlso: "https://typesugar.org/errors/TS9702",
};

export const TS9703: DiagnosticDescriptor = {
  code: 9703,
  severity: "error",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate: "Ambiguous resolution: both '{source1}' and '{source2}' provide '{symbol}'",
  explanation: `Multiple imports provide the same symbol, creating ambiguity.

Solutions:
1. Use explicit imports to disambiguate
2. Alias one of the imports: import { x as y } from "..."`,
  seeAlso: "https://typesugar.org/errors/TS9703",
};

export const TS9704: DiagnosticDescriptor = {
  code: 9704,
  severity: "warning",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate:
    "macro package '{package}' could not be resolved or loaded; its macros will not be expanded",
  explanation: `The file imports a package that declares typesugar macros, but its macros could
not be loaded, so calls to them are left unexpanded. Either the package could not be
resolved from the importing file (it is not installed in this project), or its macro
entry was found but threw while loading. The warning names which.

Solutions:
1. Install the package in the project that imports it (\`pnpm add <package>\`)
2. If loading failed, fix or update the package; the warning includes the error
3. If the package is imported by a relative path, check the path and its build output`,
  seeAlso: "https://typesugar.org/errors/TS9704",
};

export const TS9705: DiagnosticDescriptor = {
  code: 9705,
  severity: "warning",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate:
    'This file uses typesugar but has no `import "typesugar/required";`, so a build that skips the transformer would not fail',
  explanation: `The transformer changed this file, so the file doesn't work without it. Its source is
still valid TypeScript, though: a build or a script that skips the transformer compiles it,
and it goes wrong at run time.

Add the guard as the file's first import:

  import "typesugar/required";

The transformer removes the import. In a file that was not transformed it stays, and since
the module has no JavaScript, the bundler fails on it, or Node does when it loads the file
(as when a bundler leaves \`typesugar\` external).

A file needs the guard only if it doesn't load another guarded source file of the project
(directly or through other files), because that file already fails for it. An import used
only for types doesn't count, and neither does an installed package.

A package that can't depend on \`typesugar\` can write \`import "@typesugar/core/required";\`.

To turn the warning off for a project, set \`requiredGuard: "off"\` in typesugar.config.ts.`,
  seeAlso: "https://typesugar.org/errors/TS9705",
};

export const TS9706: DiagnosticDescriptor = {
  code: 9706,
  severity: "error",
  category: DiagnosticCategory.Internal,
  messageTemplate: "TypeScript {version}'s type checker couldn't answer a macro: {reason}",
  explanation: `In a project on TypeScript 7.1 or later, typesugar asks the project's own TypeScript to check the
expanded code and, with \`checker: "project"\` in typesugar's configuration, to answer macros.
It couldn't do one of these, and typesugar doesn't guess: a macro would generate wrong code from
a wrong answer. What was written for this run may be incomplete.

For the check of the expanded code, the message is "TypeScript {version} couldn't check the
expanded code: {reason}".

The usual reasons are:
- TypeScript 7's process ended, for example because the machine ran out of memory
- a macro uses a part of TypeScript 6's checker that TypeScript 7 doesn't have
- the two versions read a file differently

Solutions:
1. If it happened to a macro, remove \`checker: "project"\` from typesugar's configuration: macros
   then ask TypeScript 6
2. Run the command again, and report it at https://github.com/typesugar/typesugar/issues, with the
   message, if it comes back`,
  seeAlso: "https://typesugar.org/errors/TS9706",
};

export const TS9707: DiagnosticDescriptor = {
  code: 9707,
  severity: "error",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate:
    "macro package '{package}' can't be used: the definition of {macros}, there or in a package that it loads, has no `module`. Add the package that exports it, as in `module: \"my-macros\"`",
  explanation: `A file's imports decide what its names mean. A macro definition without a \`module\`
doesn't say which import it belongs to: matched by its name alone, it would also run for
another package's function of that name. So typesugar refuses it.

The author of the definition adds the package that exports the macro's name. For a
project's own macros, that is the \`name\` in its package.json:

  export const myMacro = defineExpressionMacro({
    name: "myMacro",
    module: "my-macros",
    expand(ctx, call, args) { ... },
  });

If the name is exported under another name, say that too: \`exportName\`. The definers with
arguments of their own take the module last: \`defineSyntaxMacro(name, options, "my-macros")\`,
\`defineRewrite(name, pattern, expand, "my-macros")\` and
\`defineCustomDerive(name, callback, { module: "my-macros" })\`.

A labeled-block macro has a \`syntaxModule\` instead, which exports its labels.

\`globalRegistry.register\` throws the same error, so a test of the macro shows it too.

If the source of your macro package says the \`module\` and the error stays, its built macros file is
from before that: delete the file that the error names, and build the package again.`,
  seeAlso: "https://typesugar.org/errors/TS9707",
};

export const TS9708: DiagnosticDescriptor = {
  code: 9708,
  severity: "warning",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate:
    "'{package}' comes with version {imported} of @typesugar/macros here, but the typesugar that runs is version {running}, and it runs its own macros",
  explanation: `Where a project has two versions of a macro package, each file runs the macros of the version
that it imports. \`@typesugar/macros\`, which has the macros of the \`typesugar\` package, is the
exception: its macros are part of the transformer. So this file is checked against the types of one
version, and its macros are expanded by another.

Solutions:
1. Run the typesugar that is installed in the project, with \`npx typesugar\`, not a global one
2. Install one version of typesugar and all \`@typesugar/*\` packages. \`typesugar doctor --verbose\`
   lists the versions that are loaded, and where they are`,
  seeAlso: "https://typesugar.org/errors/TS9708",
};

export const TS9709: DiagnosticDescriptor = {
  code: 9709,
  severity: "error",
  category: DiagnosticCategory.ImportResolution,
  messageTemplate:
    "TypeScript skipped {tag} here{others}, so typesugar can't see it. Build with `typesugar build`",
  explanation: `typesugar reads tags such as \`/** @derive(Eq) */\` from what TypeScript parsed. The \`tsc\`
command parses only the JSDoc comments that have \`@see\` or \`@link\`. ts-patch turns that off for
typesugar when it makes a program that has typesugar's \`transform\` plugin, but \`tsc\` can have
parsed the file before that. The JavaScript is then wrong: a derive or an instance is missing,
or an operator is left as it is.

\`typesugar build\` and \`typesugar watch\` read all tags. To stay with a ts-patched \`tsc\`:
- if you added the plugin to tsconfig.json while \`--watch\` was running, start the watch again
- with \`tsc -b\`, add the plugin to the tsconfig.json of every project in the build. A project
  without it that is built first leaves its packages' \`.d.ts\` files without tags for the next

TypeScript keeps the error and the wrong output in its \`.tsbuildinfo\` file, and comes back with
them. So also build once with \`tspc -b --force\` (\`tsc -b --force\` after \`ts-patch install\`).
Without \`-b\`, in a project with \`incremental\` or \`composite\`, delete the \`.tsbuildinfo\` file.`,
  seeAlso: "https://typesugar.org/errors/TS9709",
};

// ============================================================================
// Error Catalog: Operator System (9800-9899)
// ============================================================================

export const TS9800: DiagnosticDescriptor = {
  code: 9800,
  severity: "error",
  category: DiagnosticCategory.Operator,
  messageTemplate: "Operator '{operator}' cannot be overloaded with @operator",
  explanation: `Certain operators have fixed semantics and cannot be overloaded:
- Assignment operators (=, +=, etc.)
- Logical operators (&&, ||)
- Comma operator (,)

Use method calls or alternative patterns for these operations.`,
  seeAlso: "https://typesugar.org/errors/TS9800",
};

export const TS9801: DiagnosticDescriptor = {
  code: 9801,
  severity: "error",
  category: DiagnosticCategory.Operator,
  messageTemplate: "Binary operator '{operator}' requires exactly 1 parameter (the right operand)",
  explanation: `Operator methods follow the pattern: left.operator(right)

Correct:
  @operator("+")
  add(other: Vector): Vector { ... }  // 1 param for right side

Incorrect:
  @operator("+")
  add(a: Vector, b: Vector): Vector { ... }  // Too many params`,
  seeAlso: "https://typesugar.org/errors/TS9801",
};

export const TS9802: DiagnosticDescriptor = {
  code: 9802,
  severity: "error",
  category: DiagnosticCategory.Operator,
  messageTemplate:
    "Operator '{operator}' is handled by the preprocessor and cannot be registered with @operator",
  explanation: `Custom operators like |>, ::, and <| are transformed at the lexical level by the preprocessor.

They cannot be registered with @operator because @operator is for standard JavaScript operators.

To overload an operator for your own type:
- Annotate a typeclass method with @op (e.g. /** @op + */ add(b: A): A)
- Provide an instance (/** @impl Typeclass<Type> */ or @derive) so the transformer can resolve the operator to that method`,
  seeAlso: "https://typesugar.org/errors/TS9802",
};

export const TS9803: DiagnosticDescriptor = {
  code: 9803,
  severity: "warning",
  category: DiagnosticCategory.Operator,
  messageTemplate: "Operator '{operator}' has no registered overload for the operand type",
  explanation: `The transformer encountered an operator expression it cannot resolve:
- No typeclass method is annotated with @op for this operator on the operand type
- No instance (@impl or @derive) provides that behavior for the type

The expression will be left as-is, which may cause a type or runtime error.

To overload an operator, annotate a typeclass method with @op and provide an instance (@impl or @derive):
  /** @op + */
  add(b: A): A { ... }`,
  seeAlso: "https://typesugar.org/errors/TS9803",
};

export const TS9804: DiagnosticDescriptor = {
  code: 9804,
  severity: "warning",
  category: DiagnosticCategory.Operator,
  messageTemplate:
    "Operator '{operator}' on '{type}' matches {typeclass}.{method}, but {typeclass} operator syntax is not activated in this file",
  explanation: `An operator's operand type has an instance, in scope, of a typeclass whose
method carries a matching \`@op\` tag, but the file never imports a module that
activates that typeclass's operator syntax (PEP-052). Operator syntax is opt-in
per file, so the operator was left as native JavaScript, which on an object
almost never does what the expression was written to do (\`a + b\` on two
complex numbers concatenates strings; \`a * b\` gives NaN).

Activate the syntax with a side-effect import of the typeclass's \`/ops\` marker
module, e.g.:

  import "@typesugar/std/syntax/numeric/ops";   // + - * on Numeric types
  import "@typesugar/std/syntax/ord/ops";       // < <= > >= on Ord types

A file that declares the typeclass itself (\`/** @typeclass */\`) is always
activated for it. If the native operator is intended, silence the warning for
one line with a \`// @ts-no-typesugar operators\` comment, or for a whole file
with a \`"use no typesugar operators"\` directive.

This includes \`===\`/\`!==\` and \`==\`/\`!=\` on a type with an Eq instance:
without \`import "@typesugar/std/syntax/eq/ops";\` they compare references, not
structure. If reference equality is what you mean, write \`Object.is(a, b)\`
(negate it for \`!==\`/\`!=\`): it is a call, so it is never rewritten, and it
still compares references after the Eq import is added.`,
  seeAlso: "https://typesugar.org/errors/TS9804",
};

// ============================================================================
// Error Catalog: Contracts (9900-9949)
// ============================================================================

export const TS9901: DiagnosticDescriptor = {
  code: 9901,
  severity: "error",
  category: DiagnosticCategory.Contract,
  messageTemplate:
    "This call breaks a precondition of {callee}: it requires {condition}, but {but}",
  explanation: `The function called has a \`requires:\` block, and what is known at the call shows that one of
its conditions is false. The call fails each time it runs: the function's check throws a
PreconditionError, or, in a build that strips the checks, the function runs with arguments it was
not written for.

\`\`\`typescript
export function clamp(value: number, lo: number, hi: number): number {
  requires: {
    lo <= hi;
  }
  return Math.min(Math.max(value, lo), hi);
}

clamp(level, 100, 0); // TS9901: it requires lo <= hi, but lo is 100 and hi is 0
clamp(level, 0, 100); // fine
\`\`\`

Reported only with \`contracts.proveAtCompileTime\` on, for a call of a function or a static method,
when the arguments are literals, \`comptime\` values, \`const\`s or parameters that nothing assigns.

To fix it, pass arguments that satisfy the condition, or relax the condition if it is stricter than
the function needs. The message lists each fact that it relies on besides the arguments. If one of
them is wrong (a cast to a refined type, say), correct that.

A test that makes the check fail on purpose accepts the error with a comment on the line above:

\`\`\`typescript
// @ts-expect-error clamp requires lo <= hi
expect(() => clamp(5, 100, 0)).toThrow(PreconditionError);
\`\`\`

Where the call is on a line of its own, the comment goes above that line.

Check such a file with \`typesugar check\`. Plain \`tsc\` doesn't run the prover, so it calls the
comment unused.`,
  seeAlso: "https://typesugar.org/errors/TS9901",
};

export const TS9902: DiagnosticDescriptor = {
  code: 9902,
  severity: "warning",
  category: DiagnosticCategory.Contract,
  messageTemplate:
    "Not proven that this call meets a precondition of {callee}: it requires {condition}",
  explanation: `The function called has a \`requires:\` block, and what is known at the call neither proves nor
disproves one of its conditions. The function checks it at run time, as always.

Reported only with \`contracts.warnOnUnprovenCallSite: "warn"\`, which is off by default.

To prove it, test the condition before the call (\`if (lo <= hi) clamp(value, lo, hi)\`), or give the
argument a refined type. The arguments must be literals, \`comptime\` values, \`const\`s or parameters
that nothing assigns; of any other, nothing is known.`,
  seeAlso: "https://typesugar.org/errors/TS9902",
};

// ============================================================================
// Error Catalog: Internal Errors (9950-9999)
// ============================================================================

export const TS9999: DiagnosticDescriptor = {
  code: 9999,
  severity: "error",
  category: DiagnosticCategory.Internal,
  messageTemplate: "Internal error: {message}",
  explanation: `This is an internal error in typesugar that should not happen.

Please report this issue at https://github.com/typesugar/typesugar/issues with:
- The error message
- A minimal reproduction
- Your typesugar version`,
  seeAlso: "https://github.com/typesugar/typesugar/issues",
};

// ============================================================================
// Error Code Registry
// ============================================================================

/** All registered diagnostic descriptors by code */
export const DIAGNOSTIC_CATALOG: Map<number, DiagnosticDescriptor> = new Map([
  // Typeclass Resolution (9001-9099)
  [9001, TS9001],
  [9002, TS9002],
  [9003, TS9003],
  [9004, TS9004],
  [9005, TS9005],
  [9006, TS9006],
  [9007, TS9007],
  [9008, TS9008],
  [9009, TS9009],
  [9010, TS9010],
  [9011, TS9011],
  [9012, TS9012],
  [9013, TS9013],
  [9014, TS9014],
  [9015, TS9015],
  [9016, TS9016],
  [9017, TS9017],
  [9018, TS9018],

  // Coherence Checking (9050-9059)
  [9050, TS9050],
  [9051, TS9051],
  [9052, TS9052],
  [9053, TS9053],
  [9054, TS9054],

  // Import Suggestions (9060-9069)
  [9060, TS9060],
  [9061, TS9061],
  [9062, TS9062],
  [9063, TS9063],

  // Derive Failures (9100-9199)
  [9101, TS9101],
  [9102, TS9102],
  [9103, TS9103],
  [9104, TS9104],
  [9105, TS9105],
  [9106, TS9106],
  [9107, TS9107],
  [9109, TS9109],

  // Macro Syntax (9200-9299)
  [9201, TS9201],
  [9202, TS9202],
  [9203, TS9203],
  [9204, TS9204],
  [9205, TS9205],
  [9206, TS9206],
  [9207, TS9207],
  [9208, TS9208],
  [9209, TS9209],
  [9210, TS9210],
  [9211, TS9211],
  [9212, TS9212],
  [9213, TS9213],
  [9214, TS9214],
  [9215, TS9215],
  [9216, TS9216],
  [9217, TS9217],
  [9218, TS9218],
  [9219, TS9219],
  [9220, TS9220],
  [9222, TS9222],
  [9223, TS9223],
  [9224, TS9224],
  [9225, TS9225],
  [9226, TS9226],
  [9227, TS9227],
  [9228, TS9228],
  [9229, TS9229],
  [9230, TS9230],
  [9231, TS9231],
  [9232, TS9232],
  [9233, TS9233],
  [9234, TS9234],
  [9235, TS9235],
  [9236, TS9236],
  [9238, TS9238],

  // HKT Issues (9300-9399)
  [9301, TS9301],
  [9302, TS9302],
  [9303, TS9303],
  [9304, TS9304],
  [9305, TS9305],

  // Extension Methods (9400-9499)
  [9401, TS9401],

  // Comptime (9500-9599)
  [9501, TS9501],
  [9502, TS9502],

  // Specialization (9600-9699)
  [9602, TS9602],

  // Import/Module Resolution (9700-9799)
  [9701, TS9701],
  [9702, TS9702],
  [9703, TS9703],
  [9704, TS9704],
  [9705, TS9705],
  [9706, TS9706],
  [9707, TS9707],
  [9708, TS9708],
  [9709, TS9709],

  // Operator System (9800-9899)
  [9800, TS9800],
  [9801, TS9801],
  [9802, TS9802],
  [9803, TS9803],
  [9804, TS9804],

  // Contracts (9900-9949)
  [9901, TS9901],
  [9902, TS9902],

  // Internal Errors (9950-9999)
  [9999, TS9999],
]);

/**
 * Get a diagnostic descriptor by code.
 */
export function getDiagnosticDescriptor(code: number): DiagnosticDescriptor | undefined {
  return DIAGNOSTIC_CATALOG.get(code);
}

/**
 * Get all diagnostic descriptors for a category.
 */
export function getDiagnosticsByCategory(category: DiagnosticCategory): DiagnosticDescriptor[] {
  return Array.from(DIAGNOSTIC_CATALOG.values()).filter((d) => d.category === category);
}

// ============================================================================
// Utility: Convert RichDiagnostic to Legacy MacroDiagnostic
// ============================================================================

import type { MacroDiagnostic } from "./types.js";

/** The ways out that a diagnostic's help gives. An indented line goes on with the one before. */
export function helpLines(help: string): string[] {
  return help.split(/\n(?=\S)/);
}

/**
 * Convert a RichDiagnostic to the legacy MacroDiagnostic format.
 * Used for backward compatibility.
 */
export function richToLegacyDiagnostic(rich: RichDiagnostic): MacroDiagnostic {
  let message = `[TS${rich.code}] ${rich.message}`;

  if (rich.notes.length > 0) {
    message += "\n" + rich.notes.map((n) => `  = note: ${n}`).join("\n");
  }

  if (rich.help) {
    message += helpLines(rich.help)
      .map((line) => `\n  = help: ${line}`)
      .join("");
  }

  return {
    severity: rich.severity,
    message,
    node: rich.primarySpan?.node,
    code: rich.code,
    suggestion: rich.suggestions.length > 0 ? rich.suggestions[0].replacement : undefined,
    data: diagnosticDataFromRich(rich),
  };
}

// ============================================================================
// CLI Renderer: Rust-Style Error Output
// ============================================================================

/**
 * ANSI color codes for terminal output.
 * Set NO_COLOR or TYPESUGAR_NO_COLOR to disable.
 */
const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  magenta: "\x1b[35m",
} as const;

/**
 * Check if color output should be enabled.
 */
function colorsEnabled(): boolean {
  if (typeof process === "undefined") return false;
  const env = process.env;
  return !env.NO_COLOR && !env.TYPESUGAR_NO_COLOR && env.FORCE_COLOR !== "0";
}

type ColorFn = (text: string, ...styles: (keyof typeof COLORS)[]) => string;

/**
 * Make a colorizer. `enabled` is the caller's `colors` option; when it is
 * undefined, color follows the environment (NO_COLOR etc.). (Deep review
 * core #49: the `colors` option used to be ignored.)
 */
function makeColor(enabled: boolean | undefined): ColorFn {
  const on = enabled ?? colorsEnabled();
  return (text, ...styles) => {
    if (!on) return text;
    const prefix = styles.map((s) => COLORS[s]).join("");
    return `${prefix}${text}${COLORS.reset}`;
  };
}

/**
 * Get the severity color.
 */
function severityColor(severity: "error" | "warning" | "info"): "red" | "yellow" | "cyan" {
  switch (severity) {
    case "error":
      return "red";
    case "warning":
      return "yellow";
    case "info":
      return "cyan";
  }
}

/**
 * Get line and column from a node's position.
 */
function getLineAndColumn(
  sourceFile: ts.SourceFile,
  pos: number
): { line: number; column: number } {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(pos);
  return { line: line + 1, column: character + 1 };
}

/**
 * Get the text of a specific line in a source file.
 */
function getLineText(sourceFile: ts.SourceFile, lineNumber: number): string {
  const lines = sourceFile.text.split("\n");
  return lines[lineNumber - 1] ?? "";
}

/**
 * Calculate the width needed for line numbers.
 */
function lineNumberWidth(maxLine: number): number {
  return Math.max(3, String(maxLine).length);
}

/**
 * Format a line number with padding.
 */
function formatLineNumber(lineNum: number, width: number): string {
  return String(lineNum).padStart(width, " ");
}

/**
 * Create an underline annotation string.
 */
function createUnderline(startColumn: number, length: number, char: string = "^"): string {
  const padding = " ".repeat(startColumn - 1);
  const underline = char.repeat(Math.max(1, length));
  return padding + underline;
}

/**
 * Options for CLI rendering.
 */
export interface CLIRenderOptions {
  /** Whether to use colors (default: auto-detect) */
  colors?: boolean;
  /** Maximum number of context lines before/after the error (default: 2) */
  contextLines?: number;
  /** Whether to show the explanation (default: false) */
  showExplanation?: boolean;
}

/**
 * Render a RichDiagnostic to CLI output in Rust-style format.
 *
 * @example Output:
 * ```
 * error[TS9001]: No instance found for `Eq<Point>`
 *   --> src/example.ts:15:10
 *    |
 * 14 |   interface Point { x: number; y: number }
 * 15 |   p1 === p2
 *    |      ^^^ Eq<Point> is required here
 *    |
 *    = note: Auto-derivation requires Eq instances for all fields
 *    = help: Add @derive(Eq) to Point
 * ```
 */
export function renderDiagnosticCLI(
  diagnostic: RichDiagnostic,
  options: CLIRenderOptions = {}
): string {
  const { contextLines = 2, showExplanation = false } = options;
  const color = makeColor(options.colors);

  const lines: string[] = [];
  const severityStr = diagnostic.severity;
  const severityClr = severityColor(severityStr);

  // Header line: error[TS9001]: message
  const header = `${color(severityStr, "bold", severityClr)}${color(`[TS${diagnostic.code}]`, "bold", severityClr)}: ${color(diagnostic.message, "bold")}`;
  lines.push(header);

  // A synthetic (macro-generated) node has no position: show the file only and
  // skip the source excerpt rather than throwing (deep review core #49).
  const primaryHasPosition =
    diagnostic.primarySpan !== undefined && !isSyntheticNode(diagnostic.primarySpan.node);

  // Location line: --> file:line:column
  if (diagnostic.primarySpan) {
    const { node, sourceFile } = diagnostic.primarySpan;
    const fileName = sourceFile.fileName;
    if (primaryHasPosition) {
      const { line, column } = getLineAndColumn(sourceFile, node.getStart(sourceFile));
      lines.push(`  ${color("-->", "blue")} ${fileName}:${line}:${column}`);
    } else {
      lines.push(`  ${color("-->", "blue")} ${fileName} (macro-generated code)`);
    }
  }

  // Source context with annotations
  if (diagnostic.primarySpan && primaryHasPosition) {
    const { node, sourceFile } = diagnostic.primarySpan;
    const startPos = getLineAndColumn(sourceFile, node.getStart(sourceFile));
    const endPos = getLineAndColumn(sourceFile, node.getEnd());

    const minLine = Math.max(1, startPos.line - contextLines);
    const maxLine = endPos.line + contextLines;
    const numWidth = lineNumberWidth(maxLine);
    const gutter = " ".repeat(numWidth);

    // Empty gutter line
    lines.push(` ${gutter} ${color("|", "blue")}`);

    // Source lines with annotations
    for (let lineNum = minLine; lineNum <= maxLine; lineNum++) {
      const lineText = getLineText(sourceFile, lineNum);
      const lineNumStr = formatLineNumber(lineNum, numWidth);
      lines.push(` ${color(lineNumStr, "blue")} ${color("|", "blue")} ${lineText}`);

      // Primary span annotation
      if (lineNum >= startPos.line && lineNum <= endPos.line) {
        // Calculate span on this line
        const lineStartCol = lineNum === startPos.line ? startPos.column : 1;
        const lineEndCol = lineNum === endPos.line ? endPos.column : lineText.length + 1;
        const spanLength = Math.max(1, lineEndCol - lineStartCol);

        const underline = createUnderline(lineStartCol, spanLength, "^");
        lines.push(` ${gutter} ${color("|", "blue")} ${color(underline, severityClr)}`);
      }
    }

    // Secondary labels
    for (const label of diagnostic.labels) {
      if (!label.primary && !isSyntheticNode(label.node)) {
        const labelStart = getLineAndColumn(sourceFile, label.node.getStart(sourceFile));
        const labelEnd = getLineAndColumn(sourceFile, label.node.getEnd());

        // If the label is outside the current context, show it separately
        if (labelStart.line < minLine || labelStart.line > maxLine) {
          lines.push(` ${gutter} ${color("|", "blue")}`);
          const labelLineText = getLineText(sourceFile, labelStart.line);
          const labelLineNum = formatLineNumber(labelStart.line, numWidth);
          lines.push(` ${color(labelLineNum, "blue")} ${color("|", "blue")} ${labelLineText}`);

          const spanLength = Math.max(1, labelEnd.column - labelStart.column);
          const underline = createUnderline(labelStart.column, spanLength, "-");
          lines.push(
            ` ${gutter} ${color("|", "blue")} ${color(underline, "blue")} ${color(label.message, "blue")}`
          );
        }
      }
    }

    // Closing gutter line
    lines.push(` ${gutter} ${color("|", "blue")}`);
  }

  // Notes
  for (const note of diagnostic.notes) {
    lines.push(`   ${color("= note:", "bold")} ${note}`);
  }

  // Help
  if (diagnostic.help) {
    for (const line of helpLines(diagnostic.help)) {
      lines.push(`   ${color("= help:", "bold", "green")} ${line}`);
    }
  }

  // Suggestions
  for (const suggestion of diagnostic.suggestions) {
    lines.push(`   ${color("= suggestion:", "bold", "cyan")} ${suggestion.description}`);
    if (suggestion.replacement) {
      const replacementLines = suggestion.replacement.split("\n");
      for (const repLine of replacementLines) {
        lines.push(`     ${color("+", "green")} ${repLine}`);
      }
    }
  }

  // Explanation (if requested)
  if (showExplanation && diagnostic.explanation) {
    lines.push("");
    lines.push(color("Explanation:", "bold"));
    for (const expLine of diagnostic.explanation.split("\n")) {
      lines.push(`  ${expLine}`);
    }
  }

  // See also link
  if (diagnostic.seeAlso) {
    lines.push("");
    lines.push(`For more information, see: ${color(diagnostic.seeAlso, "cyan")}`);
  }

  return lines.join("\n");
}
