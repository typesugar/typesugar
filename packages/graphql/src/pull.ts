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
  type IntrospectionQuery,
} from "graphql";

const TIMEOUT_MS = 60_000;

const USAGE = `Usage: typesugar schema pull graphql --url <endpoint> [options]

  --url <endpoint>           The GraphQL endpoint to ask for its schema
  -o, --out <file>           Where to write it (default: schema.graphql)
  -H, --header "Name: value" A request header, such as Authorization. Repeatable`;

/** Run the command with the arguments after `pull graphql`. */
export async function pull(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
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
  if (!values.url) throw new Error(`--url is missing.\n\n${USAGE}`);
  if (!/\.(graphqls?|gql)$/.test(values.out)) {
    throw new Error(`--out must name a .graphql, .graphqls or .gql file, not "${values.out}".`);
  }

  const text = await fetchSchema(endpoint(values.url), headers(values.header));
  const file = path.resolve(values.out);
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : undefined;
  if (before === text) {
    console.log(`${values.out} is up to date.`);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // In one step, so that a running editor or watch never reads half a schema.
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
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
  // A server that predates one of these options rejects the query.
  const full = getIntrospectionQuery({
    specifiedByUrl: true,
    inputValueDeprecation: true,
    oneOf: true,
  });
  let result = await post(url, headers, full);
  if (!result.data) result = await post(url, headers, getIntrospectionQuery());
  if (!result.data) {
    throw new Error(
      `${url.host} didn't return its schema: ${result.problem}\n` +
        `Some servers turn introspection off. Then save the schema from the server's repository instead.`
    );
  }
  return printSchema(lexicographicSortSchema(buildClientSchema(result.data))) + "\n";
}

interface Answer {
  readonly data?: IntrospectionQuery;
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
    const target = response.headers.get("location");
    throw new Error(`${url.host} redirects to ${target}. Pass that address as --url.`);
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
