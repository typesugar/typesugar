/**
 * Where each `${value}` of an `html` template lands, read from the literal parts.
 *
 * Follows the HTML tokenizer (https://html.spec.whatwg.org/multipage/parsing.html#tokenization).
 * How some markup is read depends on more than the text of one template: `<style>`
 * holds raw text in HTML but markup inside `<svg>` or `<select>`, and `<noscript>`
 * depends on whether scripts are on. Where the readings differ, the position is
 * unknown and every later value is refused.
 */

/** `text`: safe once HTML-escaped. `url`: the value also needs its scheme checked. */
export type ValuePosition = { kind: "text" } | { kind: "url" } | { kind: "error"; reason: string };

/** Stands for a value in the joined text. A template that contains it is refused. */
const VALUE = "\uE000";

const SPACE = /[\t\n\f\r ]/;
const LETTER = /[a-zA-Z]/;

/** Elements whose content isn't always read as markup. Only the first two may hold a value. */
const RAW_CONTENT = new Set([
  "textarea",
  "title",
  "script",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
]);
const RAW_WITH_VALUES = new Set(["textarea", "title"]);

/** Elements that load or run something, or rewrite another element: no attribute takes a value. */
const NO_VALUES = new Set([
  "script",
  "style",
  "link",
  "base",
  "iframe",
  "frame",
  "frameset",
  "portal",
  "object",
  "embed",
  "applet",
  "param",
  "use",
  "set",
  "animate",
  "animatemotion",
  "animatetransform",
]);

/** Attributes that browsers use as plain text, a number or a keyword. */
const TEXT_ATTRIBUTES = new Set(
  (
    "abbr accept align alt autocomplete border bgcolor cellpadding cellspacing class color cols " +
    "colspan content datetime decoding dir download enterkeyhint for headers height " +
    "high id inputmode itemprop kind label lang loading low max maxlength media min minlength name " +
    "optimum placeholder property role rows rowspan scope size sizes span srclang start step " +
    "tabindex target title translate type valign value width wrap"
  ).split(" ")
);

const URL_ATTRIBUTES = new Map([
  ["href", new Set(["a", "area"])],
  ["src", new Set(["img", "audio", "video", "source", "track", "input"])],
  ["poster", new Set(["video"])],
  ["cite", new Set(["blockquote", "q", "ins", "del"])],
]);

const TEXT: ValuePosition = { kind: "text" };
const error = (reason: string): ValuePosition => ({ kind: "error", reason });

function isTextAttribute(name: string): boolean {
  return TEXT_ATTRIBUTES.has(name) || /^(?:aria|data)-[a-z0-9-]+$/.test(name);
}

/**
 * One entry per value. After a value whose position leaves the rest of the
 * template unreadable, the list ends, so it can be shorter than the values:
 * it then ends with an error.
 */
