import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../renderer/src/test/headless-chromium";

// Compare the controlled textarea after a retained field is shown with a fresh restore.
it.skipIf(!headless.binary)("loads stored drafts in both directions and preserves the native undo behaviour", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-draft-fields-"));
  try {
    const bundle = await build({
      stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { useShownDraft } from "./apps/renderer/src/surfaces/shownDraft";
        import { keptDrafts } from "./apps/renderer/src/surfaces/memory";
        const copies = [new Map(), new Map()];
        const roots = ["column", "side"].map(id => createRoot(document.getElementById(id)));
        const field = i => document.querySelectorAll("textarea")[i];
        function Field({i, chat, active}) {
          const [draft, set] = useShownDraft(chat, active, () => keptDrafts.onShow(chat, copies[i].get(chat)) ?? { text: "", files: [] });
          return <textarea value={draft.text} onChange={e => {
            const next = { text: e.target.value, files: [] };
            copies[i].set(chat, next);
            keptDrafts.save(chat, next);
            set(next);
          }} />;
        }
        const show = (i, chat, active = true) => flushSync(() => roots[i].render(<Field key={chat} i={i} chat={chat} active={active}/>));
        const type = (i, text) => {
          const el = field(i);
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, el.value + text);
          flushSync(() => el.dispatchEvent(new Event("input", {bubbles: true})));
        };
        const results = [];
        for (const source of [1, 0]) {
          const target = 1 - source, chat = "child-" + source;
          show(target, chat); type(target, "old"); show(target, chat, false);
          show(source, chat); type(source, " from source"); show(source, chat, false);
          show(target, chat);
          const promotion = field(target).value;
          type(target, "!");
          results.push([promotion, keptDrafts.onShow(chat).text]);
        }
        // Native Chromium undo after a restored draft, first with the control's
        // single writer, then with the side edit stored before the column loads.
        function undoAfterLoad(chat, sideEdit) {
          show(0, chat); type(0, "a"); show(0, "away");
          if (sideEdit) { show(1, chat); type(1, "X"); show(1, "parked"); }
          show(0, chat);
          const el = field(0);
          el.focus(); el.setSelectionRange(el.value.length, el.value.length);
          const before = el.value;
          flushSync(() => document.execCommand("insertText", false, "Y"));
          const typed = el.value;
          const undone = flushSync(() => document.execCommand("undo"));
          return [before, typed, undone, el.value];
        }
        results.push(undoAfterLoad("control", false), undoAfterLoad("promoted", true));
        // The pool can keep the destination textarea parked rather than remounting it.
        show(0, "retained"); field(0).focus();
        flushSync(() => document.execCommand("insertText", false, "a"));
        show(0, "retained", false);
        show(1, "retained"); type(1, "X");
        show(0, "retained", true);
        field(0).focus(); field(0).setSelectionRange(2, 2);
        const loaded = field(0).value;
        flushSync(() => document.execCommand("insertText", false, "Y"));
        const typed = field(0).value;
        const undone = flushSync(() => document.execCommand("undo"));
        results.push([loaded, typed, undone, field(0).value]);
        show(0, "single"); type(0, "word");
        const retained = field(0);
        retained.focus(); retained.setSelectionRange(2, 2);
        flushSync(() => document.execCommand("insertText", false, "Z"));
        const caret = retained.selectionStart, scroll = retained.scrollTop;
        show(0, "single", false); show(0, "single", true);
        results.push([retained === field(0), document.activeElement === retained,
          retained.selectionStart === caret, retained.scrollTop === scroll,
          retained.value, flushSync(() => document.execCommand("undo")), retained.value]);
        document.getElementById("result").textContent = JSON.stringify(results);
      ` },
      bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
    });
    await writeFile(join(dir, "fields.js"), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, "fields.html"), '<div id="column"></div><div id="side"></div><pre id="result"></pre><script src="fields.js"></script>');
    const result = await dumpDom(join(dir, "fields.html"), { limitMs: 20_000 });
    expect(result.status, result.stderr.slice(-500)).toBe(0);
    const output = /<pre id="result">([^<]*)<\/pre>/.exec(result.stdout)?.[1];
    const expected = ["old from source", "old from source!"];
    expect(output).toBe(JSON.stringify([expected, expected, ["a","aY",true,"a"], ["aX","aXY",true,"aX"], ["aX","aXY",true,"aX"], [true,true,true,true,"woZrd",true,"word"]]));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);
