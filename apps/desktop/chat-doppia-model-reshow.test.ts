import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../renderer/src/test/headless-chromium";

// Compare the controlled textarea after a retained field is shown with a fresh restore.
it.skipIf(!headless.binary)("a single native field keeps its optimistic model choice when shown again before configure replies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-draft-fields-"));
  try {
    const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
    const afterHook = source.split("useShownDraft<Draft>(key, nativeChat && draftShown, ", 2)[1];
    const initializer = afterHook.slice(0, afterHook.indexOf("\n  });") + "\n  }".length);
    const bundle = await build({
      stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { useShownDraft } from "./apps/renderer/src/surfaces/shownDraft";
        import { keptDrafts } from "./apps/renderer/src/surfaces/memory";
        const root = createRoot(document.getElementById("column"));
        const key = "child", edit = undefined, nativeChat = true, simple = false;
        const chatSelection = { model: "current" };
        const ownSelection = chatSelection, drafts = new Map();
        const readShownDraft = key => keptDrafts.onShow(key, drafts.get(key));
        const picked = { current: null };
        let setDraft;
        function Field({active}) {
          const [draft, set] = useShownDraft(key, active, ${initializer});
          setDraft = set;
          return <textarea value={draft.selection.model} readOnly />;
        }
        const show = active => flushSync(() => root.render(<Field active={active} />));
        const initial = { text: "my draft", files: [], selection: chatSelection };
        keptDrafts.save(key, initial);
        drafts.set(key, initial);
        show(true);
        const choice = { ...initial, selection: { model: "picked" } };
        keptDrafts.save(key, choice); drafts.set(key, choice);
        flushSync(() => setDraft(choice));
        picked.current = choice.selection; // choose keeps this until configure answers.
        const field = () => document.querySelector("textarea");
        const results = [field().value];
        show(false); show(true);
        results.push(field().value);
        document.getElementById("result").textContent = JSON.stringify(results);
      ` },
      bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
    });
    await writeFile(join(dir, "fields.js"), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, "fields.html"), '<div id="column"></div><div id="side"></div><pre id="result"></pre><script src="fields.js"></script>');
    const result = await dumpDom(join(dir, "fields.html"), { limitMs: 20_000 });
    expect(result.status, result.stderr.slice(-500)).toBe(0);
    const output = /<pre id="result">([^<]*)<\/pre>/.exec(result.stdout)?.[1];
    expect(output).toBe(JSON.stringify(["picked", "picked"]));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);
