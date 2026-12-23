/** Custom scalars, typed through the `Scalars` interface users extend (PEP-067, Decision 3). */

import { isScalarType, isSpecifiedScalarType, type GraphQLSchema } from "graphql";
import * as ts from "typescript";
import { isSyntheticNode, type MacroContext } from "@typesugar/core";
import type { SchemaSite } from "@typesugar/schema-provider";

export const MODULE = "@typesugar/graphql";

/**
 * `Scalars extends { project: { Name: infer T } } ? T : unknown`. It refers to
 * the interface rather than copying the mapping, so a mapping added later
 * applies at the next type check without re-expanding. Indexing the interface
 * would be an error for a scalar that isn't mapped.
 */
export function scalarType(f: ts.NodeFactory, project: string, scalar: string): ts.TypeNode {
  const property = (name: string, type: ts.TypeNode) =>
    f.createTypeLiteralNode([
      f.createPropertySignature(undefined, f.createStringLiteral(name), undefined, type),
    ]);
  return f.createParenthesizedType(
    f.createConditionalTypeNode(
      exportedType(f, "Scalars"),
      property(
        project,
        property(scalar, f.createInferTypeNode(f.createTypeParameterDeclaration(undefined, "T")))
      ),
      f.createTypeReferenceNode("T"),
      f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
    )
  );
}

/**
 * `import("@typesugar/graphql").name`. An import type is erased whatever the
 * compiler options and can't collide with a name in the file, where an import
 * declaration would have to be marked type-only and aliased.
 */
export function exportedType(
  f: ts.NodeFactory,
  name: string,
  typeArguments?: readonly ts.TypeNode[]
): ts.TypeNode {
  return f.createImportTypeNode(
    f.createLiteralTypeNode(f.createStringLiteral(MODULE)),
    undefined,
    f.createIdentifier(name),
    typeArguments
  );
}

// ---------------------------------------------------------------------------
// The unmapped-scalar warning
// ---------------------------------------------------------------------------

interface Warned {
  readonly fileName: string;
  sourceFile: ts.SourceFile;
  position: number;
}

/** The call site that carries the warning for each project of each config file. */
const warnedAt = new Map<string, Warned>();

/**
 * Warn that some scalar of `project` is unmapped, listing every one its schema
 * declares. One call site carries the warning, and keeps it when its file is
 * expanded again, so an editor doesn't collect a copy per open file.
 */
export function warnUnmappedScalars(
  site: SchemaSite,
  schema: GraphQLSchema,
  { project, configPath }: { project: string; configPath: string },
  used: ReadonlySet<string>
): void {
  const key = `${configPath}\0${project}`;
  const { ctx, node, fileName } = site;
  const known = warnedAt.get(key);
  if (known?.fileName === fileName) {
    // Expanding the carrier, or its file's new version, decides again: another
    // call site can take over once this one has nothing to warn about.
    if (known.sourceFile === ctx.sourceFile && known.position !== node.pos) return;
    warnedAt.delete(key);
  } else if (known && ctx.program.getSourceFile(known.fileName)) {
    return;
  }

  if (used.size === 0) return;
  const mapped = mappedScalars(site.ctx, site.node.tag, project);
  if (!mapped || [...used].every((name) => mapped.has(name))) return;

  warnedAt.set(key, { fileName, sourceFile: ctx.sourceFile, position: node.pos });

  const unmapped = Object.values(schema.getTypeMap())
    .filter((type) => isScalarType(type) && !isSpecifiedScalarType(type) && !mapped.has(type.name))
    .map((type) => type.name)
    .sort();
  ctx.reportWarning(
    node.tag,
    `These GraphQL scalars have no TypeScript type and are typed unknown: ${unmapped.join(", ")}. ` +
      `Map them by extending the Scalars interface: ` +
      `declare module "${MODULE}" { interface Scalars { ${JSON.stringify(project)}: ` +
      `{ ${unmapped[0]}: string } } }`
  );
}

/**
 * The scalars `Scalars[project]` maps, or undefined if `gql`'s module can't be
 * found. For a call that another macro made it isn't looked for: the checker
 * can't be asked about such a node, and it has no position to warn at.
 */
function mappedScalars(
  ctx: MacroContext,
  tag: ts.Expression,
  project: string
): ReadonlySet<string> | undefined {
  if (isSyntheticNode(tag)) return undefined;
  const checker = ctx.typeChecker;
  const resolve = (symbol: ts.Symbol | undefined) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const declaredIn = resolve(checker.getSymbolAtLocation(tag))?.declarations?.[0].getSourceFile();
  const module = declaredIn && checker.getSymbolAtLocation(declaredIn);
  const scalars =
    module && resolve(checker.getExportsOfModule(module).find((e) => e.name === "Scalars"));
  if (!scalars) return undefined;
  const forProject = checker.getDeclaredTypeOfSymbol(scalars).getProperty(project);
  if (!forProject) return new Set();
  const names = checker.getTypeOfSymbolAtLocation(forProject, tag).getProperties();
  return new Set(names.map((property) => property.name));
}
