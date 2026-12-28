/**
 * @service Attribute Macro
 *
 * Transforms an interface into an Effect Context.Tag service.
 *
 * Input:
 * ```typescript
 * /** @service *\/
 * interface HttpClient {
 *   get(url: string): Effect.Effect<Response, HttpError>
 *   post(url: string, body: unknown): Effect.Effect<Response, HttpError>
 * }
 * ```
 *
 * Output:
 * ```typescript
 * interface HttpClient {
 *   get(url: string): Effect.Effect<Response, HttpError>
 *   post(url: string, body: unknown): Effect.Effect<Response, HttpError>
 *   readonly [HttpClient.ServiceKey]?: { readonly "my-app/src/http/HttpClient": true }
 * }
 *
 * export class HttpClientTag extends Context.Tag("my-app/src/http/HttpClient")<
 *   HttpClient,
 *   {
 *     readonly get: (url: string) => Effect.Effect<Response, HttpError>
 *     readonly post: (url: string, body: unknown) => Effect.Effect<Response, HttpError>
 *   }
 * >() {}
 *
 * export namespace HttpClient {
 *   export declare const ServiceKey: Context.TagTypeId
 *   export const Tag = HttpClientTag
 *   export const get = Effect.serviceFunctionEffect(HttpClientTag, (_) => _.get)
 *   export const post = Effect.serviceFunctionEffect(HttpClientTag, (_) => _.post)
 * }
 * ```
 *
 * @module
 */

import * as ts from "typescript";
import {
  type AttributeMacro,
  type MacroContext,
  cloneNodeDeep,
  defineAttributeMacro,
  isSyntheticNode,
  recordFileDependency,
  recordProjectRead,
} from "@typesugar/core";
import { registerSynthesizedTypeConstructor } from "@typesugar/std/macros";

/**
 * Method metadata for a service.
 */
export interface ServiceMethodInfo {
  /** Method name */
  name: string;
  /** Parameter signatures as strings */
  params: Array<{ name: string; typeString: string }>;
  /** Return type string (usually Effect.Effect<...>) */
  returnType: string;
}

/**
 * Extract method information from an interface.
 */
function extractMethods(ctx: MacroContext, iface: ts.InterfaceDeclaration): ServiceMethodInfo[] {
  const methods: ServiceMethodInfo[] = [];
  const typeChecker = ctx.typeChecker;

  for (const member of iface.members) {
    if (ts.isMethodSignature(member) && member.name) {
      const methodName = ts.isIdentifier(member.name) ? member.name.text : member.name.getText();

      const params: Array<{ name: string; typeString: string }> = [];
      for (const param of member.parameters) {
        const paramName = ts.isIdentifier(param.name) ? param.name.text : param.name.getText();
        const paramType = param.type
          ? param.type.getText()
          : typeChecker.typeToString(typeChecker.getTypeAtLocation(param));
        params.push({ name: paramName, typeString: paramType });
      }

      const returnType = member.type ? member.type.getText() : "unknown";

      methods.push({ name: methodName, params, returnType });
    } else if (ts.isPropertySignature(member) && member.name && member.type) {
      // Handle property signatures that are function types
      if (ts.isFunctionTypeNode(member.type)) {
        const methodName = ts.isIdentifier(member.name) ? member.name.text : member.name.getText();

        const params: Array<{ name: string; typeString: string }> = [];
        for (const param of member.type.parameters) {
          const paramName = ts.isIdentifier(param.name) ? param.name.text : param.name.getText();
          const paramType = param.type ? param.type.getText() : "unknown";
          params.push({ name: paramName, typeString: paramType });
        }

        const returnType = member.type.type ? member.type.type.getText() : "unknown";

        methods.push({ name: methodName, params, returnType });
      }
    }
  }

  return methods;
}

/**
 * Build the service-shape type literal from the interface's own member nodes.
 *
 * Method signatures become `readonly name: <T>(params) => R` reusing the
 * ORIGINAL type-parameter, parameter and return-type nodes, so `?`, `...rest`,
 * defaults-free optional params, method generics and `this` types survive
 * exactly (a previous version rebuilt each parameter from its text as a
 * `TypeReference`, dropping `?`/`...` and method type parameters). Property
 * signatures are kept as `readonly` properties.
 */