export function valuePositions(parts: readonly string[]): ValuePosition[] {
  const out: ValuePosition[] = [];
  const total = parts.length - 1;
  if (parts.some((p) => p.includes(VALUE))) {
    return total > 0 ? [error("in a template that contains the character U+E000")] : [];
  }
  const s = parts.join(VALUE);
  let i = 0;

  /** Ends the scan. `reason` is reported at the next value, if there is one. */
  const stop = (reason: string): ValuePosition[] => {
    if (out.length < total) out.push(error(reason));
    return out;
  };

  while (i < s.length) {
    if (s[i] === VALUE) {
      out.push(TEXT);
      i++;
      continue;
    }
    if (s[i] !== "<") {
      i++;
      continue;
    }

    const next = s[i + 1] ?? "";
    if (next === VALUE) return stop("as a tag name");

    if (next === "!" || next === "?" || (next === "/" && !LETTER.test(s[i + 2] ?? ""))) {
      if (s.startsWith("<![CDATA[", i)) return stop("after a CDATA section");
      const end = s.startsWith("<!--", i) ? commentEnd(s, i + 4) : endAfter(s, ">", i + 2);
      if (s.slice(i, end).includes(VALUE)) {
        return stop(next === "/" ? "as a tag name" : "inside a comment or declaration");
      }
      i = end;
      continue;
    }

    if (next !== "/" && !LETTER.test(next)) {
      i++;
      continue;
    }

    // A start or end tag.
    const isEnd = next === "/";
    i += isEnd ? 2 : 1;
    const nameStart = i;
    while (i < s.length && !SPACE.test(s[i]) && !"/>".includes(s[i])) {
      if (s[i] === VALUE) return stop("in a tag name");
      i++;
    }
    const tag = s.slice(nameStart, i).toLowerCase();

    const firstInTag = out.length;
    // Text added after the template could still change an unfinished tag.
    const unfinished = (): ValuePosition[] => {
      const reason = `in <${tag}>, which has no closing '>' in this template`;
      return out.map((p, at) => (at < firstInTag || p.kind === "error" ? p : error(reason)));
    };

    let refresh = false;
    const contentValues: number[] = [];
    for (;;) {
      while (i < s.length && (SPACE.test(s[i]) || s[i] === "/")) i++;
      if (i >= s.length) return unfinished();
      if (s[i] === ">") {
        i++;
        break;
      }

      const attrStart = i;
      // A leading `=` is part of the name.
      do {
        if (s[i] === VALUE) return stop("inside a tag, outside a quoted attribute");
        i++;
      } while (i < s.length && !SPACE.test(s[i]) && !"/>=".includes(s[i]));
      const attr = s.slice(attrStart, i).toLowerCase();
      if (attr === "http-equiv") refresh = true;

      let j = i;
      while (j < s.length && SPACE.test(s[j])) j++;
      if (s[j] !== "=") continue;
      i = j + 1;
      while (i < s.length && SPACE.test(s[i])) i++;

      const quote = s[i];
      if (quote !== '"' && quote !== "'") {
        while (i < s.length && !SPACE.test(s[i]) && s[i] !== ">") {
          if (s[i] === VALUE) return stop(`in the unquoted attribute '${attr}': add quotes`);
          i++;
        }
        continue;
      }
      const close = s.indexOf(quote, i + 1);
      const text = s.slice(i + 1, close < 0 ? s.length : close);
      if (text.includes(VALUE)) {
        const found = attributePositions(tag, attr, text);
        if (tag === "meta" && attr === "content") contentValues.push(out.length);
        out.push(...found);
      }
      if (close < 0) return unfinished();
      i = close + 1;
    }
    // `<meta http-equiv="refresh" content="...">` navigates.
    if (refresh) {
      for (const at of contentValues) out[at] = error("in the content of a <meta http-equiv>");
    }

    if (isEnd) continue;
    if (tag === "plaintext") return stop("after <plaintext>");
    if (!RAW_CONTENT.has(tag)) continue;

    // Content that every reading ends at the same place: no `<` that could open
    // something, until this element's own end tag.
    const endTag = new RegExp(`^</${tag}[\\t\\n\\f\\r />]`, "i");
    for (; i < s.length; i++) {
      if (s[i] === VALUE) {
        out.push(RAW_WITH_VALUES.has(tag) ? TEXT : error(`inside <${tag}>`));
      } else if (s[i] === "<") {
        if (endTag.test(s.slice(i, i + tag.length + 3))) break;
        if (/[a-zA-Z/!?\uE000]/.test(s[i + 1] ?? "")) {
          return stop(
            `after markup or a '<' inside <${tag}>, which browsers don't always read the same way: ` +
              `move the <${tag}> element out of this template`
          );
        }
      }
    }
  }
  return out;
}

function endAfter(s: string, end: string, from: number): number {
  const at = s.indexOf(end, from);
  return at < 0 ? s.length : at + end.length;
}

function commentEnd(s: string, from: number): number {
  const m = /^-?>|--!?>/.exec(s.slice(from));
  return m ? from + m.index + m[0].length : s.length;
}

function attributePositions(tag: string, attr: string, text: string): ValuePosition[] {
  const literals = text.split(VALUE);
  const all = (p: ValuePosition) => literals.slice(1).map(() => p);

  if (NO_VALUES.has(tag)) return all(error(`in an attribute of <${tag}>`));
  if (URL_ATTRIBUTES.get(attr)?.has(tag)) return urlPositions(attr, literals);
  if (isTextAttribute(attr)) return all(TEXT);
  if (/^on/.test(attr)) return all(error(`in the event handler '${attr}', which runs as script`));
  if (attr === "style") return all(error("in a style attribute, which is read as CSS"));
  return all(error(`in the attribute '${attr}' of <${tag}>, which isn't known to hold plain text`));
}

/**
 * A URL's scheme must come from the literal text, or from one value that can be
 * checked on its own: `href="${url}"`, `href="${base}/orders/${id}"`.
 */
function urlPositions(attr: string, literals: string[]): ValuePosition[] {
  const start = literals[0].replace(/^[\t\n\f\r ]+/, "");
  const rest = literals.slice(2);
  if (start === "") {
    const next = literals[1];
    const whole = literals.length === 2 && /^[\t\n\f\r ]*$/.test(next);
    if (whole || /^[/?#]/.test(next)) return [{ kind: "url" }, ...rest.map(() => TEXT)];
  } else if (/^(?:https?|mailto|tel):/i.test(start) || /^[^:&]*[/?#]/.test(start)) {
    return literals.slice(1).map(() => TEXT);
  }
  const reason =
    `in '${attr}' where the value could change the URL's scheme: pass the whole URL as one value, ` +
    `or start it with text such as 'https://', '/' or './'`;
  return literals.slice(1).map(() => error(reason));
}
