import { describe, expect, it } from "vitest";
import { valuePositions } from "../src/html-positions.js";

/** The verdict for each value: `text`, `url`, or why it is refused. */
const at = (parts: TemplateStringsArray, ..._values: unknown[]) =>
  valuePositions(parts).map((p) => (p.kind === "error" ? p.reason : p.kind));

const V = 0;

describe("positions html accepts", () => {
  it("text and plain-text quoted attributes", () => {
    expect(at`${V}`).toEqual(["text"]);
    expect(at`<p>${V}</p>${V}<br/>${V}`).toEqual(["text", "text", "text"]);
    expect(at`<P TITLE = "a ${V} > ${V}" class='x ${V}'>${V}</P>`).toEqual(Array(4).fill("text"));
    expect(at`<td data-id="${V}" aria-label="${V}" colspan="${V}">`).toEqual(Array(3).fill("text"));
    expect(at`a < ${V}, 1<2 ${V}, &lt; ${V}, &${V}`).toEqual(Array(4).fill("text"));
  });

  it("after comments, declarations and stray end tags in the literal text", () => {
    expect(at`<!doctype html><!-- <a title= --><p>${V}`).toEqual(["text"]);
    expect(at`<!--><p>${V}<!---><p>${V}<!-- --!><p>${V}`).toEqual(["text", "text", "text"]);
    expect(at`</><p>${V}</ x="><p>${V}<?x y><p>${V}`).toEqual(["text", "text", "text"]);
  });

  it("text of <textarea> and <title>, and what follows a simple <script> or <style>", () => {
    expect(at`<textarea>${V}</textarea><title>a ${V}</title>`).toEqual(["text", "text"]);
    expect(at`<style>a > b { color: red }</style><p>${V}</p>`).toEqual(["text"]);
    expect(at`<script>if (a < b) go("x")</script><p title="${V}">`).toEqual(["text"]);
  });

  it("inside <svg> and <template>", () => {
    expect(at`<svg class="${V}"><title>${V}</title><text>${V}</text></svg>${V}`).toEqual(
      Array(4).fill("text")
    );
    expect(at`<template><p title="${V}">${V}</p></template>`).toEqual(["text", "text"]);
  });

  it("URLs whose scheme is literal, or is one value that can be checked", () => {
    expect(at`<a href="${V}">`).toEqual(["url"]);
    expect(at`<a href=" ${V} ">`).toEqual(["url"]);
    expect(at`<img src="${V}/a/${V}?w=${V}">`).toEqual(["url", "text", "text"]);
    expect(at`<a href="https://h.example/o?id=${V}&n=${V}">`).toEqual(["text", "text"]);
    expect(at`<a href="/o/${V}"><a href="#${V}"><a href="mailto:${V}">`).toEqual(
      Array(3).fill("text")
    );
  });
});

describe("positions html refuses", () => {
  const refused: [string, string[], RegExp][] = [
    ["unquoted attribute", at`<a title=${V}>`, /unquoted attribute 'title'/],
    ["later in an unquoted attribute", at`<a title=x${V}>`, /unquoted attribute 'title'/],
    ["attribute name", at`<img ${V}>`, /outside a quoted attribute/],
    ["part of an attribute name", at`<img data-${V}="x">`, /outside a quoted attribute/],
    ["after a quoted attribute", at`<img alt="x"${V}>`, /outside a quoted attribute/],
    ["tag name", at`<${V}>`, /as a tag name/],
    ["part of a tag name", at`<h${V}>`, /in a tag name/],
    ["end tag name", at`</${V}>`, /as a tag name/],
    ["comment", at`<!-- ${V} -->`, /inside a comment/],
    ["declaration", at`<!${V}>`, /inside a comment or declaration/],
    ["event handler", at`<a ONCLICK="go('${V}')">`, /event handler 'onclick'/],
    ["style attribute", at`<p style="color:${V}">`, /style attribute/],
    ["srcdoc", at`<iframe srcdoc="${V}">`, /attribute of <iframe>/],
    ["script", at`<script>const a = ${V};</script>`, /inside <script>/],
    ["script src", at`<script src="${V}">`, /attribute of <script>/],
    ["style element", at`<STYLE>a{color:${V}}</STYLE>`, /inside <style>/],
    ["noscript", at`<noscript>${V}</noscript>`, /inside <noscript>/],
    ["svg animation", at`<svg><set to="${V}">`, /attribute of <set>/],
    ["svg link", at`<svg><a xlink:href="${V}">`, /isn't known to hold plain text/],
    ["unknown attribute", at`<div x-on:click="${V}">`, /isn't known to hold plain text/],
    ["form target", at`<form action="${V}">`, /isn't known to hold plain text/],
    ["refresh", at`<meta http-equiv="refresh" content="0;${V}">`, /http-equiv/],
    ["refresh, content first", at`<meta content="0;${V}" http-equiv="refresh">`, /http-equiv/],
    ["part of a scheme", at`<a href="java${V}">`, /scheme/],
    ["scheme before a colon", at`<a href="${V}:x">`, /scheme/],
    ["scheme behind a character reference", at`<a href="&#106;${V}">`, /scheme/],
    ["scheme in the literal text", at`<a href="javascript:${V}">`, /scheme/],
    ["names of object members", at`<p constructor="${V}">`, /'constructor' of <p>/],
    ["prototype", at`<p __proto__="${V}">`, /'__proto__' of <p>/],
    ["unfinished tag", at`<meta http-equiv="refresh" content="${V}"`, /no closing '>'/],
    ["unfinished attribute", at`<p title="${V}`, /no closing '>'/],
    ["after CDATA", at`<svg><![CDATA[ x ]]><p>${V}`, /CDATA/],
    ["after <plaintext>", at`<plaintext>${V}`, /plaintext/],
  ];
  it.each(refused)("%s", (_name, verdicts, reason) => {
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatch(reason);
  });

  it("two values that build a scheme together", () => {
    expect(at`<a href="${V}${V}">`).toEqual([
      expect.stringMatching(/scheme/),
      expect.stringMatching(/scheme/),
    ]);
  });

  it("everything after markup inside an element that may hold raw text", () => {
    // <svg><style> holds markup, so this value is outside the title attribute there.
    expect(at`<svg><style><a title="</style><img title="${V}">`[0]).toMatch(/inside <style>/);
    expect(at`<select><title></b x="</title><p title="${V}">`[0]).toMatch(/inside <title>/);
    expect(at`<noscript><img alt="x"></noscript><p>${V}</p>`[0]).toMatch(/inside <noscript>/);
    expect(at`<script><!--<script></script><p>${V}</p>`[0]).toMatch(/inside <script>/);
  });

  it("the character it uses to mark values", () => {
    expect(at`\uE000<p>${V}</p>`[0]).toMatch(/U\+E000/);
  });
});
