/**
 * `@layer(Service, { requires: [A] })` on a `const` is retired (TS9232, PEP-070
 * D3): `layer<Service, [A]>(impl)` makes the same layer. The fix wraps the
 * implementation in the call.
 */

import * as ts from "typescript";
import {
  decoratorCallee,
  isDecoratorCallable,
  isSyntheticNode,
  printFixNode,
  removeDecoratorEdit,
  reportRetiredForm,
  type DiagnosticFix,
  type MacroContext,
} from "@typesugar/core";
import {
  resolveServiceExpression,
  serviceShape,
  serviceTagForm,
  type parseLayerDecoratorArgs,
} from "./service-layer-index.js";

type LayerArgs = NonNullable<ReturnType<typeof parseLayerDecoratorArgs>>;

/** Report `decorator`, with `args`, on the const `live`. */
export function reportLayerDecorator(
  ctx: MacroContext,
  decorator: ts.Decorator,
  live: ts.VariableDeclaration,
  args: LayerArgs,
  layerType: "succeed" | "effect" | "scoped"
): void {
  if (isSyntheticNode(decorator)) return;
  const callee = layerOf(ctx, decorator, args);
  reportRetiredForm(ctx, decorator, {
    form: "`@layer`",
    instead: `write \`${callee ?? "layer<Service, [Requires]>"}(…)\``,
    help:
      "Put the implementation in the call. The type arguments are the service, a list of the " +
      "services it requires, and the error it can fail with. A Context.Tag is `typeof Tag`.",
    fix: callee ? layerFix(ctx, decorator, live, callee, args, layerType) : undefined,
  });
}

/** `layer<Service, [Requires]>`; undefined when one is no name of a service. */
function layerOf(
  { typeChecker, sourceFile }: MacroContext,
  decorator: ts.Decorator,
  { service, requires, unreadable }: LayerArgs
): string | undefined {
  const [provided, ...required] = [service, ...requires].map((s) => serviceType(typeChecker, s));
  if (!provided || !required.every((r) => r !== undefined) || unreadable.length > 0) {
    return undefined;
  }
  const f = ts.factory;
  const list = required.length > 0 ? [f.createTupleTypeNode(required)] : [];
  list.forEach((l) => ts.setEmitFlags(l, ts.EmitFlags.SingleLine));
  const call = f.createExpressionWithTypeArguments(decoratorCallee(decorator), [provided, ...list]);
  return printFixNode(call, sourceFile);
}

/** The type that names `service` in `layer<…>`: an `@service` interface, or `typeof` a tag. */
function serviceType(checker: ts.TypeChecker, service: ts.Expression): ts.TypeNode | undefined {
  const name = entityName(service);
  const symbol = name && resolveServiceExpression(checker, service);
  if (!symbol) return undefined;
  switch (serviceTagForm(checker, symbol)) {
    case "value":
      return ts.factory.createTypeQueryNode(name);
    case "namespace-tag":
      return ts.factory.createTypeReferenceNode(name);
    case "unknown":
      return undefined;
  }
}

/** `Services.Clock`, without comments. */
function entityName(e: ts.Expression): ts.EntityName | undefined {
  if (ts.isIdentifier(e)) return ts.factory.createIdentifier(e.text);
  if (!ts.isPropertyAccessExpression(e)) return undefined;
  const left = entityName(e.expression);
  return left && ts.factory.createQualifiedName(left, e.name.text);
}

/**
 * Does the call take `impl`, which the decorator doesn't check? An object literal
 * is compared by its names, all that the service needs and no others: the call
 * gives a type to its values.
 */
function fits(checker: ts.TypeChecker, service: ts.Expression, impl: ts.Expression): boolean {
  const symbol = resolveServiceExpression(checker, service);
  const shape = symbol && serviceShape(checker, symbol);
  if (!shape) return false;
  let value = impl;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (!ts.isObjectLiteralExpression(value)) {
    return checker.isTypeAssignableTo(checker.getTypeAtLocation(value), shape);
  }
  const members = new Map(checker.getPropertiesOfType(shape).map((p) => [p.name, p]));
  const given = checker.getPropertiesOfType(checker.getTypeAtLocation(value));
  for (const { name } of given) if (!members.delete(name)) return false;
  return [...members.values()].every((p) => (p.flags & ts.SymbolFlags.Optional) !== 0);
}

function layerFix(
  { sourceFile: sf, typeChecker }: MacroContext,
  decorator: ts.Decorator,
  live: ts.VariableDeclaration,
  callee: string,
  { service }: LayerArgs,
  layerType: "succeed" | "effect" | "scoped"
): DiagnosticFix | undefined {
  const removal = removeDecoratorEdit(sf, decorator);
  const { initializer: impl } = live;
  if (!removal || !impl || isSyntheticNode(impl)) return undefined;
  const { fileName: file } = sf;
  const start = impl.getStart(sf);
  const { end } = impl;
  return {
    id: "decorator-to-call",
    description: `Write ${callee}(…) around the implementation`,
    preferred: true,
    // An Effect can require services that the decorator doesn't list, and can
    // fail: the call has to say so. An annotation may be the implementation's type.
    safe:
      layerType === "succeed" &&
      !live.type &&
      isDecoratorCallable(typeChecker, decorator) &&
      fits(typeChecker, service, impl),
    edits: [
      removal,
      { file, start, end: start, newText: `${callee}(` },
      { file, start: end, end, newText: ")" },
    ],
  };
}
