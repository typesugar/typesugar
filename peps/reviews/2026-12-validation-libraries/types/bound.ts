import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as z from "zod";
import * as z3 from "zod3";
import * as v from "valibot";
import { type } from "arktype";
import * as y from "yup";
import Joi from "joi";
import * as ss from "superstruct";
import * as tb from "@sinclair/typebox";
import * as t from "io-ts";
import * as d from "decoders";
import { Schema as E } from "effect";
import type { ValidateFunction } from "ajv";
declare const $std: StandardSchemaV1;
declare const $guard: (value: unknown) => value is any;
const zod = z.object({ a: z.string() }),
  zod3 = z3.object({ a: z3.string() }),
  zodT = z.string().transform(Number),
  zodAny = z.any(),
  zodNever = z.never();
const val = v.object({ a: v.string() }),
  ark = type({ a: "string" }),
  yup = y.object({ a: y.string() }),
  joi = Joi.object<{ a: string }>(),
  dec = d.object({ a: d.string });
const superstr = ss.object({ a: ss.string() }),
  typebox = tb.Type.Object({}),
  iots = t.type({ a: t.string }),
  effect = E.Struct({ a: E.String }),
  effectStd = E.toStandardSchemaV1(effect);
declare const ajv: ValidateFunction<{ a: string }>;
declare const guard: (x: unknown) => x is { a: string };
declare const narrow: (x: string | number) => x is string;
declare const pred: (x: unknown) => boolean;
