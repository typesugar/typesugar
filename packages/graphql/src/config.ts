/**
 * Which schema a file's queries are checked against, from the project's
 * graphql-config file (https://the-guild.dev/graphql/config).
 *
 * This reads the file format, not the `graphql-config` package: that package
 * loads about 100 others, to fetch schemas from URLs and to run configs written
 * in TypeScript, and a macro must do neither (PEP-067, Decision 2).
 */

import * as path from "node:path";
import picomatch from "picomatch";
import { globSync } from "tinyglobby";
import type * as ts from "typescript";
import { parse as parseYaml } from "yaml";
import { SchemaError, type SchemaInputs, type SchemaSite } from "@typesugar/schema-provider";

const CONFIG_NAMES = ["graphql.config", ".graphqlrc"];
const DATA_EXTENSIONS = [".json", ".yaml", ".yml"];
const OTHER_EXTENSIONS = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".toml"];

const SUPPORTED_NAMES = [
  ...CONFIG_NAMES.flatMap((name) => DATA_EXTENSIONS.map((extension) => name + extension)),
  ".graphqlrc",
];
const UNSUPPORTED_NAMES = CONFIG_NAMES.flatMap((name) =>
  OTHER_EXTENSIONS.map((extension) => name + extension)
);

/** The project name graphql-config gives a config without `projects`. */
const DEFAULT_PROJECT = "default";

interface Project {
  readonly name: string;
  readonly schema: readonly string[];
  readonly documents: readonly string[];
  readonly exclude: readonly string[];
}

export interface GraphQLInputs extends SchemaInputs {
  readonly configPath: string;
}

export function findProject(site: SchemaSite): GraphQLInputs {
  const configPath = findConfig(site);
  const directory = path.dirname(configPath);
  const project = projectOf(site, configPath, readProjects(site, configPath));
  return {
    configPath,
    project: project.name,
    files: schemaFiles(site, directory, project.schema),
  };
}

// ---------------------------------------------------------------------------
// Finding and reading the config
// ---------------------------------------------------------------------------

function findConfig(site: SchemaSite): string {
  for (let directory = path.dirname(site.fileName); ; directory = path.dirname(directory)) {
    for (const name of SUPPORTED_NAMES) {
      const candidate = path.join(directory, name);
      // Recorded whether or not it exists: creating it re-expands the call.
      if (site.hash(candidate) !== undefined) return candidate;
    }
    // Recorded too: one that is added here comes before a config further up.
    const unsupported = UNSUPPORTED_NAMES.find(
      (name) => site.hash(path.join(directory, name)) !== undefined
    );
    if (unsupported) {
      throw new SchemaError(
        `gql can't use ${site.displayPath(path.join(directory, unsupported))}: loading it would run ` +
          `its code in the editor and the build. Write the config as YAML or JSON (.graphqlrc.yml).`
      );
    }
    if (directory === site.root || directory === path.dirname(directory)) break;
  }
  throw new SchemaError(
    `gql needs a GraphQL config naming the schema. ` +
      `Create .graphqlrc.yml in "${site.root}" with the line "schema: path/to/schema.graphql".`
  );
}

const parsedConfigs = new Map<string, { hash: string; projects: readonly Project[] }>();

function readProjects(site: SchemaSite, configPath: string): readonly Project[] {
  const known = parsedConfigs.get(configPath);
  if (known && known.hash === site.hash(configPath)) return known.projects;
  // Kept under the hash of what is parsed: the file can change after `hash`.
  const { text, hash } = site.read(configPath);

  const invalid = (problem: string) =>
    new SchemaError(`${site.displayPath(configPath)}: ${problem}`);
  let config: unknown;
  try {
    // JSON is YAML too, so one parser reads every supported form.
    config = parseYaml(text);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error));
  }
  if (!isRecord(config)) throw invalid(`expected a "schema" or "projects" key.`);

  const { projects: named } = config;
  if (named !== undefined && !isRecord(named)) throw invalid(`"projects" must be a mapping.`);
  const projects = Object.entries(named ?? { [DEFAULT_PROJECT]: config }).map(([name, project]) =>
    parseProject(name, project, (problem) =>
      invalid(named === undefined ? problem : `project "${name}": ${problem}`)
    )
  );
  if (projects.length === 0) throw invalid(`"projects" is empty.`);
  parsedConfigs.set(configPath, { hash, projects });
  return projects;
}

