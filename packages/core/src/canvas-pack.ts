import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import type { DefaultTreeAdapterMap } from "parse5";
import type { AtRule, Declaration } from "postcss";
import type { FunctionNode } from "postcss-value-parser";
import type { BuildOptions, Loader } from "esbuild";
import { VISUAL_CDN } from "@cadrega/contracts";

/**
 * The parsers and the bundler, loaded at the first pack and kept: the Core's boot never reads them
 * (core.mjs leaves packages external, so a static import was read at every start). postcss also
 * cannot run inside an ESM bundle (its `require("path")`): imported statically, it stopped
 * `scripts/benchmark.mjs`, which bundles the Engine, before it measured anything.
 */
let parsers: Promise<{
  parse5: typeof import("parse5");
  postcss: typeof import("postcss").default;
  valueParser: typeof import("postcss-value-parser");
}> | undefined;
const loadParsers = () =>
  (parsers ??= Promise.all([import("parse5"), import("postcss"), import("postcss-value-parser")]).then(
    ([parse5, postcss, valueParser]) => ({ parse5, postcss: postcss.default, valueParser: valueParser.default }),
  ));
let bundler: typeof import("esbuild") | undefined;
let loadingBundler: Promise<typeof import("esbuild")> | undefined;
/** Only a page with a module script needs esbuild: it is loaded at the first such build. */
const loadBundler = () => (loadingBundler ??= import("esbuild").then((module) => (bundler = module)));

/**
 * esbuild's service, a child of the core its first build starts, pings the core every second for
 * as long as it lives: in the owner's app it lived 28 h after one pack (26 Nov 2026). It goes once
 * no build has run for `idleMs`; the next build starts it again.
 */
export const esbuildService = { idleMs: 60_000 };
let building = 0;
let quiet: ReturnType<typeof setTimeout> | undefined;
const build = (async (options: BuildOptions) => {
  clearTimeout(quiet);
  building++;
  try {
    return await (await loadBundler()).build(options);
  } finally {
    if (--building === 0) {
      quiet = setTimeout(() => void (building || bundler?.stop()), esbuildService.idleMs);
      quiet.unref();
    }
  }
}) as typeof import("esbuild").build;

type Element = DefaultTreeAdapterMap["element"];
type Node = DefaultTreeAdapterMap["node"];
const LIMIT = 20 * 1024 * 1024;
const mime: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};
const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const attr = (el: Element, name: string) =>
  el.attrs.find((a) => a.name === name)?.value;
const set = (el: Element, name: string, value: string) => {
  const found = el.attrs.find((a) => a.name === name);
  if (found) found.value = value;
  else el.attrs.push({ name, value });
};
const remove = (el: Element, ...names: string[]) => {
  el.attrs = el.attrs.filter((a) => !names.includes(a.name));
};
const text = (el: Element) =>
  el.childNodes
    .map((n) =>
      n.nodeName === "#text"
        ? (n as DefaultTreeAdapterMap["textNode"]).value
        : "",
    )
    .join("");
const replaceText = (el: Element, value: string) => {
  el.childNodes = [{ nodeName: "#text", value, parentNode: el }];
};
const cssUnescape = (value: string) =>
  value.replace(/\\([\da-f]{1,6})\s?|\\(.)/gi, (_, hex, char) =>
    hex ? String.fromCodePoint(parseInt(hex, 16) || 0xfffd) : char,
  );

/** Reads and bundles local source without executing it or fetching remote URLs.
 * A manifest records the exact bytes consumed; all dependencies stay in root.
 * Scripts, styles and files from the CDNs stay remote: a page reaches them in
 * the chat and in the canvas alike (VISUAL_CDN). */
