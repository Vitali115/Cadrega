import { buildCore } from "./build-core.mjs";
import { build } from "esbuild";
import { build as viteBuild } from "vite";
import react from "@vitejs/plugin-react";
import { wgslVitePlugin } from "@vgpu/wgsl/loader-vite";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { realpathSync, existsSync, mkdirSync, rmSync, renameSync, copyFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { copyFile } from "node:fs/promises";
import { generateLightTheme } from "./generate-light-theme.mjs";
import { recordFile, recordOutputs, writeBuildManifest } from "./build-manifest.mjs"; // build-manifest
export async function buildAll() {
  await buildCore();
  await build({
    entryPoints: { "check-core": "packages/core/src/check-core.cjs" },
    bundle: true,
    outdir: "dist/core",
    outExtension: { ".js": ".cjs" },
    platform: "node",
    format: "cjs",
    metafile: true,
    plugins: [recordOutputs],
  });
  await build({
    entryPoints: {
      main: "apps/desktop/main.ts",
      preload: "apps/desktop/preload.ts",
      "app-page-preload": "apps/desktop/app-page-preload.ts",
      "check-shield": "apps/desktop/check-shield.ts",
      "check-shield-preload": "apps/desktop/check-shield-preload.ts",
      // A Collaudo in the background: what a page could show by itself is a no-op (background-pages.ts).
      "background-preload": "apps/desktop/background-preload.ts",
    },
    outdir: "dist/desktop",
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron", "./check-shield.node"],
    sourcemap: true,
    metafile: true, // build-manifest
    plugins: [recordOutputs], // build-manifest
  });
  buildNative("check-shield", "shielded checks cannot start", ["AppKit", "CoreGraphics"]);
  buildNative("glass", "the pill keeps painted surfaces");
  buildNative("openwith", "«Apri» lists only the default app");
  buildNative("trackpad", "swipes read their gestures from wheel events alone");
  buildNative("remote", "in helper mode the shell can show no surface", ["AppKit", "QuartzCore", "ApplicationServices"]);
  buildNative("nlembed", "search by meaning offers only downloaded models", ["Foundation", "NaturalLanguage"]);
  buildHistoryCommand();
  // The light theme is derived from the dark stylesheets on every build.
  await generateLightTheme();
  await viteBuild({
    root: "apps/renderer",
    plugins: [react(), wgslVitePlugin()],
    // @pierre/diffs' highlighter workers import code-split chunks; the default
    // iife worker format cannot hold them and fails the build.
    worker: { format: "es" },
    resolve: {
      alias: {
        "@cadrega/contracts": resolve("packages/contracts/src/index.ts"),
        "@cadrega/i18n": resolve("packages/i18n/src/index.ts"),
        "@cadrega/client": resolve("packages/client/src/index.ts"),
      },
    },
    build: {
      outDir: resolve("dist/renderer"),
      emptyOutDir: true,
      // Shiki's grammars and the Oniguruma wasm are large chunks, but each is
      // loaded lazily, the first time a file of that language is shown.
      chunkSizeWarningLimit: 2048,
      // Function names survive in a build meant for profiling (scripts/stress-switch).
      ...(process.env.CADREGA_BUILD_READABLE === "1" ? { minify: false } : {}),
      rollupOptions: {
        input: {
          main: resolve("apps/renderer/index.html"),
          canvasAgent: resolve("apps/renderer/canvas-agent.html"),
        },
      },
    },
  });
  // The emoji set of the Bot chats ships emojibase-data's names and keywords.
  await copyFile(
    "node_modules/emojibase-data/LICENSE",
    resolve("dist/renderer/emojibase-data-LICENSE.txt"),
  );
  // three.js (MIT) is bundled in the Dispositivo tab's 3D stage.
  await copyFile("node_modules/three/LICENSE", resolve("dist/renderer/three-LICENSE.txt"));
  // Diffs, the file tree and the code editor are Pierre's, Apache-2.0; the
  // tree's NOTICE credits the MIT code it derives from (Apache 2.0 §4d).
  await copyFile(
    "node_modules/@pierre/diffs/LICENSE.md",
    resolve("dist/renderer/pierre-diffs-LICENSE.txt"),
  );
  await copyFile(
    "node_modules/@pierre/trees/LICENSE.md",
    resolve("dist/renderer/pierre-trees-LICENSE.txt"),
  );
  await copyFile(
    "node_modules/@pierre/trees/NOTICE.md",
    resolve("dist/renderer/pierre-trees-NOTICE.txt"),
  );
  // The pierre-dark/light token colours are @pierre/theme's data (Apache-2.0,
  // NOTICE for the MIT GitHub theme it derives from). pnpm does not hoist it:
  // it is found from @pierre/diffs, the package that depends on it.
  const pierreTheme = pierreThemeRoot();
  await copyFile(`${pierreTheme}/LICENSE`, resolve("dist/renderer/pierre-theme-LICENSE.txt"));
  await copyFile(`${pierreTheme}/NOTICE.md`, resolve("dist/renderer/pierre-theme-NOTICE.txt"));
  // Inter, the interface font, from @fontsource-variable/inter 5.3.0: SIL OFL 1.1.
  await copyFile(
    "apps/renderer/src/fonts/Inter-LICENSE.txt",
    resolve("dist/renderer/inter-LICENSE.txt"),
  );
  writeBuildManifest("dist"); // build-manifest
}
/** The folder of the @pierre/theme that @pierre/diffs resolves. */
export function pierreThemeRoot() {
  // From the real folder: pnpm's link in node_modules would resolve from the top.
  const diffs = realpathSync(resolve("node_modules/@pierre/diffs/package.json"));
  // Forward slashes on every system (Windows resolves with backslashes; its file calls take both).
  const entry = createRequire(diffs).resolve("@pierre/theme").split(sep).join("/");
  return entry.slice(0, entry.lastIndexOf("/@pierre/theme/") + "/@pierre/theme".length);
}
// Run as a script on any system (on Windows a file URL's pathname is never the script's path).
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await buildAll();

/**
 * The agents' history command (crates/history-cli), built with cargo into dist/bin on every
 * platform: the core names it in the provider's instructions. Without cargo the core uses the
 * same pipe in Node (dist/core/history.mjs), slower to start.
 */
export function buildHistoryCommand() {
  const name = process.platform === "win32" ? "cadrega-history.exe" : "cadrega-history";
  const destination = `dist/bin/${name}`;
  try {
    execFileSync("cargo", ["build", "--release", "--quiet", "-p", "cadrega-history"], { stdio: ["ignore", "ignore", "pipe"] });
    mkdirSync("dist/bin", { recursive: true });
    const temporary = `${destination}.${process.pid}.tmp`;
    copyFileSync(join("target", "release", name), temporary);
    renameSync(temporary, destination);
    recordFile(destination); // build-manifest
  } catch (error) {
    rmSync(destination, { force: true });
    console.warn(`cadrega-history: native build failed, agents use the Node script\n${String(error.stderr ?? error).slice(0, 400)}`);
  }
}

/**
 * The macOS modules (apps/desktop/native/*.mm), built with clang against
 * Node-API: the same binary loads in Electron. `glass` is the real glass under
 * the pill's elements; `openwith` lists the apps that open a file; `trackpad` tells
 * when fingers touch and lift. Without a compiler or headers the app does without
 * them, as `fallback` says. `remote` gives the native shell a surface's layers, its
 * two fingers and its accessibility tree (helper mode, docs/shell.md).
 */
export function buildNative(name, fallback, frameworks = ["AppKit", "QuartzCore"]) {
  if (process.platform !== "darwin") return;
  const destination = `dist/desktop/${name}.node`;
  const temporary = `${destination}.${process.pid}.tmp`;
  const unavailable = (reason) => {
    rmSync(destination, { force: true });
    rmSync(temporary, { force: true });
    if (name === "check-shield" || process.env.CADREGA_REQUIRE_NATIVE === "1") throw new Error(`${name}: ${reason}`);
    console.warn(`${name}: ${reason}, ${fallback}`);
  };
  const headers = join(dirname(dirname(process.execPath)), "include", "node");
  if (!existsSync(join(headers, "node_api.h"))) {
    unavailable("Node-API headers not found");
    return;
  }
  mkdirSync("dist/desktop", { recursive: true });
  try {
    execFileSync("clang++", [
      "-std=c++17", "-x", "objective-c++", "-fobjc-arc", "-O2", "-shared",
      "-undefined", "dynamic_lookup", "-mmacosx-version-min=12.0",
      "-arch", process.arch === "x64" ? "x86_64" : "arm64",
      "-I", headers, ...frameworks.flatMap((framework) => ["-framework", framework]),
      `apps/desktop/native/${name}.mm`, "-o", temporary,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    renameSync(temporary, destination);
    recordFile(destination); // build-manifest
  } catch (error) {
    unavailable("native build failed\n" + String(error.stderr ?? error).slice(0, 400));
  }
}
