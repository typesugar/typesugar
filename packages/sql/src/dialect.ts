/**
 * SQL dialects — placeholder style and identifier quoting.
 *
 * ## Decision (2026-10 review, SQL-10 / SQL-11)
 *
 * Every renderer in this package (`Fragment.query`, `TypedFragment.query`,
 * `TypedQuery.toSql()`, `TypedUpdate.toSql()`, `SelectBuilder.build()`, both
 * Transactors) goes through ONE function, {@link renderFragment}, and takes the
 * placeholder style from a {@link SqlDialect}. The default everywhere is
 * **Postgres** (`$1, $2, …`), which is what the docs always showed. MySQL and
 * SQLite use `?`. Pass a dialect (object or name) to the renderer. A Transactor takes
 * it from its driver's instance.
 *
 * Identifiers are never parameterised (no SQL driver supports that), so:
 *
 * - `Fragment.ident(name)` / `quoteIdent` QUOTE an identifier for the dialect:
 *   `"name"` (Postgres, SQLite — ANSI) or `` `name` `` (MySQL), with the quote
 *   character doubled inside the name. Dotted names quote each part. A fragment
 *   keeps the bare name and is quoted when it is rendered, so it always gets
 *   the renderer's dialect (see {@link DialectText}). Quoting for the wrong one is
 *   an injection: MySQL reads `"…"` as a string with backslash escapes.
 * - APIs that take a column/table name as a plain string (`Fragment.inList`,
 *   `Fragment.set`, `inListTyped`, `setTyped`, the `select()` builder,
 *   `executeWithKeys` columns) do NOT quote (quoting would change Postgres
 *   case-folding of existing unquoted names). They VALIDATE instead, via
 *   {@link assertSafeIdentifier}: a plain identifier (optionally dotted) passes
 *   through unchanged; anything else throws, a quoted name included. For an
 *   unusual name they take a `Fragment.ident()` in place of the string, except
 *   `setTyped`, whose names come from its `Write`.
 *
 * @module
 */

import { scanSql } from "./sql-text.js";

/** A SQL dialect: how to render bound-parameter placeholders and quote identifiers. */
export interface SqlDialect {
  readonly name: string;
  /** Placeholder for the parameter at 1-based position `index`. */
  placeholder(index: number): string;
  /** Quote a single identifier part (no dots). */
  quoteIdentPart(part: string): string;
  /** The LIMIT to write before an OFFSET that has none, for a dialect that needs one. */
  readonly noLimit?: string;
  /** Set if a BEGIN commits the transaction that is open, where others refuse it or ignore it. */
  readonly beginCommits?: boolean;
}

/** PostgreSQL — `$1, $2, …` placeholders, `"double quoted"` identifiers. */
export const postgres: SqlDialect = {
  name: "postgres",
  placeholder: (i) => `$${i}`,
  quoteIdentPart: (p) => `"${p.replace(/"/g, '""')}"`,
};

/** MySQL / MariaDB — `?` placeholders, `` `backtick` `` identifiers. */
export const mysql: SqlDialect = {
  name: "mysql",
  placeholder: () => "?",
  quoteIdentPart: (p) => `\`${p.replace(/`/g, "``")}\``,
  noLimit: "18446744073709551615",
  beginCommits: true,
};

/** SQLite — `?` placeholders, `"double quoted"` identifiers. */
export const sqlite: SqlDialect = {
  name: "sqlite",
  placeholder: () => "?",
  quoteIdentPart: (p) => `"${p.replace(/"/g, '""')}"`,
  noLimit: "-1",
};

/** Built-in dialects by name. */
export const dialects = { postgres, mysql, sqlite } as const;

/** A dialect object, or the name of a built-in one. */
export type DialectLike = SqlDialect | keyof typeof dialects;

/** The default dialect used when none is given. */
export const defaultDialect: SqlDialect = postgres;

/** Resolve a {@link DialectLike} (or undefined → the default) to a dialect object. */
export function resolveDialect(d: DialectLike | undefined): SqlDialect {
  if (d === undefined) return defaultDialect;
  if (typeof d === "string") {
    const found = dialects[d];
    if (!found) throw new Error(`Unknown SQL dialect: ${String(d)}`);
    return found;
  }
  return d;
}

/**
 * Quote an identifier for a dialect. `schema.table` quotes each part
 * (`"schema"."table"`); quote characters inside a part are doubled.
 */
export function quoteIdent(name: string, dialect?: DialectLike): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("SQL identifier must be a non-empty string");
  }
  const d = resolveDialect(dialect);
  return name
    .split(".")
    .map((part) => d.quoteIdentPart(part))
    .join(".");
}

const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_$]*(\.[A-Za-z_][A-Za-z0-9_$]*)*$/;

/**
 * True if `name` is a plain identifier (letters/digits/_/$, optionally dotted).
 * A quoted name is not: whether `"a\""` is one name or a string that ends early
 * depends on the server (MySQL reads `\"` as an escape), so no check made here
 * would hold for every dialect.
 */
export function isSafeIdentifier(name: string): boolean {
  return typeof name === "string" && SAFE_IDENT.test(name);
}

/**
 * Throw unless `name` is a plain identifier. Used by every
 * API that splices a caller-supplied column/table name into SQL text, so a
 * request-controlled key like `"name = 'x' --"` can't inject SQL.
 */
export function assertSafeIdentifier(name: string, what = "identifier"): string {
  if (!isSafeIdentifier(name)) {
    throw new Error(
      `Unsafe SQL ${what}: ${JSON.stringify(name)}. Identifiers are not parameterised; ` +
        `use a plain name (letters, digits, _, optionally dotted) or pass Fragment.ident(name), which quotes it.`
    );
  }
  return name;
}

