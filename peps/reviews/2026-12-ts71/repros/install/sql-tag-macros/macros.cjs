// A macro package as its author would write it: its own require("typescript"), next to typesugar's API.
const ts = require("typescript");
const { defineExpressionMacro, globalRegistry } = require("@typesugar/core");
globalRegistry.register(defineExpressionMacro({ name: "lineOf", module: "sql-tag-macros", description: "the line of the call", expand: (ctx, call) => ts.factory.createNumericLiteral(ts.getLineAndCharacterOfPosition(ctx.sourceFile, call.getStart()).line + 1) }));
globalRegistry.register(defineExpressionMacro({ name: "double", module: "sql-tag-macros", description: "n * 2", expand: (ctx, call, [n]) => ts.isNumericLiteral(n) ? ts.factory.createNumericLiteral(Number(n.text) * 2) : ts.factory.createMultiply(n, ts.factory.createNumericLiteral(2)) }));
