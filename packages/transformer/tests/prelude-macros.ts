/**
 * Macros of the package that the tests' files are in, imported from a file of theirs. TypeScript
 * sees what they expand to: the call would stay if that were plain data.
 */
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";

/** The text of the file (`./prelude.ts`) that a test imports them from. */
export const PRELUDE_SOURCE = `export declare function triple(n: number): number;
export declare function keys<T>(): string[];
export declare function textOf(file: string): string;
`;

const module = "@typesugar/transformer";

globalRegistry.register(
  defineExpressionMacro({
    name: "triple",
    module,
    expand: ({ factory }, _call, [n]) => factory.createMultiply(factory.createNumericLiteral(3), n),
  })
);

/** `["id"] as string[]` */
globalRegistry.register(
  defineExpressionMacro({
    name: "keys",
    module,
    expand: ({ factory, typeChecker }, call) => {
      const type = typeChecker.getTypeFromTypeNode(call.typeArguments![0]);
      const names = type.getProperties().map((p) => factory.createStringLiteral(p.name));
      const text = factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
      return factory.createAsExpression(
        factory.createArrayLiteralExpression(names),
        factory.createArrayTypeNode(text)
      );
    },
  })
);

/** `"what is in it" as string` */
globalRegistry.register(
  defineExpressionMacro({
    name: "textOf",
    module,
    expand: (ctx, _call, [name]) => {
      const { factory, sourceFile } = ctx;
      const file = path.resolve(path.dirname(sourceFile.fileName), (name as ts.StringLiteral).text);
      ctx.addDependency(file);
      return factory.createAsExpression(
        factory.createStringLiteral(fs.readFileSync(file, "utf-8")),
        factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
      );
    },
  })
);
