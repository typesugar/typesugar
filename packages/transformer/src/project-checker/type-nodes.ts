/**
 * The type nodes that 7's checker writes for a type, made again with TypeScript 6's
 * factory: `typeToTypeNode` and `signatureToSignatureDeclaration`. Node by node,
 * never through text.
 */

import * as ts from "typescript";
import type { Api, Ast, Node7 } from "./api.js";
import type { Failures } from "./failure.js";
import type { Nodes } from "./nodes.js";

const { factory, SyntaxKind, EmitFlags } = ts;

/** Finds the symbol that a printed name stands for. */
export type Meaning = (name: string) => ts.Symbol | undefined;

/** Makes one of 7's nodes with TypeScript 6's factory. */
type Make = (node: never) => ts.Node;

export class TypeNodes {
  private meaning: Meaning = () => undefined;
  private isMultiline = false;
  private readonly makers: ReadonlyMap<ts.SyntaxKind, Make>;

  constructor(
    private readonly ast: Api["ast"],
    private readonly nodes: Nodes,
    private readonly failures: Failures
  ) {
    this.makers = this.allMakers();
  }

  /** `node` with TypeScript 6's nodes. `flags` are what the checker was asked to write it with. */
  convert(node: Node7, flags: ts.NodeBuilderFlags | undefined, meaning: Meaning): ts.Node {
    this.meaning = meaning;
    this.isMultiline = ((flags ?? 0) & ts.NodeBuilderFlags.MultilineObjectLiterals) !== 0;
    return this.make(node);
  }

  private make = <T extends ts.Node>(node: Node7): T => {
    const kind = this.nodes.kindOf(node);
    const maker = kind !== undefined && this.makers.get(kind);
    if (maker) return maker(node as never) as T;
    if (kind !== undefined && isPlainToken(kind))
      return factory.createToken(kind as never) as never;
    const { SyntaxKind: kinds7 } = this.ast;
    throw this.failures.record(
      `it wrote a type with a ${kinds7[node.kind]}, which typesugar can't read`
    );
  };
  private maybe = <T extends ts.Node>(node: Node7 | undefined): T | undefined =>
    node && this.make<T>(node);
  private all = <T extends ts.Node>(nodes: Iterable<Node7>): T[] =>
    Array.from(nodes, (node) => this.make<T>(node));
  private maybeAll = <T extends ts.Node>(nodes: Iterable<Node7> | undefined): T[] | undefined =>
    nodes && this.all<T>(nodes);

