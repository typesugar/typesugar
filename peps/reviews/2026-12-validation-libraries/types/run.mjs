// What does each library's ~standard.validate give at run time?
import * as z from "zod";
import * as z3 from "zod3";
import * as v from "valibot";
import { type } from "arktype";
import * as y from "yup";
import Joi from "joi";
import * as d from "decoders";
import * as ss from "superstruct";
import { Type } from "@sinclair/typebox";
import * as t from "io-ts";
import * as E from "effect";
import Ajv from "ajv";
const L = {
  zod: z.object({ name: z.string(), tags: z.array(z.object({ n: z.number() })) }),
  zod3: z3.object({ name: z3.string(), tags: z3.array(z3.object({ n: z3.number() })) }),
  valibot: v.object({ name: v.string(), tags: v.array(v.object({ n: v.number() })) }),
  arktype: type({ name: "string", tags: type({ n: "number" }).array() }),
  yup: y.object({
    name: y.string().strict().required(),
    tags: y.array(y.object({ n: y.number().strict().required() })).required(),
  }),
  joi: Joi.object({
    name: Joi.string().required(),
    tags: Joi.array().items(Joi.object({ n: Joi.number().strict().required() })),
  }),
  decoders: d.object({ name: d.string, tags: d.array(d.object({ n: d.number })) }),
  superstruct: ss.object({ name: ss.string() }),
  typebox: Type.Object({}),
  iots: t.type({}),
  effect: E.Schema.Struct({
    name: E.Schema.String,
    tags: E.Schema.Array(E.Schema.Struct({ n: E.Schema.Number })),
  }),
  ajv: new Ajv.default().compile({ type: "object" }),
};
if (E.Schema.toStandardSchemaV1) L.effectStd = E.Schema.toStandardSchemaV1(L.effect);
const bad = { name: 1, tags: [{ n: 1 }, { n: "x" }] },
  good = { name: "a", tags: [{ n: 1 }] };
for (const [k, s] of Object.entries(L)) {
  const st = s["~standard"];
  if (!st) {
    console.log(k.padEnd(12), typeof s, "no ~standard");
    continue;
  }
  const r = st.validate(bad),
    g = st.validate(good);
  console.log(
    k.padEnd(12),
    typeof s,
    "vendor=" + st.vendor,
    "keys=" + Object.keys(st),
    "async=" + (r instanceof Promise),
    "json=" + !!st.jsonSchema,
    JSON.stringify((await r).issues?.map((i) => ({ m: i.message, p: i.path }))),
    "same value:",
    (await g).value === good
  );
}
const a = z.string().refine(async (s) => s.length > 2);
try {
  console.log("zod async refine:", a["~standard"].validate("a"));
} catch (e) {
  console.log("throws", e.message);
}
console.log("zod string, bad, with async refine:", a["~standard"].validate(1));
const va = v.pipeAsync(
  v.string(),
  v.checkAsync(async () => true)
);
console.log("valibot async:", va["~standard"].validate("a"));
try {
  L.zod.parse(bad);
} catch (e) {
  console.log("zod.parse throws", e.constructor.name);
}
