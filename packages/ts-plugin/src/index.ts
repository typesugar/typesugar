/**
 * TypeScript server plugin for typesugar.
 *
 * Delegates to `@typesugar/transformer`'s language service, which expands
 * macros before TypeScript sees a file and maps results back to the source.
 * If that engine can't be loaded, the plugin reports why in every file that
 * imports typesugar: tsserver itself only writes it to its log.
 */

import type * as ts from "typescript";

type PluginFactory = (modules: { typescript: typeof ts }) => ts.server.PluginModule;

/** The engine sets this on a project's host while it serves that project. */
const ACTIVE_INSTANCE = Symbol.for("typesugar.languageService.activeInstance");

/** This plugin sets this on a project's host when it reports a load failure there. */
const REPORTS_FAILURE = Symbol.for("typesugar.tsPlugin.reportsLoadFailure");

const TYPESUGAR_MODULE = /^(?:typesugar|@typesugar\/[^/]+)(?:\/|$)/;

const HELP_URL = "https://typesugar.org/getting-started/editor-setup#troubleshooting";

function init(modules: { typescript: typeof ts }): ts.server.PluginModule {
  try {
    const engine = require("@typesugar/transformer/language-service") as
      | PluginFactory
      | { default: PluginFactory };
    return ("default" in engine ? engine.default : engine)(modules);
  } catch (error) {
    // Node appends the require stack to the first line.
    const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0];
    return { create: (info) => reportLoadFailure(modules.typescript, info, reason) };
  }
}

/** The project's language service, plus one error on each file's first typesugar import. */
function reportLoadFailure(
  tsModule: typeof ts,
  info: ts.server.PluginCreateInfo,
  reason: string
): ts.LanguageService {
  const { languageService } = info;
  const log = info.project.projectService.logger;
  log.info(`[typesugar] @typesugar/ts-plugin could not load the editor engine: ${reason}`);

  // The engine expands nothing in a file outside any tsconfig.json or in a
  // dependency's own project, so there is nothing to report there.
  const projectName = info.project.getProjectName();
  if (
    projectName.includes("/dev/null/inferredProject") ||
    projectName.split(/[\\/]/).includes("node_modules")
  ) {
    return languageService;
  }

  // tsserver loads plugins again on each project reload, around the service it
  // already has.
  const marks = info.languageServiceHost as unknown as Record<symbol, unknown>;
  if (marks[REPORTS_FAILURE]) return languageService;
  marks[REPORTS_FAILURE] = true;

  const getSemanticDiagnostics: ts.LanguageService["getSemanticDiagnostics"] = (fileName) => {
    const diagnostics = languageService.getSemanticDiagnostics(fileName);
    // The project's own copy of the engine can load before or after this one.
    if (marks[ACTIVE_INSTANCE]) return diagnostics;
    const file = languageService.getProgram()?.getSourceFile(fileName);
    if (!file || file.isDeclarationFile) return diagnostics;
    const specifier = file.statements
      .filter(tsModule.isImportDeclaration)
      .map((statement) => statement.moduleSpecifier)
      .find((node) => tsModule.isStringLiteral(node) && TYPESUGAR_MODULE.test(node.text));
    if (!specifier) return diagnostics;
    const start = specifier.getStart(file);
    return [
      ...diagnostics,
      {
        file,
        start,
        length: specifier.end - start,
        category: tsModule.DiagnosticCategory.Error,
        code: 9999,
        source: "typesugar",
        messageText:
          `typesugar's editor plugin failed to load, so macros are not expanded in the editor: ` +
          `${reason.replace(/\.?$/, ".")} See ${HELP_URL}`,
      },
    ];
  };
  return { ...languageService, getSemanticDiagnostics };
}

export = init;
