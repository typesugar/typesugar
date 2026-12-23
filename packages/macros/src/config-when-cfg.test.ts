/**
 * Do `config.when` and `cfg`/`@cfgAttr` read conditions the same way (PEP-070 D2)?
 * The grammar and its answers are one evaluator's. The values are not: each
 * looks a name up in its own settings.
 */
import { describe, it, expect, afterEach } from "vitest";
import { config } from "@typesugar/core";
import { evaluateCfgCondition, setCfgConfig } from "./cfg.js";

const values = {
  flag: true,
  off: false,
  platform: "node",
  level: 2,
  text: "2",
  empty: "",
  nothing: null,
  zero: 0,
  a: { b: { c: true, "d-e": "x" } },
};

const answer = (evaluate: (condition: string) => boolean, condition: string) => {
  try {
    return evaluate(condition);
  } catch (error) {
    return (error as Error).message;
  }
};

afterEach(() => {
  config.reset();
  setCfgConfig({});
});

describe("config.when and cfg conditions", () => {
  it.each([
    ["flag", true],
    [" flag ", true],
    ["!flag", false],
    ["off", false],
    ["missing", false],
    ["!missing.deeper", true],
    ["a.b.c", true],
    ["a.b", true],
    ["a.b.d-e == 'x'", true],
    ["platform === 'node'", true],
    ['platform != "browser"', true],
    ["level == 2 && text === 2", true],
    ["level == '2'", true],
    ["zero", false],
    ["empty == ''", true],
    ["nothing == null", true],
    ["missing == undefined", true],
    ["missing == 'undefined'", false],
    ["flag == true && off == false", true],
    ["(off || flag) && !(off)", true],
    ["off && off || flag", true],
    ["'a || b' == 'a || b'", true],
    ["", false],
    ["level > 1", /Unsupported/],
    ["flag &&", /Unsupported/],
    ["platform == 'node", /unterminated/],
  ])("give the same answer to %j", (condition, expected) => {
    config.reset();
    config.set(values as never);
    setCfgConfig(values);
    const cfg = answer(evaluateCfgCondition, condition);
    if (expected instanceof RegExp) expect(cfg).toMatch(expected);
    else expect(cfg).toBe(expected);
    expect(answer(config.evaluate, condition)).toBe(cfg);
  });

  it("look names up in different settings", () => {
    config.set({ onlyInConfig: true } as never);
    setCfgConfig({ onlyInCfg: true });
    expect(config.evaluate("onlyInConfig")).toBe(true);
    expect(evaluateCfgCondition("onlyInConfig")).toBe(false);
    expect(config.evaluate("onlyInCfg")).toBe(false);
    expect(evaluateCfgCondition("onlyInCfg")).toBe(true);
  });
});
