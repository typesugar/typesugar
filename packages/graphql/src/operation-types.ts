/** The TypeScript types of a document's result and variables, as AST. */

import {
  getNullableType,
  isAbstractType,
  isCompositeType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  Kind,
  SchemaMetaFieldDef,
  typeFromAST,
  TypeMetaFieldDef,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  type GraphQLInputObjectType,
  type GraphQLInputType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import * as ts from "typescript";

/**
 * Input object fields written out per document. Input types that refer to many
 * others (Hasura's `*_bool_exp`) would otherwise expand without a useful bound.
 */
const MAX_INPUT_FIELDS = 2000;

/** The introspection fields of the query type, which `getFields()` leaves out. */
const META_FIELDS = [SchemaMetaFieldDef, TypeMetaFieldDef];

export interface DocumentTypes {
  readonly result: ts.TypeNode;
  readonly variables: ts.TypeNode;
  /** Input object types left as `unknown` because of `MAX_INPUT_FIELDS`. */
  readonly truncatedInputs: ReadonlySet<string>;
}

/**
 * `document` must be valid against `schema`. `customScalar` gives the type of a
 * scalar the schema declares.
 */
export function documentTypes(
  factory: ts.NodeFactory,
  schema: GraphQLSchema,
  document: DocumentNode,
  customScalar: (name: string) => ts.TypeNode
): DocumentTypes {
  const builder = new TypeBuilder(factory, schema, document, customScalar);
  const operation = document.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION);
  if (operation) {
    return {
      result: builder.selections(schema.getRootType(operation.operation)!, [
        { set: operation.selectionSet, conditional: false },
      ]),
      variables: builder.variables(operation),
      truncatedInputs: builder.truncatedInputs,
    };
  }
  const fragment = document.definitions.find((d) => d.kind === Kind.FRAGMENT_DEFINITION)!;
  return {
    result: builder.selections(
      schema.getType(fragment.typeCondition.name.value) as GraphQLCompositeType,
      [{ set: fragment.selectionSet, conditional: false }]
    ),
    variables: builder.noVariables(),
    truncatedInputs: builder.truncatedInputs,
  };
}

/** A selection set, and whether `@include`/`@skip` can leave it out. */
interface Selected {
  readonly set: SelectionSetNode;
  readonly conditional: boolean;
}

interface SelectedField {
  readonly node: FieldNode;
  /** The type the field is selected on, which declares its type. */
  readonly parent: GraphQLCompositeType;
  readonly conditional: boolean;
}

class TypeBuilder {
  readonly truncatedInputs = new Set<string>();
  private readonly fragments = new Map<string, FragmentDefinitionNode>();
  private inputFields = 0;

