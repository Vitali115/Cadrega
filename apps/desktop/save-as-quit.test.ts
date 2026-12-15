import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { UnsavedFiles } from "./unsaved-files";

vi.mock("electron", () => ({
  ipcMain: {},
  app: {},
  session: {},
  shell: {},
  globalShortcut: {},
  nativeImage: {},
  systemPreferences: {},
}));
vi.mock("./app-host", () => ({}));

it.each(["sealed", "expired", "cancelled"] as const)(
  "accounts for a Save As chooser whose result arrives while %s",
  async (outcome) => {
    const path = "apps/desktop/main.ts";
    const tree = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    let fn = "";
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(tree) === "ipcMain.handle" &&
        node.arguments[0]?.getText(tree) === '"files.saveAs"'
      )
        fn = node.arguments[1]!.getText(tree);
      ts.forEachChild(node, visit);
    }
    visit(tree);
    expect(fn).not.toBe("");
    const source = ts.transpileModule("return (" + fn + ");", {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const unsaved = new UnsavedFiles(() => ({ pages: () => [] }) as never);
    let chosen!: (answer: { canceled: boolean; filePath: string }) => void;
    const selected = new Promise<{ canceled: boolean; filePath: string }>(
      (resolve) => {
        chosen = resolve;
      },
    );
    const save = vi.fn(() => selected);
    const write = vi.fn();
    const bindings = {
      isApp: () => true,
      host: {},
      remoteComputer: () => false,
      fileInside: async () => "/fixture/original",
      dialogMessage: () => undefined,
      actor: () => ({}),
      dialogs: { save },
      saveChosenFile: write,
      unsaved,
      resolve,
    };
    const run = new Function(...Object.keys(bindings), source)(
      ...Object.values(bindings),
    );
    const pending = run({ sender: {} }, "/fixture", "original", "bytes");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const replies: { state: string; files: string[] }[] = [];
    const preflight = unsaved.preflight(
      {
        type: "quit",
        attemptId: 1,
        mode: outcome === "sealed" ? "flush-only" : "ordinary",
        durationMs: 100,
      },
      (answer) => replies.push(answer),
    );
    expect(replies.at(-1)).toMatchObject({
      state: "pending",
      files: ["/fixture/original"],
    });
    if (outcome === "cancelled")
      await unsaved.preflight(
        {
          type: "quit",
          mode: "ordinary",
          release: true,
          attemptId: 1,
          durationMs: 0,
        },
        () => {},
      );
    if (outcome !== "sealed") await preflight;
    chosen({ canceled: false, filePath: "/fixture/export" });
    if (outcome === "sealed") {
      await expect(pending).rejects.toThrow("Riprova dalla scheda File");
      expect(write).not.toHaveBeenCalled();
    } else {
      await expect(pending).resolves.toBe("/fixture/export");
      expect(write).toHaveBeenCalledOnce();
    }
    await preflight;
    expect(replies.every((answer) => answer.state === "pending")).toBe(true);
    expect(replies.at(-1)?.files).toContain("/fixture/original");
    if (outcome !== "sealed") {
      const next: typeof replies = [];
      await unsaved.preflight({type:"quit", attemptId:2, mode:"ordinary", durationMs: 1000}, answer => next.push(answer));
      expect(next.at(-1)).toMatchObject({state:"allow", files:[]});
    }
  },
);
