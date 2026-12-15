import { expect, it } from "vitest";
import { SearchQueryError, searchTerms } from "./search-terms";

it("keeps literal operators and emoji without inventing an FTS token", () => {
  for (const token of ["→", "->", "=>", "::", "🙂"]) {
    for (const query of [token, `"${token}"`]) {
      expect(searchTerms(query)).toEqual({ fts: null, plain: [], literals: [token], any: false });
      expect(searchTerms(query, "phrase").literals).toEqual([token]);
    }
  }
  expect(searchTerms("→ ::")).toMatchObject({ literals: ["→", "::"] });
});

it("indexes words and retains tokens which unicode61 would lose", () => {
  expect(searchTerms("$HOME foo::bar C++ a→b #123 @nome")).toEqual({
    fts: '"HOME" "foo bar" "C" "a b" "123" "nome"',
    plain: ["HOME", "foo", "bar", "C", "a", "b", "123", "nome"],
    literals: ["$HOME", "foo::bar", "C++", "a→b", "#123", "@nome"],
    any: false,
  });
  expect(searchTerms('contratt* "di affitto"', "any")).toEqual({
    fts: '"contratt"* OR "di affitto"', plain: ["contratt", "di affitto"], literals: [], any: true,
  });
  expect(searchTerms("città e mare", "phrase")).toEqual({
    fts: '"città e mare"', plain: ["città e mare"], literals: [], any: false,
  });
});

it("rejects empty searches with an identifiable input error", () => {
  for (const query of ["", "  ", '"', '""', '"  "', "*", "***", '"" *']) {
    for (const match of ["any", "all", "phrase"] as const) {
      expect(() => searchTerms(query, match)).toThrow(SearchQueryError);
      expect(() => searchTerms(query, match)).toThrow(/word or symbol/);
    }
  }
});
