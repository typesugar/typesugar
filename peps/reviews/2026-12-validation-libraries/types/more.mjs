import Joi from "joi";
import * as v from "valibot";
import * as z from "zod";
import * as y from "yup";
import { type } from "arktype";
import * as d from "decoders";
const s = Joi.object({ a: Joi.string(), b: Joi.number().strict() });
console.log(
  "joi default",
  (await s["~standard"].validate({ a: 1, b: "x" })).issues.length,
  "abortEarly:false",
  (await s.options({ abortEarly: false })["~standard"].validate({ a: 1, b: "x" })).issues.length
);
console.log(
  "symbol/map key paths",
  JSON.stringify(
    v
      .map(v.string(), v.number())
      ["~standard"].validate(new Map([["k", "x"]]))
      .issues.map((i) => i.path.map((p) => typeof (p.key ?? p)))
  ),
  z
    .map(z.string(), z.number())
    ["~standard"].validate(new Map([[{ o: 1 }, "x"]]))
    .issues?.map((i) => i.path)
);
console.log(
  "root path",
  z.string()["~standard"].validate(1).issues[0].path,
  v.string()["~standard"].validate(1).issues[0].path,
  type("string")["~standard"].validate(1).issues[0].path,
  d.string["~standard"].validate(1).issues[0].path
);
console.log("yup sync?", y.string()["~standard"].validate("a") instanceof Promise);
const m = {};
for (const [k, f] of Object.entries({ zod: z.string(), val: v.string(), ark: type("string") })) {
  const t = performance.now();
  for (let i = 0; i < 1e6; i++) f["~standard"].validate("a");
  m[k] = Math.round(performance.now() - t);
}
console.log("ns per call", m);