function buildShapeType(ctx: MacroContext, iface: ts.InterfaceDeclaration): ts.TypeLiteralNode {
  const factory = ctx.factory;
  const readonly = () => [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)];
  const members: ts.TypeElement[] = [];
  for (const member of iface.members) {
    if (ts.isMethodSignature(member)) {
      members.push(
        factory.createPropertySignature(
          readonly(),
          member.name,
          member.questionToken,
          factory.createFunctionTypeNode(
            member.typeParameters,
            member.parameters,
            member.type ?? factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
          )
        )
      );
    } else if (ts.isPropertySignature(member)) {
      members.push(
        factory.createPropertySignature(
          readonly(),
          member.name,
          member.questionToken,
          member.type ?? factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
        )
      );
    } else {
      ctx.reportWarning(
        member,
        "@service: only method and property signatures are part of the service shape; this member is ignored"
      );
    }
  }
  return factory.createTypeLiteralNode(members);
}

/**
 * The key Effect stores a service under: `<package>/<path in it>/<Name>`, such
 * as `my-app/src/db/Database`. Effect tells services apart by this string
 * alone, so it names the declaring module as well as the interface.
 *
 * It ends up in the emitted code, so it must not depend on where the project is
 * checked out. The path starts at the nearest package.json with a name, or,
 * when there is none, at the directory all of the program's own source files
 * share.
 */