  constructor(
    private readonly factory: ts.NodeFactory,
    private readonly schema: GraphQLSchema,
    document: DocumentNode,
    private readonly customScalar: (name: string) => ts.TypeNode
  ) {
    for (const definition of document.definitions) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        this.fragments.set(definition.name.value, definition);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Results
  // -------------------------------------------------------------------------

  /** The object type `selected` yields on `parent`: a union of shapes if `parent` is abstract. */
  selections(parent: GraphQLCompositeType, selected: readonly Selected[]): ts.TypeNode {
    if (!isAbstractType(parent)) return this.shape(parent, selected, [parent]);

    // Runtime types that satisfy the same type conditions have the same shape.
    const conditions = this.typeConditions(selected);
    const groups = new Map<string, GraphQLObjectType[]>();
    for (const type of this.schema.getPossibleTypes(parent)) {
      const key = conditions.map((condition) => (this.applies(condition, type) ? 1 : 0)).join("");
      const group = groups.get(key);
      if (group) group.push(type);
      else groups.set(key, [type]);
    }
    return this.union([...groups.values()].map((group) => this.shape(parent, selected, group)));
  }

  /** The fields selected when the runtime type is one of `types`. */
  private shape(
    parent: GraphQLCompositeType,
    selected: readonly Selected[],
    types: readonly GraphQLObjectType[]
  ): ts.TypeNode {
    const fields = new Map<string, SelectedField[]>();
    for (const { set, conditional } of selected) {
      this.collectFields(parent, set, conditional, types[0], fields);
    }
    const members = [...fields].map(([responseKey, occurrences]) =>
      this.property(
        responseKey,
        occurrences.every((field) => field.conditional),
        this.fieldType(occurrences, types)
      )
    );
    return this.factory.createTypeLiteralNode(members);
  }

  private collectFields(
    parent: GraphQLCompositeType,
    set: SelectionSetNode,
    conditional: boolean,
    runtimeType: GraphQLObjectType,
    fields: Map<string, SelectedField[]>
  ): void {
    for (const selection of set.selections) {
      const optional =
        conditional ||
        !!selection.directives?.some(
          ({ name }) => name.value === "include" || name.value === "skip"
        );
      if (selection.kind === Kind.FIELD) {
        const responseKey = selection.alias?.value ?? selection.name.value;
        const field = { node: selection, parent, conditional: optional };
        const occurrences = fields.get(responseKey);
        if (occurrences) occurrences.push(field);
        else fields.set(responseKey, [field]);
        continue;
      }
      const fragment =
        selection.kind === Kind.FRAGMENT_SPREAD
          ? this.fragments.get(selection.name.value)!
          : selection;
      const condition = fragment.typeCondition?.name.value;
      if (condition !== undefined && !this.applies(condition, runtimeType)) continue;
      const on = condition === undefined ? parent : this.compositeType(condition);
      this.collectFields(on, fragment.selectionSet, optional, runtimeType, fields);
    }
  }

  private fieldType(
    occurrences: readonly SelectedField[],
    types: readonly GraphQLObjectType[]
  ): ts.TypeNode {
    // An object type can narrow the field an interface declares, so prefer it.
    const { node, parent } = occurrences.find((f) => isObjectType(f.parent)) ?? occurrences[0];
    if (node.name.value === "__typename") return this.stringUnion(types.map((type) => type.name));

    // Validated, so the parent has the field, and a union parent has none of its own.
    const { type } =
      META_FIELDS.find((field) => field.name === node.name.value) ??
      (parent as GraphQLObjectType).getFields()[node.name.value];
    const selected = occurrences.flatMap((field) =>
      field.node.selectionSet
        ? [
            {
              set: field.node.selectionSet,
              // With one occurrence, the field being there means its selections are.
              conditional: field.conditional && occurrences.length > 1,
            },
          ]
        : []
    );
    return this.outputType(type, selected);
  }

  private outputType(type: GraphQLOutputType, selected: readonly Selected[]): ts.TypeNode {
    if (!isNonNullType(type)) {
      return this.union([this.nonNullOutputType(type, selected), this.nullType()]);
    }
    return this.nonNullOutputType(type.ofType, selected);
  }

  private nonNullOutputType(type: GraphQLOutputType, selected: readonly Selected[]): ts.TypeNode {
    if (isListType(type)) {
      return this.factory.createArrayTypeNode(this.outputType(type.ofType, selected));
    }
    if (isCompositeType(type)) return this.selections(type, selected);
    return this.leafType(type);
  }

  /** Every type condition in `selected`, not looking inside fields. */
  private typeConditions(selected: readonly Selected[]): string[] {
    const conditions = new Set<string>();
    const visit = (set: SelectionSetNode) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) continue;
        const fragment =
          selection.kind === Kind.FRAGMENT_SPREAD
            ? this.fragments.get(selection.name.value)!
            : selection;
        if (fragment.typeCondition) conditions.add(fragment.typeCondition.name.value);
        visit(fragment.selectionSet);
      }
    };
    for (const { set } of selected) visit(set);
    return [...conditions];
  }

  private applies(condition: string, type: GraphQLObjectType): boolean {
    const on = this.compositeType(condition);
    return on === type || (isAbstractType(on) && this.schema.isSubType(on, type));
  }

  private compositeType(name: string): GraphQLCompositeType {
    return this.schema.getType(name) as GraphQLCompositeType;
  }

  // -------------------------------------------------------------------------
  // Variables
  // -------------------------------------------------------------------------

  variables(operation: OperationDefinitionNode): ts.TypeNode {
    const definitions = operation.variableDefinitions ?? [];
    if (definitions.length === 0) return this.noVariables();
    return this.factory.createTypeLiteralNode(
      definitions.map((definition) => {
        const type = typeFromAST(this.schema, definition.type) as GraphQLInputType;
        return this.inputProperty(
          definition.variable.name.value,
          type,
          definition.defaultValue !== undefined,
          []
        );
      })
    );
  }

  /** `{ [key: string]: never }`: no variable may be passed. */
  noVariables(): ts.TypeNode {
    const f = this.factory;
    return f.createTypeLiteralNode([
      f.createIndexSignature(
        undefined,
        [
          f.createParameterDeclaration(
            undefined,
            undefined,
            "key",
            undefined,
            f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
          ),
        ],
        f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
      ),
    ]);
  }

  private inputProperty(
    name: string,
    type: GraphQLInputType,
    hasDefault: boolean,
    enclosing: readonly GraphQLInputObjectType[]
  ): ts.PropertySignature {
    return this.property(name, hasDefault || !isNonNullType(type), this.inputType(type, enclosing));
  }

  private inputType(
    type: GraphQLInputType,
    enclosing: readonly GraphQLInputObjectType[]
  ): ts.TypeNode {
    const node = this.nonNullInputType(type, enclosing);
    return isNonNullType(type) ? node : this.union([node, this.nullType()]);
  }

  private nonNullInputType(
    type: GraphQLInputType,
    enclosing: readonly GraphQLInputObjectType[]
  ): ts.TypeNode {
    const inner = getNullableType(type);
    return isListType(inner)
      ? this.factory.createTypeOperatorNode(
          ts.SyntaxKind.ReadonlyKeyword,
          this.factory.createArrayTypeNode(this.inputType(inner.ofType, enclosing))
        )
      : isInputObjectType(inner)
        ? this.inputObject(inner, enclosing)
        : this.leafType(inner);
  }

  private inputObject(
    type: GraphQLInputObjectType,
    enclosing: readonly GraphQLInputObjectType[]
  ): ts.TypeNode {
    // An expression can't declare a named type, and only a named type can refer
    // to itself: a recursive occurrence is left unchecked.
    if (enclosing.includes(type)) return this.unknownType();
    const fields = Object.values(type.getFields());
    this.inputFields += fields.length;
    if (this.inputFields > MAX_INPUT_FIELDS) {
      this.truncatedInputs.add(type.name);
      return this.unknownType();
    }
    const inside = [...enclosing, type];

    if (type.isOneOf) {
      // Exactly one field: a union with the others ruled out.
      return this.union(
        fields.map((chosen) =>
          this.factory.createTypeLiteralNode(
            fields.map((field) =>
              field === chosen
                ? this.property(field.name, false, this.nonNullInputType(field.type, inside))
                : this.property(field.name, true, this.keyword(ts.SyntaxKind.NeverKeyword))
            )
          )
        )
      );
    }
    return this.factory.createTypeLiteralNode(
      fields.map((field) =>
        this.inputProperty(field.name, field.type, field.defaultValue !== undefined, inside)
      )
    );
  }

  // -------------------------------------------------------------------------
  // Leaves
  // -------------------------------------------------------------------------

  private leafType(type: GraphQLInputType | GraphQLOutputType): ts.TypeNode {
    if (isEnumType(type)) return this.stringUnion(type.getValues().map((value) => value.name));
    if (!isScalarType(type)) throw new Error(`Unexpected GraphQL type ${String(type)}`);
    switch (type.name) {
      case "Int":
      case "Float":
        return this.keyword(ts.SyntaxKind.NumberKeyword);
      case "Boolean":
        return this.keyword(ts.SyntaxKind.BooleanKeyword);
      case "String":
      case "ID":
        return this.keyword(ts.SyntaxKind.StringKeyword);
      default:
        return this.customScalar(type.name);
    }
  }

  private stringUnion(values: readonly string[]): ts.TypeNode {
    return this.union(
      values.map((value) =>
        this.factory.createLiteralTypeNode(this.factory.createStringLiteral(value))
      )
    );
  }

  private union(types: readonly ts.TypeNode[]): ts.TypeNode {
    return types.length === 1 ? types[0] : this.factory.createUnionTypeNode(types);
  }

  private property(name: string, optional: boolean, type: ts.TypeNode): ts.PropertySignature {
    return this.factory.createPropertySignature(
      undefined,
      name,
      optional ? this.factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
      type
    );
  }

  private nullType(): ts.TypeNode {
    return this.factory.createLiteralTypeNode(this.factory.createNull());
  }

  private unknownType(): ts.TypeNode {
    return this.keyword(ts.SyntaxKind.UnknownKeyword);
  }

  private keyword(kind: ts.KeywordTypeSyntaxKind): ts.TypeNode {
    return this.factory.createKeywordTypeNode(kind);
  }
}
