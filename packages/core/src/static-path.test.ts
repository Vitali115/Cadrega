import path from "node:path";
import { describe, expect, it } from "vitest";
import { rendererFile } from "./static-path";

describe("the renderer's files, confined to its folder", () => {
  it("serves its files on macOS and Linux, and nothing outside", () => {
    const root = "/Applications/Cadrega.app/Contents/Resources/dist/renderer";
    expect(rendererFile(root, "/", path.posix)).toBe(`${root}/index.html`);
    expect(rendererFile(root, "/assets/app-1a2b.js", path.posix)).toBe(`${root}/assets/app-1a2b.js`);
    expect(rendererFile(root, "/a%20b.css", path.posix)).toBe(`${root}/a b.css`);
    expect(rendererFile(root, "/../desktop/main.cjs", path.posix)).toBeUndefined();
    expect(rendererFile(root, "/%2e%2e/%2e%2e/secret", path.posix)).toBeUndefined();
    expect(rendererFile(root, "/..", path.posix)).toBeUndefined();
    expect(rendererFile(root, "/.", path.posix)).toBeUndefined();
    // A sibling folder whose name begins with the root's is not inside it.
    expect(rendererFile(root, "/../renderer-old/index.html", path.posix)).toBeUndefined();
    expect(rendererFile(root, "/x%00.html", path.posix)).toBeUndefined();
    expect(rendererFile(root, "/%E0%A4%A", path.posix)).toBeUndefined();
  });

  it("serves its files on Windows, where resolve writes backslashes", () => {
    const root = "C:\\Program Files\\Cadrega\\resources\\dist\\renderer";
    expect(rendererFile(root, "/", path.win32)).toBe(`${root}\\index.html`);
    expect(rendererFile(root, "/assets/app-1a2b.js", path.win32)).toBe(`${root}\\assets\\app-1a2b.js`);
    expect(rendererFile(root, "/fonts/inter.woff2", path.win32)).toBe(`${root}\\fonts\\inter.woff2`);
    expect(rendererFile(root, "/../desktop/main.cjs", path.win32)).toBeUndefined();
    // A backslash encoded in the path is a separator on Windows: resolved, then refused.
    expect(rendererFile(root, "/..%5C..%5C..%5CWindows%5Cwin.ini", path.win32)).toBeUndefined();
    expect(rendererFile(root, "/../renderer-old/index.html", path.win32)).toBeUndefined();
    expect(rendererFile("C:\\", "/Windows/win.ini", path.win32)).toBe("C:\\Windows\\win.ini");
  });

  it("is what the core's static handler uses", async () => {
    const { readFileSync } = await import("node:fs");
    const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
    expect(server).toContain("rendererFile(");
    expect(server).not.toMatch(/startsWith\(root \+ "\/"\)/);
  });
});
