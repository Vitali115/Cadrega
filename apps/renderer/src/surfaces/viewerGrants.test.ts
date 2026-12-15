import { describe, expect, it } from "vitest";
import { viewerGrants } from "./viewerGrants";

describe("the overlay page's word on the viewer's places (Astra's fifth and sixth reviews)", () => {
  it("says a place taken back once a commit draws no frame of it, and only once", () => {
    const said: string[] = [];
    const grants = viewerGrants((id) => said.push(id));
    grants.drawn({ viewer: { id: "viewer#10" }, revoked: [] });
    expect(said, "in force: nothing to say").toEqual([]);
    grants.drawn({ viewer: null, revoked: ["viewer#10"] });
    expect(said).toEqual(["viewer#10"]);
    // Other commits with the same list (the helper keeps it until it hears the word): once.
    grants.drawn({ viewer: null, revoked: ["viewer#10"] });
    grants.drawn({ viewer: { id: "viewer#11" }, revoked: ["viewer#10"] });
    expect(said).toEqual(["viewer#10"]);
  });

  it("a page that starts after a grant and its revocation went by says it from the list it reads", () => {
    // Sixth review: the page subscribed late and read only `viewer: null`; the list names the id.
    const said: string[] = [];
    viewerGrants((id) => said.push(id)).drawn({ viewer: null, revoked: ["viewer#10"] });
    expect(said).toEqual(["viewer#10"]);
  });

  it("two contexts in one render: the grant replaced by another, the first said, the second kept", () => {
    const said: string[] = [];
    const grants = viewerGrants((id) => said.push(id));
    grants.drawn({ viewer: { id: "viewer#12" }, revoked: ["viewer#10"] });
    expect(said).toEqual(["viewer#10"]);
    // A context with nothing of the viewer (another layer's args, the theme) says nothing new.
    grants.drawn({});
    expect(said).toEqual(["viewer#10"]);
  });

  it("a place still drawn is never said, even when listed", () => {
    const said: string[] = [];
    viewerGrants((id) => said.push(id)).drawn({ viewer: { id: "viewer#9" }, revoked: ["viewer#9"] });
    expect(said).toEqual([]);
  });
});
