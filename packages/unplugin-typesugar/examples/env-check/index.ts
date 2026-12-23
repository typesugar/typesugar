import "typesugar/required";
import { fieldNames } from "typesugar";

/** The environment variables this app needs. */
interface Env {
  DATABASE_URL: string;
  PORT: string;
}

const missing = fieldNames<Env>().filter((key) => !process.env[key]);
console.log(missing.length > 0 ? `missing: ${missing.join(", ")}` : "ok");