export function serviceTagKey(
  fileName: string,
  serviceName: string,
  program: Pick<
    ts.Program,
    "getCurrentDirectory" | "getSourceFiles" | "isSourceFileFromExternalLibrary"
  >
): string {
  const absolute = (f: string): string => {
    const slashed = f.replace(/\\/g, "/");
    if (/^([A-Za-z]:)?\//.test(slashed)) return slashed;
    return `${program.getCurrentDirectory().replace(/\\/g, "/").replace(/\/$/, "")}/${slashed}`;
  };
  const file = absolute(fileName);
  const pkg = nearestNamedPackage(file);
  if (!pkg) recordProjectRead();
  const root = pkg?.root ?? commonDirectory([file, ...ownSourceFiles(program).map(absolute)]);
  const module = file
    .slice(root.length)
    .replace(/^([A-Za-z]:)?\//, "")
    .replace(/\.[cm]?[jt]sx?$/, "");
  return [...(pkg ? [pkg.name] : []), module, serviceName].join("/");
}

function ownSourceFiles(
  program: Pick<ts.Program, "getSourceFiles" | "isSourceFileFromExternalLibrary">
): string[] {
  return program
    .getSourceFiles()
    .filter((sf) => !sf.isDeclarationFile && !program.isSourceFileFromExternalLibrary(sf))
    .map((sf) => sf.fileName);
}

const directoryOf = (file: string): string => file.slice(0, Math.max(file.lastIndexOf("/"), 0));

/** The nearest package.json above `file` that has a name. */
function nearestNamedPackage(file: string): { name: string; root: string } | undefined {
  // `ts.sys` is undefined in a browser build of TypeScript (the playground).
  const sys = ts.sys as ts.System | undefined;
  if (typeof sys?.fileExists !== "function") return undefined;
  for (let root = directoryOf(file); ; root = directoryOf(root)) {
    const packageJson = `${root}/package.json`;
    recordFileDependency(packageJson);
    if (sys.fileExists(packageJson)) {
      try {
        const { name } = JSON.parse(sys.readFile(packageJson) ?? "{}") as { name?: unknown };
        if (typeof name === "string" && name !== "") return { name, root };
      } catch {
        // An unreadable package.json names nothing; keep looking above it.
      }
    }
    if (root === "") return undefined;
  }
}

/**
 * The deepest directory that contains every one of `files` (absolute, with
 * `/`); empty when there is none, as with files on two drives.
 */
function commonDirectory(files: readonly string[]): string {
  return files.map(directoryOf).reduce((common, dir) => {
    while (common !== "" && dir !== common && !dir.startsWith(`${common}/`)) {
      common = directoryOf(common);
    }
    return common;
  });
}

/**
 * Generate the Context.Tag class declaration:
 * `export class XTag extends Context.Tag("<key>")<X, Shape>() {}`, with the
 * key from {@link serviceTagKey}. It identifies as the interface, not as
 * itself, so an Effect that uses the service requires `X`, the name the source
 * can write: `layer<X>(impl)` and `resolveLayer<X>()` are typed to provide it.
 *
 * A generic interface has one tag, whatever its type arguments: the tag class
 * has no type parameters, so they are `any` in both places.
 * `Context` is referenced through `ctx.ensureImport`, so the file needn't
 * import it.
 */
function generateTagClass(
  ctx: MacroContext,
  iface: ts.InterfaceDeclaration,
  serviceName: string
): ts.ClassDeclaration {
  const factory = ctx.factory;
  const tagClassName = `${serviceName}Tag`;

  const tagCall = factory.createCallExpression(
    factory.createPropertyAccessExpression(ctx.ensureImport("Context", "effect"), "Tag"),
    undefined,
    [factory.createStringLiteral(serviceTagKey(ctx.sourceFile.fileName, serviceName, ctx.program))]
  );

  const identifier = (): ts.TypeNode =>
    factory.createTypeReferenceNode(
      serviceName,
      iface.typeParameters?.map(() => factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword))
    );

  // Context.Tag("<key>")<X, Shape>()
  const extendsExpression = factory.createCallExpression(
    factory.createExpressionWithTypeArguments(tagCall, [
      identifier(),
      // The literal has only this declaration's members, and can't use its type parameters.
      iface.typeParameters || iface.heritageClauses || declarationsOf(ctx, iface).length > 1
        ? identifier()
        : buildShapeType(ctx, iface),
    ]),
    undefined,
    []
  );

  const heritageClause = factory.createHeritageClause(ts.SyntaxKind.ExtendsKeyword, [
    factory.createExpressionWithTypeArguments(extendsExpression, []),
  ]);

  return factory.createClassDeclaration(
    [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
    factory.createIdentifier(tagClassName),
    undefined,
    [heritageClause],
    []
  );
}

/** The declarations of the interface: several when it is merged. */
function declarationsOf(
  ctx: MacroContext,
  iface: ts.InterfaceDeclaration
): readonly ts.InterfaceDeclaration[] {
  if (isSyntheticNode(iface.name)) return [iface];
  const symbol = ctx.typeChecker.getSymbolAtLocation(iface.name);
  return symbol?.declarations?.filter(ts.isInterfaceDeclaration) ?? [iface];
}

/** The name, in a service's namespace, of the key of its marker member. */
const SERVICE_KEY = "ServiceKey";

/**
 * The interface with an optional member that names the service:
 * `readonly [X.ServiceKey]?: { readonly "<key>": true }`.
 *
 * An Effect that uses the service requires the interface, and TypeScript
 * compares interfaces by their members. Without the marker, a layer for
 * `Reader { read() }` would satisfy a program that also needs
 * `Store { read(); write() }`. No value has the member, and an object without it
 * still implements the interface.
 *
 * The key is effect's own unique symbol for tags, so that it is one key in all
 * packages. It is in `keyof X`, and not in `keyof X & string`. An interface
 * that extends another service has the markers of both, or it couldn't extend it.
 * Another declaration of the interface in this file can be the one that extends it.
 */
function markInterface(ctx: MacroContext, iface: ts.InterfaceDeclaration): ts.InterfaceDeclaration {
  const factory = ctx.factory;
  const readonly = () => [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)];
  const key = () =>
    factory.createComputedPropertyName(
      factory.createPropertyAccessExpression(factory.createIdentifier(iface.name.text), SERVICE_KEY)
    );
  const own = factory.createTypeLiteralNode([
    factory.createPropertySignature(
      readonly(),
      factory.createStringLiteral(
        serviceTagKey(ctx.sourceFile.fileName, iface.name.text, ctx.program)
      ),
      undefined,
      factory.createLiteralTypeNode(factory.createTrue())
    ),
  ]);
  const bases = declarationsOf(ctx, iface)
    .filter((d) => d.getSourceFile().fileName === ctx.sourceFile.fileName)
    .flatMap((d) => d.heritageClauses ?? [])
    .flatMap((clause) => clause.types);
  const marker = factory.createPropertySignature(
    readonly(),
    key(),
    factory.createToken(ts.SyntaxKind.QuestionToken),
    bases.length === 0
      ? own
      : factory.createIntersectionTypeNode([
          own,
          ...bases.map((base) => markerOf(factory, key, base)),
        ])
  );
  return factory.updateInterfaceDeclaration(
    iface,
    iface.modifiers,
    iface.name,
    iface.typeParameters,
    iface.heritageClauses,
    [...iface.members, marker]
  );
}

/**
 * The marker of `base`, which the interface extends, whatever `base` is made of
 * (a service, `Omit<Database, "close">`, an interface that extends one); `unknown`
 * when it has none: `Base extends { readonly [X.ServiceKey]?: infer Key } ? Key & {} : unknown`.
 * Left to the checker of the expanded code, where the services have their
 * markers.
 */
function markerOf(
  factory: ts.NodeFactory,
  key: () => ts.ComputedPropertyName,
  base: ts.ExpressionWithTypeArguments
): ts.TypeNode {
  return factory.createParenthesizedType(
    factory.createConditionalTypeNode(
      cloneNodeDeep(base),
      factory.createTypeLiteralNode([
        factory.createPropertySignature(
          [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
          key(),
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, "Key"))
        ),
      ]),
      factory.createIntersectionTypeNode([
        factory.createTypeReferenceNode("Key"),
        factory.createTypeLiteralNode([]),
      ]),
      factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
    )
  );
}

