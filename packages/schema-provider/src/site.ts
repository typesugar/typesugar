import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import {
  hashFileOnDisk,
  isWithinDirectory,
  projectRoots,
  tagParts,
  type MacroContext,
} from "@typesugar/core";

/** A file a schema is loaded from. */
export interface SchemaFile {
  readonly path: string;
  readonly text: string;
  /** What `SchemaSite.hash` returns for a file with this text. */
  readonly hash: string;
}

/** Source positions in the call site's file. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * An error in what the user wrote (a query, a config file, a schema). Thrown
 * from any provider function, it is reported at `at`, or at the call site.
 */
export class SchemaError extends Error {
  constructor(
    message: string,
    readonly at?: ts.Node | SourceSpan
  ) {
    super(message);
    this.name = "SchemaError";
  }
}

/** One call site, as a provider sees it. */
export class SchemaSite {
  /**
   * The outermost directory the site may read from: the repository (the nearest
   * directory above the file that holds `.git`), so a package of a monorepo can
   * use a schema or config at its root; without one, the project.
   */
  readonly root: string;

  constructor(
    readonly ctx: MacroContext,
    readonly node: ts.TaggedTemplateExpression
  ) {
    const directory = path.dirname(path.resolve(ctx.sourceFile.fileName));
    this.root = repositoryRoot(directory) ?? enclosingProjectRoot(ctx.program, directory);
  }

  /** The tag's name, `gql` in gql.billing`...`. */
  get tagName(): ts.Identifier {
    return tagParts(this.node.tag)!.base;
  }

  /** The member the tag names, `billing` in gql.billing`...`. */
  get member(): { readonly name: string; readonly node: ts.Node } | undefined {
    return tagParts(this.node.tag)?.member;
  }

  get fileName(): string {
    return path.resolve(this.ctx.sourceFile.fileName);
  }

  /**
   * Resolve a path written in a config file at `directory`. Absolute paths and
   * paths that leave `root` are errors.
   */
  resolve(directory: string, relativePath: string): string {
    if (path.isAbsolute(relativePath)) {
      throw new SchemaError(`"${relativePath}" is an absolute path. Use a relative one.`);
    }
    const resolved = path.resolve(directory, relativePath);
    if (!isWithinDirectory(this.root, resolved)) {
      throw new SchemaError(`"${relativePath}" is outside "${this.root}".`);
    }
    return resolved;
  }

  /**
   * The content hash of a file, undefined if it can't be read. Either way the
   * call site depends on the file from now on: changing, creating or deleting
   * it re-expands the call.
   */
  hash(absolutePath: string): string | undefined {
    this.ctx.addDependency(absolutePath);
    return hashFileOnDisk(absolutePath);
  }

  /** Read a file, making the call site depend on it as `hash` does. */
  read(absolutePath: string): SchemaFile {
    this.ctx.addDependency(absolutePath);
    try {
      const bytes = fs.readFileSync(absolutePath);
      const hash = createHash("sha1").update(bytes).digest("hex");
      return { path: absolutePath, text: bytes.toString("utf8"), hash };
    } catch {
      throw new SchemaError(`Cannot read "${this.displayPath(absolutePath)}".`);
    }
  }

  /** A path for messages: relative to `root`. */
  displayPath(absolutePath: string): string {
    return path.relative(this.root, absolutePath).split(path.sep).join("/");
  }

  reportError(error: SchemaError): void {
    this.ctx.reportError(this.nodeAt(error.at), error.message);
  }

  /**
   * Diagnostics are placed at nodes. For a span inside a template literal there
   * is no node, so this makes one that only carries the positions.
   */
  private nodeAt(at: ts.Node | SourceSpan | undefined): ts.Node {
    if (at === undefined) return this.node.tag;
    if ("kind" in at) return at;
    return ts.setTextRange(ts.factory.createIdentifier(""), { pos: at.start, end: at.end });
  }
}

const repositoryRoots = new Map<string, string | undefined>();

function repositoryRoot(directory: string): string | undefined {
  if (repositoryRoots.has(directory)) return repositoryRoots.get(directory);
  const parent = path.dirname(directory);
  const root = fs.existsSync(path.join(directory, ".git"))
    ? directory
    : parent === directory
      ? undefined
      : repositoryRoot(parent);
  repositoryRoots.set(directory, root);
  return root;
}

function enclosingProjectRoot(program: ts.Program, directory: string): string {
  const enclosing = projectRoots(program, directory).filter((root) =>
    isWithinDirectory(root, directory)
  );
  return enclosing.sort((a, b) => a.length - b.length)[0] ?? directory;
}