export async function packCanvas(
  sourcePath: string,
  rootDirectory?: string,
  signal = new AbortController().signal,
) {
  const { parse5, postcss, valueParser } = await loadParsers();
  const allowed = (url: string) => {
    if (!/^https:\/\//i.test(url)) return false;
    try {
      return (VISUAL_CDN as readonly string[]).includes(new URL(url).origin);
    } catch {
      return false;
    }
  };
  const entry = await realpath(resolve(sourcePath));
  const root = await realpath(resolve(rootDirectory ?? dirname(entry)));
  const files = new Map<string, Buffer>();
  const diagnostics: string[] = [];
  let bytes = 0;
  const fail = (message: string) => {
    if (diagnostics.length < 50) diagnostics.push(message);
  };
  const read = async (path: string) => {
    signal.throwIfAborted();
    const canonical = await realpath(path);
    const rel = relative(root, canonical);
    if (
      rel === ".." ||
      rel.startsWith(".." + sep) ||
      resolve(root, rel) !== canonical
    )
      throw Error(`Dependency is outside rootDirectory: ${path}`);
    const previous = files.get(canonical);
    if (previous) return previous;
    const info = await stat(canonical);
    if (!info.isFile() || info.size > LIMIT || files.size >= 200)
      throw Error("Packaging supports at most 200 files and 20 MB of input");
    const data = await readFile(canonical, { signal });
    bytes += data.length;
    if (bytes > LIMIT) throw Error("Packaging input exceeds 20 MB");
    files.set(canonical, data);
    return data;
  };
  const local = (url: string, from: string) => {
    if (!url || url.startsWith("#") || url.startsWith("data:")) return null;
    if (
      /^[a-z][a-z\d+.-]*:/i.test(url) ||
      url.startsWith("//") ||
      url.startsWith("/")
    )
      throw Error(`Use a relative local resource, not ${url.slice(0, 180)}`);
    return resolve(dirname(from), decodeURIComponent(url.split(/[?#]/)[0]!));
  };
  const asset = async (url: string, from: string) => {
    if (allowed(url)) return url;
    const path = local(url, from);
    if (!path) return url;
    const type = mime[extname(path).toLowerCase()];
    if (!type) throw Error(`Unsupported resource type: ${path}`);
    const fragment = url.includes("#")
      ? "#" + url.split("#").slice(1).join("#")
      : "";
    return `data:${type};base64,${(await read(path)).toString("base64")}${fragment}`;
  };
  const rewriteValue = async (input: string, from: string) => {
    const parsed = valueParser(input);
    const urls: FunctionNode[] = [];
    parsed.walk((n) => {
      if (n.type === "function" && n.value.toLowerCase() === "url") {
        urls.push(n);
        return false;
      }
    });
    for (const node of urls) {
      const original =
        node.nodes.length === 1 && node.nodes[0]!.type === "string"
          ? node.nodes[0]!.value
          : valueParser.stringify(node.nodes).trim();
      const value = await asset(cssUnescape(original), from);
      node.nodes = [
        {
          type: "string",
          quote: '"',
          value,
          sourceIndex: 0,
          sourceEndIndex: value.length,
        },
      ];
    }
    return parsed.toString();
  };
  const css = async (
    input: string,
    from: string,
    stack: string[] = [],
  ): Promise<string> => {
    if (stack.includes(from)) throw Error(`Cyclic CSS import: ${from}`);
    const sheet = postcss.parse(input, { from });
    const imports: AtRule[] = [];
    sheet.walkAtRules("import", (n) => {
      imports.push(n);
    });
    for (const rule of imports) {
      const nodes = valueParser(rule.params).nodes;
      const first = nodes[0];
      const url =
        first?.type === "string"
          ? first.value
          : first?.type === "function" && first.value === "url"
            ? valueParser.stringify(first.nodes).replace(/^['"]|['"]$/g, "")
            : null;
      if (!url) throw Error(`Unsupported CSS import: ${rule.params}`);
      const path = local(cssUnescape(url), from);
      if (!path) throw Error("CSS imports must name local files");
      let content = await css((await read(path)).toString("utf8"), path, [
        ...stack,
        from,
      ]);
      const media = valueParser.stringify(nodes.slice(1)).trim();
      if (/\b(layer|supports)\b/.test(media))
        throw Error(
          "CSS import layer/supports qualifiers require prebundled CSS",
        );
      if (media) content = `@media ${media}{${content}}`;
      rule.replaceWith(postcss.parse(content).nodes);
    }
    const declarations: Declaration[] = [];
    sheet.walkDecls((n) => {
      declarations.push(n);
    });
    for (const decl of declarations)
      decl.value = await rewriteValue(decl.value, from);
    return sheet.toString();
  };
  const module = async (input: string, from: string) => {
    const result = await build({
      stdin: {
        contents: input,
        sourcefile: from,
        resolveDir: dirname(from),
        // An entry written in TypeScript or JSX is compiled like its imports.
        loader: (["ts", "tsx", "jsx"].includes(extname(from).slice(1))
          ? extname(from).slice(1)
          : "js") as Loader,
      },
      bundle: true,
      write: false,
      outdir: "canvas-pack",
      format: "esm",
      platform: "browser",
      target: "es2022",
      logLevel: "silent",
      plugins: [
        {
          name: "canvas-local-only",
          setup(b) {
            b.onResolve({ filter: /^(?:[a-z][a-z\d+.-]*:|\/\/)/i }, (args) =>
              args.path.startsWith("data:") || allowed(args.path)
                ? { path: args.path, external: true }
                : {
                    errors: [
                      {
                        text: `Remote or built-in module is unsupported: ${args.path}`,
                      },
                    ],
                  },
            );
            b.onLoad({ filter: /.*/ }, async (args) => {
              const data = await read(args.path),
                ext = extname(args.path).slice(1);
              const loader: Loader = (
                ["js", "jsx", "ts", "tsx", "json", "css"].includes(ext)
                  ? ext
                  : mime["." + ext]
                    ? "dataurl"
                    : "text"
              ) as Loader;
              // Rewrite CSS ourselves so fonts and @imports have a stable manifest.
              return {
                contents:
                  loader === "css"
                    ? await css(data.toString(), args.path)
                    : data,
                loader,
                resolveDir: dirname(args.path),
              };
            });
          },
        },
      ],
    });
    let code = "",
      styles = "";
    for (const output of result.outputFiles) {
      if (output.path.endsWith(".js")) code += output.text;
      else if (output.path.endsWith(".css")) styles += output.text;
      else throw Error(`Unexpected module output: ${output.path}`);
    }
    return { code, styles };
  };
  const document = parse5.parse((await read(entry)).toString("utf8"));
  const visit = async (node: Node): Promise<void> => {
    if ("tagName" in node) {
      const el = node;
      try {
        if (el.tagName === "base")
          throw Error("base URLs require a prebundled HTML file");
        if (attr(el, "srcset"))
          throw Error(
            "srcset requires a prebundled HTML file; use one local src per image",
          );
        if (["iframe", "object", "embed"].includes(el.tagName))
          throw Error("Nested documents require a prebundled HTML file");
        if (
          el.tagName === "meta" &&
          attr(el, "http-equiv")?.toLowerCase() === "refresh"
        )
          throw Error("Automatic navigation is unsupported in canvas sources");
        const style = attr(el, "style");
        if (style) set(el, "style", await css(style, entry));
        if (
          el.tagName === "link" &&
          attr(el, "rel")?.toLowerCase().split(/\s+/).includes("stylesheet")
        ) {
          if (allowed(attr(el, "href") ?? "")) return;
          const path = local(attr(el, "href") ?? "", entry);
          if (!path) throw Error("Stylesheet links must be local files");
          const content = await css((await read(path)).toString(), path);
          el.tagName = el.nodeName = "style";
          remove(el, "href", "rel", "integrity", "crossorigin");
          replaceText(el, content.replace(/<\/style/gi, "<\\/style"));
        } else if (el.tagName === "style")
          replaceText(
            el,
            (await css(text(el), entry)).replace(/<\/style/gi, "<\\/style"),
          );
        else if (el.tagName === "script") {
          const type = attr(el, "type")?.toLowerCase();
          if (
            type &&
            !["module", "text/javascript", "application/javascript"].includes(
              type,
            )
          )
            return;
          const src = attr(el, "src");
          if (src && allowed(src)) return;
          const path = src ? local(src, entry) : null;
          if (src && !path) throw Error("Script src must be a local file");
          let content = path ? (await read(path)).toString() : text(el);
          if (type === "module") {
            const bundled = await module(content, path ?? entry);
            content = bundled.code;
            if (bundled.styles) {
              const extra = parse5.parse(
                `<style>${bundled.styles.replace(/<\/style/gi, "<\\/style")}</style>`,
              ).childNodes.find(
                (n) => "tagName" in n && n.tagName === "html",
              ) as Element;
              const head = extra.childNodes.find(
                (n) => "tagName" in n && n.tagName === "head",
              ) as Element;
              const style = head.childNodes[0]!;
              style.parentNode = el.parentNode!;
              el.parentNode!.childNodes.splice(
                el.parentNode!.childNodes.indexOf(el),
                0,
                style,
              );
            }
          }
          // Preserve deferred classic script semantics by using an embedded src.
          if (src)
            set(
              el,
              "src",
              `data:text/javascript;base64,${Buffer.from(content).toString("base64")}`,
            );
          else replaceText(el, content.replace(/<\/script/gi, "<\\/script"));
          remove(el, "integrity", "crossorigin");
        } else if (
          ["img", "source", "audio", "video", "input"].includes(el.tagName)
        ) {
          for (const name of ["src", "poster"]) {
            const url = attr(el, name);
            if (url) set(el, name, await asset(url, entry));
          }
        } else if (el.tagName === "link" && attr(el, "href")) {
          // Preloads are unnecessary after embedding and may use a forbidden URL.
          if (attr(el, "rel")?.includes("icon"))
            set(el, "href", await asset(attr(el, "href")!, entry));
          else remove(el, "href");
        }
      } catch (error) {
        fail(String(error));
      }
      if (el.tagName === "template" && "content" in el)
        await visit((el as DefaultTreeAdapterMap["template"]).content);
    }
    if ("childNodes" in node)
      for (const child of [...node.childNodes]) await visit(child);
  };
  await visit(document);
  const html = parse5.serialize(document);
  if (Buffer.byteLength(html) > LIMIT) fail("Packaged HTML exceeds 20 MB");
  signal.throwIfAborted();
  return {
    ok: !diagnostics.length,
    html,
    bytes: Buffer.byteLength(html),
    sha256: digest(html),
    entry,
    root,
    manifest: [...files]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, data]) => ({
        path: relative(root, path),
        sha256: digest(data),
        bytes: data.length,
      })),
    diagnostics,
  };
}
