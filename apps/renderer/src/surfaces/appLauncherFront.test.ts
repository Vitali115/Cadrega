// Sol's note on stage 3, in the separate full app («Apri», and this Mac's own window): a launcher's
// success that answers late does not take the person back to the new chat once they went elsewhere.
// The REAL `created` of App.tsx, evaluated with a fixture.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

const source = readFileSync("apps/renderer/src/App.tsx", "utf8");
function created(ctx: Record<string, unknown>) {
  const start = source.indexOf("  const created = async (id: string) => {");
  const end = source.indexOf("  // A deleted Bot's tabs go with it.", start);
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", `with(ctx){${js}; return created;}`)(ctx) as (id: string) => Promise<void>;
}

for (const [where, front, goes] of [
  ["the new chat's page still in front", { selected: "", imagine: false }, true],
  ["another chat in front", { selected: "other-chat", imagine: false }, false],
  ["the Immagini page in front", { selected: "", imagine: true }, false],
] as const) {
  it(`a launcher's late success with ${where}: ${goes ? "its chat comes in front" : "the person stays where they went"}`, async () => {
    const selects: string[] = [];
    const adopted: string[] = [];
    const run = created({
      inFront: { current: front },
      client: {},
      workspaceStore: () => ({ adoptDraft: (id: string) => adopted.push(id) }),
      select: async (id: string) => void selects.push(id),
    });
    await run("made");
    expect(adopted, "its tabs go with it either way").toEqual(["made"]);
    expect(selects).toEqual(goes ? ["made"] : []);
  });
}
