import { describe, expect, it } from "vitest";
import { acceptFilters } from "./file-filters";

describe("a file field's accept as the panel's filters", () => {
  it("takes the composer's picture types by their extensions", () => {
    expect(acceptFilters("image/png,image/jpeg,image/gif,image/webp")).toEqual([{ name: "Files", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]);
  });
  it("takes extensions as written and a kind's usual ones", () => {
    expect(acceptFilters(".json, .TXT")[0].extensions).toEqual(["json", "txt"]);
    expect(acceptFilters("image/*")[0].extensions).toContain("heic");
  });
  it("filters nothing when the field takes anything or a kind without usual extensions", () => {
    expect(acceptFilters("")).toEqual([]);
    expect(acceptFilters("application/*,.pdf")).toEqual([]);
  });
});
