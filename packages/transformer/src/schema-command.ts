/**
 * `typesugar schema pull <provider>` (PEP-067): saves a schema that a tool or
 * a server holds to a file, which the provider's macro then reads. The command
 * belongs to the provider's package, `@typesugar/<provider>/pull`, taken from the
 * project, so the CLI depends on no schema language.
 */

import { createRequire } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const PEP = "https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md";

const USAGE = `Usage: typesugar schema pull <provider> [options]

Saves a schema to a file in your repository. Experimental.
The one provider is graphql, in the package @typesugar/graphql, which was not
on npm yet when this version of typesugar was released.
Run "typesugar schema pull <provider> --help" for a provider's options.`;

/** Why `name` has no command to run, for a failed lookup of `name/pull`. */
function notFound(name: string, error: unknown): string {
  if ((error as NodeJS.ErrnoException).code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
    return `${name} has no schema to pull. The one provider is graphql.`;
  }
  const missing = `${name} is not installed in ${process.cwd()}.`;
  return name === "@typesugar/graphql"
    ? `${missing} It is experimental, and was not on npm yet when this version of typesugar ` +
        `was released, so there may be nothing to install. Its state is in PEP-067: ${PEP}`
    : `${missing} The one provider is graphql.`;
}

/** Run the command; returns the exit code. */
export async function runSchemaCommand(args: readonly string[]): Promise<number> {
  const [action, provider, ...rest] = args;
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    if (action !== "pull" || !provider || provider.startsWith("-")) {
      console.log(USAGE);
      return 0;
    }
  }
  if (action !== "pull" || !provider || !/^[a-z][a-z0-9-]*$/.test(provider)) {
    console.error(USAGE);
    return 1;
  }

  const name = `@typesugar/${provider}`;
  let entry: string;
  try {
    entry = createRequire(path.join(process.cwd(), "package.json")).resolve(`${name}/pull`);
  } catch (error) {
    console.error(notFound(name, error));
    return 1;
  }
  try {
    const { pull } = (await import(pathToFileURL(entry).href)) as {
      pull(args: string[]): Promise<void>;
    };
    await pull(rest);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
