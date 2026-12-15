// Artefatti v3: a web draft's artifacts moved into the native drafts store (the slot is emptied
// once read): each that reads comes along, one that does not costs only itself.
import { expect, it } from "vitest";
import { keptArtifacts, legacyDraftReader } from "./native-draft-migration";
import { artifactReferenceKey } from "../../packages/contracts/src/artifact-references";

const page = (id: string, title = "T") => ({ kind: "page", id, title });

it("keeps each artifact that reads, once, at most twelve", () => {
  const raw = [page("p1"), { kind: "nope" }, page("bad id"), page("p1", "again"), 7, { kind: "media", id: "m1", name: "a.png" }];
  expect(keptArtifacts(raw)?.map(artifactReferenceKey)).toEqual(["page:p1", "media:m1"]);
  expect(keptArtifacts(Array.from({ length: 20 }, (_, i) => page(`p${i}`)))).toHaveLength(12);
  expect(keptArtifacts([{ kind: "nope" }])).toBeUndefined();
  expect(keptArtifacts("x")).toBeUndefined();
  // A title cut in an emoji comes out well-formed (U+FFFD), as the native side reads it.
  expect(keptArtifacts([page("p2", "ciao \ud83d")])?.[0]).toMatchObject({ title: "ciao �" });
  expect(keptArtifacts([page("p3", "ok 🚀")])?.[0]).toMatchObject({ title: "ok 🚀" });
});

it("the legacy draft comes with its readable artifacts, not without the list", async () => {
  const raw = JSON.stringify({ text: "t", files: [], selection: { provider: "codex", model: "m", effort: "high", fast: false }, artifacts: [page("p1"), { kind: "nope" }] });
  const contents = { executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: Array<{ code: string }>) => (code.includes("removeItem") ? true : raw) };
  const read = legacyDraftReader("token", "http://127.0.0.1", () => contents as never);
  const found = await read("chat");
  expect(found?.draft.text).toBe("t");
  expect(found?.draft.artifacts).toEqual([page("p1")]);
});