/**
 * Generate accessor functions namespace.
 */
function generateAccessorNamespace(
  ctx: MacroContext,
  serviceName: string,
  methods: ServiceMethodInfo[]
): ts.ModuleDeclaration {
  const factory = ctx.factory;
  const statements: ts.Statement[] = [];

  // The key of the interface's marker member (markInterface): a type only.
  statements.push(
    factory.createVariableStatement(
      [
        factory.createModifier(ts.SyntaxKind.ExportKeyword),
        factory.createModifier(ts.SyntaxKind.DeclareKeyword),
      ],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            SERVICE_KEY,
            undefined,
            factory.createTypeReferenceNode(
              factory.createQualifiedName(ctx.ensureImport("Context", "effect"), "TagTypeId")
            )
          ),
        ],
        ts.NodeFlags.Const
      )
    )
  );

  // Generate const accessor for the Tag
  statements.push(
    factory.createVariableStatement(
      [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            factory.createIdentifier("Tag"),
            undefined,
            undefined,
            factory.createIdentifier(`${serviceName}Tag`)
          ),
        ],
        ts.NodeFlags.Const
      )
    )
  );

  // Generate Effect.serviceFunctionEffect for each method
  for (const method of methods) {
    // Accessors are `export const <name>`; a quoted/computed method name has no
    // identifier form (it stays reachable through the Tag).
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(method.name)) continue;
    const accessor = factory.createVariableStatement(
      [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            factory.createIdentifier(method.name),
            undefined,
            undefined,
            factory.createCallExpression(
              factory.createPropertyAccessExpression(
                ctx.ensureImport("Effect", "effect"),
                factory.createIdentifier("serviceFunctionEffect")
              ),
              undefined,
              [
                factory.createIdentifier(`${serviceName}Tag`),
                factory.createArrowFunction(
                  undefined,
                  undefined,
                  [
                    factory.createParameterDeclaration(
                      undefined,
                      undefined,
                      factory.createIdentifier("_")
                    ),
                  ],
                  undefined,
                  factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                  factory.createPropertyAccessExpression(
                    factory.createIdentifier("_"),
                    factory.createIdentifier(method.name)
                  )
                ),
              ]
            )
          ),
        ],
        ts.NodeFlags.Const
      )
    );
    statements.push(accessor);
  }

  return factory.createModuleDeclaration(
    [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
    factory.createIdentifier(serviceName),
    factory.createModuleBlock(statements),
    ts.NodeFlags.Namespace
  );
}

/**
 * @service attribute macro.
 *
 * Transforms an interface into an Effect Context.Tag service with:
 * - A Context.Tag class for dependency injection
 * - A namespace with accessor functions for each method (and `Tag`, which
 *   `layer<Service>(…)` uses, so a renamed import of the interface still works)
 */
export const serviceAttribute: AttributeMacro = defineAttributeMacro({
  name: "service",
  module: "@typesugar/effect",
  mustExpand: true,
  description: "Define an Effect service from an interface with Context.Tag",
  validTargets: ["interface"],
  form: "tag",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (!ts.isInterfaceDeclaration(target)) {
      ctx.reportError(target, "@service can only be applied to interfaces");
      return target;
    }

    const serviceName = target.name.text;

    // Extract method information
    const methods = extractMethods(ctx, target);

    if (methods.length === 0) {
      ctx.reportWarning(
        target,
        `@service interface '${serviceName}' has no methods. Consider adding methods that return Effect.Effect<...>.`
      );
    }

    // Nothing is registered: `layer` and `resolveLayer` find this service
    // from the interface declaration itself, through the checker
    // (service-layer-index.ts), whichever file is transformed first.
    //
    // The generated `${serviceName}Tag` class is a Context.Tag — an Effect —
    // but the checker cannot see it this pass. Record it in std's live
    // same-pass registry so `db << DatabaseTag` in a seq:/par: block in this
    // file infers "Effect" (docs review r3 guides-a #6).
    registerSynthesizedTypeConstructor(ctx.sourceFile.fileName, `${serviceName}Tag`, "Effect");

    // Generate outputs
    const outputs: ts.Node[] = [];

    // 1. Keep the original interface, with a member that names the service
    outputs.push(markInterface(ctx, target));

    // 2. Generate the Context.Tag class
    outputs.push(generateTagClass(ctx, target, serviceName));

    // 3. Generate the accessor namespace
    outputs.push(generateAccessorNamespace(ctx, serviceName, methods));

    return outputs;
  },
});

/**
 * Runtime placeholder for @service (should be transformed at compile time).
 * This is a no-op decorator that signals to the macro system.
 */
export function service<T>(_target: T): T {
  return _target;
}