  /** What a name means is looked up when something reads it: most names are only printed. */
  private name(text: string): ts.Identifier {
    const name = ts.setEmitFlags(factory.createIdentifier(text), EmitFlags.NoAsciiEscaping);
    const { meaning } = this;
    Object.defineProperty(name, "symbol", {
      configurable: true,
      get() {
        const value = meaning(text);
        Object.defineProperty(name, "symbol", { value, writable: true, configurable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(name, "symbol", { value, writable: true, configurable: true });
      },
    });
    return name;
  }

  private isSingleQuoted(node: Ast.StringLiteral): boolean {
    return ((node.tokenFlags as number) & (this.ast.TokenFlags.SingleQuote as number)) !== 0;
  }

  private allMakers(): ReadonlyMap<ts.SyntaxKind, Make> {
    const { make, maybe, all, maybeAll } = this;
    const onOneLine = <T extends ts.Node>(node: T): T =>
      ts.setEmitFlags(node, EmitFlags.SingleLine);
    /** The parts that every kind of signature has. */
    const signature = (node: Ast.FunctionLikeBase) =>
      [
        maybeAll<ts.TypeParameterDeclaration>(node.typeParameters),
        all<ts.ParameterDeclaration>(node.parameters),
      ] as const;

    return new Map<ts.SyntaxKind, Make>([
      [SyntaxKind.Identifier, (n: Ast.Identifier) => this.name(n.text)],
      [
        SyntaxKind.PrivateIdentifier,
        (n: Ast.PrivateIdentifier) => factory.createPrivateIdentifier(n.text),
      ],
      [
        SyntaxKind.QualifiedName,
        (n: Ast.QualifiedName) =>
          factory.createQualifiedName(make(n.left), make<ts.Identifier>(n.right)),
      ],
      [
        SyntaxKind.ComputedPropertyName,
        (n: Ast.ComputedPropertyName) => factory.createComputedPropertyName(make(n.expression)),
      ],
      [
        SyntaxKind.PropertyAccessExpression,
        (n: Ast.PropertyAccessExpression) =>
          factory.createPropertyAccessExpression(make(n.expression), make<ts.MemberName>(n.name)),
      ],
      [
        SyntaxKind.ElementAccessExpression,
        (n: Ast.ElementAccessExpression) =>
          factory.createElementAccessExpression(
            make(n.expression),
            make<ts.Expression>(n.argumentExpression)
          ),
      ],

      // Literals
      [
        SyntaxKind.StringLiteral,
        (n: Ast.StringLiteral) =>
          ts.setEmitFlags(
            factory.createStringLiteral(n.text, this.isSingleQuoted(n)),
            EmitFlags.NoAsciiEscaping
          ),
      ],
      [SyntaxKind.NumericLiteral, (n: Ast.NumericLiteral) => factory.createNumericLiteral(n.text)],
      [SyntaxKind.BigIntLiteral, (n: Ast.BigIntLiteral) => factory.createBigIntLiteral(n.text)],
      [
        SyntaxKind.NoSubstitutionTemplateLiteral,
        (n: Ast.NoSubstitutionTemplateLiteral) =>
          factory.createNoSubstitutionTemplateLiteral(n.text, n.rawText || undefined),
      ],
      [
        SyntaxKind.PrefixUnaryExpression,
        (n: Ast.PrefixUnaryExpression) => {
          const minus = this.ast.SyntaxKind.MinusToken;
          if (n.operator !== minus) {
            throw this.failures.record("it wrote a type with a number typesugar can't read");
          }
          return factory.createPrefixUnaryExpression(SyntaxKind.MinusToken, make(n.operand));
        },
      ],

      // Types
      [
        SyntaxKind.TypeReference,
        (n: Ast.TypeReferenceNode) =>
          factory.createTypeReferenceNode(
            make<ts.EntityName>(n.typeName),
            maybeAll<ts.TypeNode>(n.typeArguments)
          ),
      ],
      [
        SyntaxKind.ExpressionWithTypeArguments,
        (n: Ast.ExpressionWithTypeArguments) =>
          factory.createExpressionWithTypeArguments(
            make(n.expression),
            maybeAll<ts.TypeNode>(n.typeArguments)
          ),
      ],
      [
        SyntaxKind.TypeQuery,
        (n: Ast.TypeQueryNode) =>
          factory.createTypeQueryNode(make(n.exprName), maybeAll<ts.TypeNode>(n.typeArguments)),
      ],
      [
        SyntaxKind.ImportType,
        (n: Ast.ImportTypeNode) =>
          factory.createImportTypeNode(
            make(n.argument),
            maybe<ts.ImportAttributes>(n.attributes),
            maybe<ts.EntityName>(n.qualifier),
            maybeAll<ts.TypeNode>(n.typeArguments),
            n.isTypeOf
          ),
      ],
      [
        SyntaxKind.ImportAttributes,
        (n: Ast.ImportAttributes) =>
          factory.createImportAttributes(
            factory.createNodeArray(all<ts.ImportAttribute>(n.attributes))
          ),
      ],
      [
        SyntaxKind.ImportAttribute,
        (n: Ast.ImportAttribute) =>
          factory.createImportAttribute(make<ts.ImportAttributeName>(n.name), make(n.value)),
      ],
      [
        SyntaxKind.LiteralType,
        (n: Ast.LiteralTypeNode) => factory.createLiteralTypeNode(make(n.literal)),
      ],
      [
        SyntaxKind.ArrayType,
        (n: Ast.ArrayTypeNode) => factory.createArrayTypeNode(make(n.elementType)),
      ],
      [
        SyntaxKind.TupleType,
        (n: Ast.TupleTypeNode) =>
          onOneLine(factory.createTupleTypeNode(all<ts.TypeNode>(n.elements))),
      ],
      [
        SyntaxKind.NamedTupleMember,
        (n: Ast.NamedTupleMember) =>
          factory.createNamedTupleMember(
            maybe<ts.DotDotDotToken>(n.dotDotDotToken),
            make(n.name),
            maybe<ts.QuestionToken>(n.questionToken),
            make(n.type)
          ),
      ],
      [SyntaxKind.RestType, (n: Ast.RestTypeNode) => factory.createRestTypeNode(make(n.type))],
      [
        SyntaxKind.OptionalType,
        (n: Ast.OptionalTypeNode) => factory.createOptionalTypeNode(make(n.type)),
      ],
      [
        SyntaxKind.UnionType,
        (n: Ast.UnionTypeNode) => factory.createUnionTypeNode(all<ts.TypeNode>(n.types)),
      ],
      [
        SyntaxKind.IntersectionType,
        (n: Ast.IntersectionTypeNode) =>
          factory.createIntersectionTypeNode(all<ts.TypeNode>(n.types)),
      ],
      [
        SyntaxKind.ParenthesizedType,
        (n: Ast.ParenthesizedTypeNode) => factory.createParenthesizedType(make(n.type)),
      ],
      [SyntaxKind.ThisType, () => factory.createThisTypeNode()],
      [
        SyntaxKind.TypeOperator,
        (n: Ast.TypeOperatorNode) => {
          const { KeyOfKeyword, UniqueKeyword } = this.ast.SyntaxKind;
          return factory.createTypeOperatorNode(
            n.operator === KeyOfKeyword
              ? SyntaxKind.KeyOfKeyword
              : n.operator === UniqueKeyword
                ? SyntaxKind.UniqueKeyword
                : SyntaxKind.ReadonlyKeyword,
            make(n.type)
          );
        },
      ],
      [
        SyntaxKind.IndexedAccessType,
        (n: Ast.IndexedAccessTypeNode) =>
          factory.createIndexedAccessTypeNode(make(n.objectType), make(n.indexType)),
      ],
      [
        SyntaxKind.ConditionalType,
        (n: Ast.ConditionalTypeNode) =>
          factory.createConditionalTypeNode(
            make(n.checkType),
            make(n.extendsType),
            make(n.trueType),
            make(n.falseType)
          ),
      ],
      [
        SyntaxKind.InferType,
        (n: Ast.InferTypeNode) => factory.createInferTypeNode(make(n.typeParameter)),
      ],
      [
        SyntaxKind.MappedType,
        (n: Ast.MappedTypeNode) =>
          onOneLine(
            factory.createMappedTypeNode(
              maybe<ts.ReadonlyKeyword>(n.readonlyToken),
              make(n.typeParameter),
              maybe<ts.TypeNode>(n.nameType),
              maybe<ts.QuestionToken>(n.questionToken),
              maybe<ts.TypeNode>(n.type),
              undefined
            )
          ),
      ],
      [
        SyntaxKind.TemplateLiteralType,
        (n: Ast.TemplateLiteralTypeNode) =>
          factory.createTemplateLiteralType(
            factory.createTemplateHead(n.head.text, n.head.rawText || undefined),
            all<ts.TemplateLiteralTypeSpan>(n.templateSpans)
          ),
      ],
      [
        SyntaxKind.TemplateLiteralTypeSpan,
        (n: Ast.TemplateLiteralTypeSpan) => {
          const { literal } = n;
          const isLast = this.nodes.kindOf(literal) === SyntaxKind.TemplateTail;
          const create = isLast ? factory.createTemplateTail : factory.createTemplateMiddle;
          return factory.createTemplateLiteralTypeSpan(
            make(n.type),
            create(literal.text, literal.rawText || undefined)
          );
        },
      ],
      [
        SyntaxKind.TypePredicate,
        (n: Ast.TypePredicateNode) =>
          factory.createTypePredicateNode(
            maybe<ts.AssertsKeyword>(n.assertsModifier),
            make<ts.Identifier>(n.parameterName),
            maybe<ts.TypeNode>(n.type)
          ),
      ],

      // Members and signatures
      [
        SyntaxKind.TypeLiteral,
        (n: Ast.TypeLiteralNode) => {
          const literal = factory.createTypeLiteralNode(all<ts.TypeElement>(n.members));
          return this.isMultiline ? literal : onOneLine(literal);
        },
      ],
      [
        SyntaxKind.PropertySignature,
        (n: Ast.PropertySignatureDeclaration) =>
          factory.createPropertySignature(
            maybeAll<ts.Modifier>(n.modifiers),
            make<ts.PropertyName>(n.name),
            maybe<ts.QuestionToken>(n.postfixToken),
            maybe<ts.TypeNode>(n.type)
          ),
      ],
      [
        SyntaxKind.MethodSignature,
        (n: Ast.MethodSignatureDeclaration) =>
          factory.createMethodSignature(
            maybeAll<ts.Modifier>(n.modifiers),
            make<ts.PropertyName>(n.name),
            maybe<ts.QuestionToken>(n.postfixToken),
            ...signature(n),
            maybe<ts.TypeNode>(n.type)
          ),
      ],
      [
        SyntaxKind.GetAccessor,
        (n: Ast.GetAccessorDeclaration) =>
          factory.createGetAccessorDeclaration(
            maybeAll<ts.Modifier>(n.modifiers),
            make<ts.PropertyName>(n.name),
            all<ts.ParameterDeclaration>(n.parameters),
            maybe<ts.TypeNode>(n.type),
            undefined
          ),
      ],
      [
        SyntaxKind.SetAccessor,
        (n: Ast.SetAccessorDeclaration) =>
          factory.createSetAccessorDeclaration(
            maybeAll<ts.Modifier>(n.modifiers),
            make<ts.PropertyName>(n.name),
            all<ts.ParameterDeclaration>(n.parameters),
            undefined
          ),
      ],
      [
        SyntaxKind.IndexSignature,
        (n: Ast.IndexSignatureDeclaration) =>
          factory.createIndexSignature(
            maybeAll<ts.Modifier>(n.modifiers),
            all<ts.ParameterDeclaration>(n.parameters),
            make<ts.TypeNode>(n.type!)
          ),
      ],
      [
        SyntaxKind.CallSignature,
        (n: Ast.CallSignatureDeclaration) =>
          factory.createCallSignature(...signature(n), maybe<ts.TypeNode>(n.type)),
      ],
      [
        SyntaxKind.ConstructSignature,
        (n: Ast.ConstructSignatureDeclaration) =>
          factory.createConstructSignature(...signature(n), maybe<ts.TypeNode>(n.type)),
      ],
      [
        SyntaxKind.FunctionType,
        (n: Ast.FunctionTypeNode) => factory.createFunctionTypeNode(...signature(n), make(n.type)),
      ],
      [
        SyntaxKind.ConstructorType,
        (n: Ast.ConstructorTypeNode) =>
          factory.createConstructorTypeNode(
            maybeAll<ts.Modifier>(n.modifiers),
            ...signature(n),
            make(n.type)
          ),
      ],
      [
        SyntaxKind.TypeParameter,
        (n: Ast.TypeParameterDeclaration) =>
          factory.createTypeParameterDeclaration(
            maybeAll<ts.Modifier>(n.modifiers),
            make<ts.Identifier>(n.name),
            maybe<ts.TypeNode>(n.constraint),
            maybe<ts.TypeNode>(n.defaultType)
          ),
      ],
      [
        SyntaxKind.Parameter,
        (n: Ast.ParameterDeclaration) =>
          factory.createParameterDeclaration(
            maybeAll<ts.Modifier>(n.modifiers),
            maybe<ts.DotDotDotToken>(n.dotDotDotToken),
            make<ts.BindingName>(n.name),
            maybe<ts.QuestionToken>(n.questionToken),
            maybe<ts.TypeNode>(n.type)
          ),
      ],
      [
        SyntaxKind.ObjectBindingPattern,
        (n: Ast.ObjectBindingPattern) =>
          onOneLine(factory.createObjectBindingPattern(all<ts.BindingElement>(n.elements))),
      ],
      [
        SyntaxKind.ArrayBindingPattern,
        (n: Ast.ArrayBindingPattern) =>
          onOneLine(factory.createArrayBindingPattern(all<ts.ArrayBindingElement>(n.elements))),
      ],
      [
        SyntaxKind.BindingElement,
        // One without a name is a gap: `[, x]`.
        (n: Ast.BindingElement) =>
          n.name
            ? onOneLine(
                factory.createBindingElement(
                  maybe<ts.DotDotDotToken>(n.dotDotDotToken),
                  maybe<ts.PropertyName>(n.propertyName),
                  make<ts.BindingName>(n.name)
                )
              )
            : factory.createOmittedExpression(),
      ],
    ] as [ts.SyntaxKind, Make][]);
  }
}

/** A keyword or a mark, which has nothing but its kind. */
const isPlainToken = (kind: ts.SyntaxKind): boolean =>
  (kind >= SyntaxKind.FirstKeyword && kind <= SyntaxKind.LastKeyword) ||
  (kind >= SyntaxKind.FirstPunctuation && kind <= SyntaxKind.LastPunctuation);