/** Brand on Fragment / TypedFragment. A symbol, so no parsed request body can carry it. */
export const FRAGMENT_BRAND: unique symbol = Symbol.for("@typesugar/sql/fragment");

/**
 * A `Fragment` or `TypedFragment`, by its brand: its segments are SQL text, so an
 * object that only has the same shape is not one.
 * `segments.length === params.length + 1`; a param that is itself fragment-like
 * is inlined (its SQL spliced in, its params renumbered) when rendered, and a
 * {@link DialectText} is written out for the dialect. So `params` can hold more
 * than the bound values; those are what `render()` returns.
 */
export interface FragmentLike {
  readonly [FRAGMENT_BRAND]: true;
  readonly segments: readonly string[];
  readonly params: readonly unknown[];
}

const DIALECT_TEXT = Symbol.for("@typesugar/sql/dialect-text");

/**
 * SQL text that depends on the dialect, such as a quoted identifier. It sits in
 * a fragment's `params`, as a nested fragment does, so everything that combines
 * fragments carries it along; the renderer writes it out and never binds it.
 * Recognised by a symbol, which no parsed request body can carry.
 */
export class DialectText {
  readonly [DIALECT_TEXT] = true;
  constructor(readonly render: (dialect: SqlDialect) => string) {}
}

function isDialectText(v: unknown): v is DialectText {
  return (
    typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[DIALECT_TEXT] === true
  );
}

export function isFragmentLike(v: unknown): v is FragmentLike {
  return (
    typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[FRAGMENT_BRAND] === true
  );
}

/** Throw unless `v` is a fragment. Every API that splices `v`'s segments into SQL calls this first. */
export function assertFragment(v: unknown, what: string): asserts v is FragmentLike {
  if (!isFragmentLike(v)) {
    throw new TypeError(
      `${what} must be a fragment, got ${v === null ? "null" : typeof v}: write it as ` +
        "sql`...`, or as Fragment.raw(text) for SQL text you control"
    );
  }
}

/** Whether `f` renders to text that ends in a line comment, which would swallow what follows. */
export function endsInLineComment(f: FragmentLike): boolean {
  const text = sqlTextOf(f);
  return /--|#/.test(text) && scanSql(text).endsInLineComment;
}

/** `f`'s SQL text with nested fragments inlined and every other parameter as `?`. */
function sqlTextOf(f: FragmentLike): string {
  return f.segments
    .map((s, i) => {
      if (i === f.segments.length - 1) return s;
      const p = f.params[i];
      return s + (isFragmentLike(p) ? sqlTextOf(p) : "?");
    })
    .join("");
}

/**
 * Joins SQL text, parameters and fragments into one fragment's segments. A newline
 * goes in where a fragment ends in a line comment and more follows.
 */
export class SegmentBuilder {
  readonly segments: string[] = [""];
  readonly params: unknown[] = [];
  private afterComment = false;

  text(text: string): this {
    if (text !== "") {
      this.segments[this.segments.length - 1] += closeComment(this.afterComment, text);
      this.afterComment = false;
    }
    return this;
  }

  /** A space, or the newline if one is due. */
  space(): this {
    return this.text(this.afterComment ? "\n" : " ");
  }

  param(value: unknown): this {
    if (this.afterComment) this.text("\n");
    this.params.push(value);
    this.segments.push("");
    return this;
  }

  fragment(f: FragmentLike): this {
    assertWellFormed(f);
    f.segments.forEach((segment, i) => {
      this.text(segment);
      if (i < f.params.length) this.param(f.params[i]);
    });
    if (endsInLineComment(f)) this.afterComment = true;
    return this;
  }
}

function closeComment(afterComment: boolean, text: string): string {
  return afterComment && !text.startsWith("\n") ? "\n" + text : text;
}

function assertWellFormed({ segments, params }: FragmentLike): void {
  if (segments.length !== params.length + 1) {
    throw new Error(
      `Malformed SQL fragment: ${segments.length} segments for ${params.length} params ` +
        `(expected segments.length === params.length + 1)`
    );
  }
}

/**
 * Render segments + params to `{ text, params }` for a dialect.
 *
 * Nested fragment params are rendered recursively with a running parameter
 * index (no regex renumbering of already-rendered text — SQL-16), so a `$1`
 * inside a string literal or comment is never touched.
 */
export function renderFragment(
  frag: FragmentLike,
  dialect?: DialectLike
): { text: string; params: unknown[] } {
  assertFragment(frag, "The SQL to render");
  const d = resolveDialect(dialect);
  const out: Rendering = { text: "", params: [], afterComment: false };
  renderInto(frag, d, out);
  return { text: out.text, params: out.params };
}

interface Rendering {
  text: string;
  params: unknown[];
  /** The last fragment inlined ended in a line comment: a newline comes before more text. */
  afterComment: boolean;
}

function emit(out: Rendering, text: string): void {
  if (text === "") return;
  out.text += closeComment(out.afterComment, text);
  out.afterComment = false;
}

function renderInto(frag: FragmentLike, d: SqlDialect, out: Rendering): void {
  const { segments, params: ps } = frag;
  assertWellFormed(frag);
  for (let i = 0; i < segments.length; i++) {
    emit(out, segments[i]);
    if (i < ps.length) {
      const p = ps[i];
      if (isFragmentLike(p)) {
        renderInto(p, d, out);
        if (endsInLineComment(p)) out.afterComment = true;
      } else if (isDialectText(p)) {
        emit(out, p.render(d));
      } else {
        out.params.push(p);
        emit(out, d.placeholder(out.params.length));
      }
    }
  }
}
