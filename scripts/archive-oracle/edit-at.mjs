// The archive differential's byte-exact JSON editor (packages/persistence/src/archive-differential.test.ts
// reads it from here), shared with wire 4's mask of the «letta» pair (wire4.mjs): one editor for
// every comparison that takes something out of a stored record.

/**
 * A JSON text with the members at `remove` taken out and the string values at `mask` replaced,
 * every other byte as stored: duplicate keys, spacing and number spellings stay, so a change
 * anywhere else shows. `*` is any array index. A text that is not JSON is returned as it is.
 */
export function editAt(text, remove, mask) {
  let i = 0;
  const fail = () => { throw new SyntaxError("not JSON"); };
  const ws = () => { const s = i; while (i < text.length && " \t\n\r".includes(text[i])) i++; return text.slice(s, i); };
  const str = () => {
    const s = i;
    if (text[i] !== '"') fail();
    for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    if (i >= text.length) fail();
    return text.slice(s, ++i);
  };
  const at = (path, rules) => rules.some(rule => rule.length === path.length && rule.every((p, k) => p === "*" ? typeof path[k] === "number" : p === path[k]));
  const literal = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const value = (path) => {
    const open = text[i];
    if (open === "{" || open === "[") {
      i++;
      const close = open === "{" ? "}" : "]", kept = [];
      const lead = ws();
      if (text[i] === close) { i++; return open + lead + close; }
      let first = lead;
      for (let n = 0; ; n++) {
        let head = first, sub;
        if (open === "{") {
          const keyText = str();
          head += keyText + ws();
          if (text[i] !== ":") fail();
          i++;
          head += ":" + ws();
          sub = [...path, JSON.parse(keyText)];
        } else sub = [...path, n];
        const start = i, inner = value(sub), raw = text.slice(start, i), tail = ws();
        if (!(open === "{" && at(sub, remove)))
          kept.push(head + (raw.startsWith('"') && at(sub, mask) ? '"‹reason›"' : inner) + tail);
        if (text[i] === ",") { i++; first = ws(); continue; }
        if (text[i] !== close) fail();
        i++;
        return open + kept.join(",") + close;
      }
    }
    if (open === '"') return str();
    literal.lastIndex = i;
    const m = literal.exec(text);
    if (!m) fail();
    i += m[0].length;
    return m[0];
  };
  try {
    const lead = ws(), body = value([]), tail = ws();
    if (i !== text.length) fail();
    return lead + body + tail;
  } catch { return text; }
}
