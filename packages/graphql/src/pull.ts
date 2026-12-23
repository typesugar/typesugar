/**
 * `typesugar schema pull graphql`: save a server's schema to a file that `gql`
 * reads. The only code in this package that uses the network, and nothing the
 * compiler or the editor loads imports it (PEP-067, "Snapshots").
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import {
  buildClientSchema,
  getIntrospectionQuery,
  lexicographicSortSchema,
  printSchema,
  type IntrospectionOptions,
  type IntrospectionQuery,
} from "graphql";

const TIMEOUT_MS = 60_000;

const USAGE = `Usage: typesugar schema pull graphql --url <endpoint> [options]

  --url <endpoint>           The GraphQL endpoint to ask for its schema
  -o, --out <file>           Where to write it (default: schema.graphql)
  -H, --header "Name: value" A request header, such as Authorization. Repeatable`;

/** Run the command with the arguments after `pull graphql`. */
export async function pull(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    // Rejected below, because parseArgs would print the argument.
    allowPositionals: true,
    options: {
      url: { type: "string" },
      out: { type: "string", short: "o", default: "schema.graphql" },
      header: { type: "string", short: "H", multiple: true, default: [] },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length > 0) {
    // Most likely the value of an unquoted header, so not repeated here.
    throw new Error(`Unexpected argument. Put quotes around a header: --header "Name: value".`);
  }
  if (!values.url) throw new Error(`--url is missing.\n\n${USAGE}`);
  if (!/\.(graphqls?|gql)$/.test(values.out)) {
    throw new Error(`--out must name a .graphql, .graphqls or .gql file, not "${values.out}".`);
  }

  const text = await fetchSchema(endpoint(values.url), headers(values.header));
  let file = path.resolve(values.out);
  let before: string | undefined;
  if (fs.existsSync(file)) {
    file = fs.realpathSync(file); // so that a link stays one
    before = fs.readFileSync(file, "utf-8");
  }
  // git can check the file out with Windows line endings.
  if (before?.replaceAll("\r\n", "\n") === text) {
    console.log(`${values.out} is up to date.`);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // In one step, so that a running editor or watch never reads half a schema.
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log(
    before === undefined
      ? `Wrote ${values.out}. Name it as the "schema" in your .graphqlrc.yml, and commit both.`
      : `Updated ${values.out}.`
  );
}

function endpoint(text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new Error(`--url must be an http or https URL.`);
  }
  if (url.username || url.password) {
    throw new Error(`--url can't hold a user name or password. Send them with --header.`);
  }
  return url;
}

function headers(lines: readonly string[]): Headers {
  const result = new Headers({ accept: "application/json", "user-agent": "typesugar" });
  for (const line of lines) {
    const colon = line.indexOf(":");
    // Its text may be a secret, so the message doesn't repeat it.
    if (colon < 1) throw new Error(`--header must look like "Name: value".`);
    const name = line.slice(0, colon).trim();
    try {
      result.set(name, line.slice(colon + 1).trim());
    } catch {
      throw new Error(`The header "${name}" has a name or value HTTP doesn't allow.`);
    }
  }
  result.set("content-type", "application/json");
  return result;
}

/** The endpoint's schema as SDL, sorted, so that a later pull has a small diff. */
async function fetchSchema(url: URL, headers: Headers): Promise<string> {
  const options = await introspectionOptions(url, headers);
  const { __schema } = await ask<IntrospectionQuery>(url, headers, getIntrospectionQuery(options));
  return printSchema(lexicographicSortSchema(buildClientSchema({ __schema }))) + "\n";
}

/** The fields of one introspection type, with each one's arguments. */
type MetaType = { fields: { name: string; args: { name: string }[] }[] } | null;
const FIELDS = "{ fields { name args { name } } }";
const META_QUERY = `{
  __schema { __typename }
  schema: __type(name: "__Schema") ${FIELDS}
  type: __type(name: "__Type") ${FIELDS}
  field: __type(name: "__Field") ${FIELDS}
  inputValue: __type(name: "__InputValue") ${FIELDS}
  directive: __type(name: "__Directive") ${FIELDS}
}`;
type Meta = Record<"schema" | "type" | "field" | "inputValue" | "directive", MetaType>;

/**
 * What the server's introspection can tell. Asking for more than it knows is
 * an error, and asking for less silently leaves things out: a deprecated
 * argument, or that a directive can be repeated.
 */
async function introspectionOptions(url: URL, headers: Headers): Promise<IntrospectionOptions> {
  const meta = await ask<Meta>(url, headers, META_QUERY);
  const field = (type: keyof Meta, name: string) =>
    meta[type]?.fields.find((candidate) => candidate.name === name);
  const listsDeprecated = (type: keyof Meta, name: string) =>
    field(type, name)?.args.some((arg) => arg.name === "includeDeprecated") ?? false;

  const deprecatedInputs = [
    listsDeprecated("field", "args"),
    listsDeprecated("directive", "args"),
    listsDeprecated("type", "inputFields"),
    !!field("inputValue", "isDeprecated"),
  ];
  const inputValueDeprecation = deprecatedInputs.every(Boolean);
  if (!meta.type || (!inputValueDeprecation && deprecatedInputs.some(Boolean))) {
    console.warn(
      `Warning: ${url.host} can't list its deprecated arguments and input fields, ` +
        `so any it has are missing from the file.`
    );
  }
  return {
    inputValueDeprecation,
    directiveIsRepeatable: !!field("directive", "isRepeatable"),
    schemaDescription: !!field("schema", "description"),
    specifiedByUrl: !!field("type", "specifiedByURL"),
    oneOf: !!field("type", "isOneOf"),
  };
}

/** Ask an introspection query. */
async function ask<Data>(url: URL, headers: Headers, query: string): Promise<Data> {
  const { data, problem } = await post(url, headers, query);
  if (data) return data as Data;
  throw new Error(
    `${url.host} didn't return its schema: ${problem}\n` +
      `Some servers turn introspection off. Then save the schema from the server's repository instead.`
  );
}

interface Answer {
  readonly data?: { __schema: unknown };
  readonly problem?: string;
}

async function post(url: URL, headers: Headers, query: string): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query }),
      // Following one would send the headers to wherever it points.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const { cause, message } = error as Error;
    throw new Error(`Can't reach ${url.host}: ${cause instanceof Error ? cause.message : message}`);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel(); // An open one keeps the process alive.
    const target = response.headers.get("location");
    throw new Error(
      target && URL.canParse(target, url.href)
        ? `${url.host} redirects to ${new URL(target, url)}. Pass that address as --url.`
        : `${url.host} answered with a redirect (HTTP ${response.status}) that names no address.`
    );
  }
  const body = await response.text();
  try {
    const { data, errors } = JSON.parse(body);
    if (data?.__schema) return { data };
    const messages = Array.isArray(errors) ? errors.map((error) => error?.message) : [];
    return { problem: messages.join("\n") || `HTTP ${response.status}` };
  } catch {
    return { problem: `HTTP ${response.status}, and the answer isn't JSON` };
  }
}