function parseProject(
  name: string,
  project: unknown,
  invalid: (problem: string) => SchemaError
): Project {
  // graphql-config accepts a bare pointer as a project.
  const fields = isRecord(project) ? project : { schema: project };
  const strings = (key: string): string[] => {
    const value = fields[key];
    const items =
      value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
    return items.map((item) => {
      // A schema with request headers is written `{ "https://...": { headers } }`.
      const pointer = isRecord(item) ? Object.keys(item)[0] : item;
      if (typeof pointer !== "string") throw invalid(`"${key}" must be a path, a glob or a list.`);
      if (/^[a-z]+:\/\//i.test(pointer)) {
        throw invalid(
          `"${pointer}" is a URL, and a build must not depend on the network. ` +
            `Save the schema with "typesugar schema pull graphql --url ${pointer}" and name that file.`
        );
      }
      if (pointer.includes("\${")) {
        throw invalid(`"${pointer}" uses an environment variable, which gql doesn't support.`);
      }
      return pointer;
    });
  };
  const schema = strings("schema");
  if (schema.length === 0) throw invalid(`"schema" is missing.`);
  return {
    name,
    schema,
    documents: [...strings("documents"), ...strings("include")],
    exclude: strings("exclude"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Matching a file to its project
// ---------------------------------------------------------------------------

/**
 * graphql-config's own lookup takes the first match, and falls back to a
 * project without globs. Checking queries against the wrong schema is worse
 * than an error, so exactly one project must match.
 */
function projectOf(site: SchemaSite, configPath: string, projects: readonly Project[]): Project {
  const names = (some: readonly Project[]) => some.map((project) => project.name).join(", ");
  const config = site.displayPath(configPath);
  const { member } = site;
  if (member) {
    const named = projects.find((project) => project.name === member.name);
    if (named) return named;
    throw new SchemaError(
      `${config} has no project "${member.name}". Its projects: ${names(projects)}.`,
      member.node
    );
  }
  if (projects.length === 1) return projects[0];

  const relative = path.relative(path.dirname(configPath), site.fileName).split(path.sep).join("/");
  const matches = projects.filter((project) => ownsFile(project, relative));
  if (matches.length === 1) return matches[0];

  throw new SchemaError(
    matches.length === 0
      ? `${relative} belongs to no project in ${config}. ` +
          `Add it to the "documents" globs of one of: ${names(projects)}. ` +
          `Or name the project in the tag: gql.${projects[0].name}.`
      : `${relative} belongs to more than one project in ${config}: ${names(matches)}. ` +
          `Make their "documents" globs exclusive.`
  );
}

function ownsFile(project: Project, relativePath: string): boolean {
  const globs = project.documents.map(withoutDotSlash);
  const included = globs.filter((glob) => !glob.startsWith("!"));
  const ignore = [
    ...globs.filter((glob) => glob.startsWith("!")).map((glob) => withoutDotSlash(glob.slice(1))),
    ...project.exclude.map(withoutDotSlash),
  ];
  return included.length > 0 && picomatch(included, { dot: true, ignore })(relativePath);
}

function withoutDotSlash(glob: string): string {
  return glob.replace(/^\.\//, "");
}

// ---------------------------------------------------------------------------
// Schema files
// ---------------------------------------------------------------------------

/** Globs are expanded once per program, not once per call site. */
const expandedGlobs = new WeakMap<ts.Program, Map<string, readonly string[]>>();

function schemaFiles(
  site: SchemaSite,
  directory: string,
  pointers: readonly string[]
): readonly string[] {
  const ignore = pointers.filter((pointer) => pointer.startsWith("!")).map((p) => p.slice(1));
  const files = pointers
    .filter((pointer) => !pointer.startsWith("!"))
    .flatMap((pointer) =>
      picomatch.scan(pointer).isGlob
        ? filesMatching(site, directory, pointer, ignore)
        : [site.resolve(directory, pointer)]
    );
  // Two patterns can match the same file.
  return [...new Set(files)];
}

function filesMatching(
  site: SchemaSite,
  directory: string,
  glob: string,
  ignore: readonly string[]
): readonly string[] {
  // Before searching, so that `../../**` doesn't walk the disk to be refused.
  site.resolve(directory, picomatch.scan(glob).base);
  site.ctx.doNotCache(`the files that match "${glob}"`);

  let globs = expandedGlobs.get(site.ctx.program);
  if (!globs) expandedGlobs.set(site.ctx.program, (globs = new Map()));
  const key = [directory, glob, ...ignore].join("\0");
  let files = globs.get(key);
  if (!files) {
    files = globSync(glob, { cwd: directory, ignore: ["**/node_modules/**", ...ignore] })
      .sort()
      .map((file) => site.resolve(directory, file));
    globs.set(key, files);
  }
  if (files.length === 0) {
    throw new SchemaError(
      `No schema file matches "${glob}". After adding one, save this file to check it again.`
    );
  }
  return files;
}
