/** Turning a gql template into a checked GraphQL document. */

import {
  GraphQLError,
  Kind,
  NoUnusedFragmentsRule,
  parse,
  Source,
  specifiedRules,
  validate,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
} from "graphql";
import * as path from "node:path";
import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import {
  SchemaError,
  TemplateText,
  type SchemaSite,
  type SourceSpan,
} from "@typesugar/schema-provider";

/**
 * The document at `site`, with the fragments it interpolates, or undefined
 * after reporting what is wrong with it.
 */
export function checkedDocument(schema: GraphQLSchema, site: SchemaSite): DocumentNode | undefined {
  const template = new GraphQLTemplate(site.node, site.ctx.sourceFile);
  // First, since `node(id: ${id})` is better explained as an interpolation
  // than as the syntax error it leaves.
  const fragments = interpolatedFragments(site, site.node);
  const own = parseTemplate(template);
  const document: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [...own.definitions, ...fragments.map((fragment) => fragment.definition)],
  };

  const hasOperation = document.definitions.some((d) => d.kind === Kind.OPERATION_DEFINITION);
  // A template holding only fragments is there to be interpolated elsewhere.
  const rules = hasOperation
    ? specifiedRules
    : specifiedRules.filter((rule) => rule !== NoUnusedFragmentsRule);
  const errors = validate(schema, document, rules);
  for (const error of errors) {
    const from = fragments.find((f) => f.definition.loc?.source === error.source);
    // An error inside an interpolated fragment is reported there too, where
    // the fragment is written; here it belongs to the interpolation.
    site.reportError(
      new SchemaError(error.message, from ? from.interpolation : template.spanOf(error))
    );
  }
  return errors.length > 0 ? undefined : document;
}

// ---------------------------------------------------------------------------
// Template text and positions
// ---------------------------------------------------------------------------

/**
 * A template's text as one GraphQL source. Each interpolation becomes a line
 * break, so it separates tokens as it does in the template.
 */
class GraphQLTemplate {
  readonly source: Source;
  private readonly pieces: { start: number; text: TemplateText }[] = [];

  constructor(node: ts.TaggedTemplateExpression, sourceFile: ts.SourceFile) {
    const { template } = node;
    const literals = ts.isNoSubstitutionTemplateLiteral(template)
      ? [template]
      : [template.head, ...template.templateSpans.map((span) => span.literal)];
    let body = "";
    for (const literal of literals) {
      if (body !== "") body += "\n";
      const text = new TemplateText(literal, sourceFile);
      this.pieces.push({ start: body.length, text });
      body += text.text;
    }
    this.source = new Source(body, "gql");
  }

  /** Where in the TypeScript file `error` is: the node it names, or its token. */
  spanOf(error: GraphQLError): SourceSpan | undefined {
    const loc = error.nodes?.[0]?.loc;
    const start = loc?.start ?? error.positions?.[0];
    if (start === undefined) return undefined;
    const from = this.sourcePosition(start);
    // A field's node includes its selection set; its first token names it.
    const end = loc ? Math.min(loc.end, loc.startToken.end) : start + 1;
    return { start: from, end: Math.max(this.sourcePosition(end), from + 1) };
  }

  private sourcePosition(offset: number): number {
    const piece = this.pieces.filter((candidate) => candidate.start <= offset).at(-1)!;
    return piece.text.sourcePosition(offset - piece.start);
  }
}

function parseTemplate(template: GraphQLTemplate): DocumentNode {
  try {
    return parse(template.source);
  } catch (error) {
    if (!(error instanceof GraphQLError)) throw error;
    throw new SchemaError(error.message, template.spanOf(error));
  }
}

// ---------------------------------------------------------------------------
// Interpolated fragments
// ---------------------------------------------------------------------------

interface InterpolatedFragment {
  readonly definition: FragmentDefinitionNode;
  /** The `${...}` expression that brought it in. */
  readonly interpolation: ts.Expression;
}

/**
 * The fragments `node` interpolates, with those they interpolate in turn, each
 * once. A fragment is found through the checker, by the declaration its name
 * resolves to, in this file or another. Both are source the user wrote, which
 * the program holds in full, so nothing here depends on what this pass has
 * expanded so far.
 */
function interpolatedFragments(
  site: SchemaSite,
  node: ts.TaggedTemplateExpression
): InterpolatedFragment[] {
  const found: InterpolatedFragment[] = [];
  const seen = new Set<ts.Node>([node]);

  const visit = (from: ts.TaggedTemplateExpression, blame?: ts.Expression) => {
    if (ts.isNoSubstitutionTemplateLiteral(from.template)) return;
    for (const { expression } of from.template.templateSpans) {
      const interpolation = blame ?? expression;
      const declared = gqlTemplateOf(site, expression);
      if (!declared) {
        throw new SchemaError(
          "gql can only interpolate a fragment: a const declared as gql`fragment ...`. " +
            "Pass values as GraphQL variables ($name).",
          interpolation
        );
      }
      if (seen.has(declared)) continue;
      seen.add(declared);
      dependOn(site, declared.getSourceFile());

      const template = new GraphQLTemplate(declared, declared.getSourceFile());
      let document: DocumentNode;
      try {
        document = parse(template.source);
      } catch (error) {
        // Reported in full at the fragment itself.
        throw new SchemaError(`This fragment is not valid GraphQL: ${error}`, interpolation);
      }
      for (const definition of document.definitions) {
        if (definition.kind !== Kind.FRAGMENT_DEFINITION) {
          throw new SchemaError("Only fragments can be interpolated.", interpolation);
        }
        found.push({ definition, interpolation });
      }
      visit(declared, interpolation);
    }
  };
  visit(node);
  return found;
}

/** The gql template that `expression` names, by symbol identity. */
function gqlTemplateOf(
  site: SchemaSite,
  expression: ts.Expression
): ts.TaggedTemplateExpression | undefined {
  if (isSyntheticNode(expression) || !ts.isIdentifier(expression)) return undefined;
  const checker = site.ctx.typeChecker;
  const declaration = resolvedSymbol(checker, expression)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) ||
    !declaration.initializer
  ) {
    return undefined;
  }
  let value = declaration.initializer;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value)
  ) {
    value = value.expression;
  }
  if (!ts.isTaggedTemplateExpression(value)) return undefined;
  const tag = resolvedSymbol(checker, site.node.tag);
  return tag !== undefined && resolvedSymbol(checker, value.tag) === tag ? value : undefined;
}

function resolvedSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/**
 * Hosts already re-expand a file when a module it imports changes. A fragment
 * re-exported through another module needs recording.
 */
function dependOn(site: SchemaSite, declaredIn: ts.SourceFile): void {
  const { sourceFile, typeChecker } = site.ctx;
  if (declaredIn === sourceFile) return;
  const importedDirectly = sourceFile.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      typeChecker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration === declaredIn
  );
  if (!importedDirectly) site.ctx.addDependency(path.resolve(declaredIn.fileName));
}
