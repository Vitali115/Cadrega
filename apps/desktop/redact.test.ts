// The helper's log never carries the core's token (redact.ts), from GPT-6.2 Sol's third reading
// of 86034318: its load-failure proof, the line of shell-host.ts run as written with a load that
// fails with the URL in its message (adapted: the line now calls loadFailure, given to it here
// from the module as the helper imports it), and the console's redaction for every other line.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { installConsoleRedaction, knowCore, loadFailure, redact, safeAddress } from "./redact";

const token = "synthetic-token-do-not-print-0123456789";

describe("the helper's log never carries the core's token", () => {
  it("logs a load failure as its code and the address without query or fragment", async () => {
    const source = readFileSync("apps/desktop/shell-host.ts", "utf8");
    const line = source.split("\n").find((l) => l.includes("Shell: surface did not load"))!.trim();
    const printed: string[] = [];
    const context = {
      query: "fixture",
      m: { id: "fixture" },
      loadFailure,
      // The main line loads through the powers' table (powers.ts `loadPage`): as it does, for one page.
      actor: () => "fixture",
      loadPage: (_who: unknown, contents: { loadURL: (url: string) => Promise<void> }, url: string) => contents.loadURL(url),
      console: { error: (...args: unknown[]) => printed.push(args.map(String).join(" ")) },
      contents: {
        loadURL: async (url: string) => {
          throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { code: "ERR_ABORTED", errno: -3 });
        },
      },
    };
    await runInNewContext(`(function(){return ${line.replace(/^void /, "").replace(/;$/, "")};}).call({url:'http://127.0.0.1:1',token:${JSON.stringify(token)}})`, context);
    expect(printed).toEqual(["Shell: surface did not load fixture ERR_ABORTED at http://127.0.0.1:1/"]);
  });

  it("says a failed load's code, never its message", () => {
    expect(loadFailure(new Error(`failed for http://127.0.0.1:5/?x#${token}`), `http://127.0.0.1:5/?x#${token}`)).toBe("Error at http://127.0.0.1:5/");
    expect(safeAddress(`http://127.0.0.1:5/a/b?token=${token}#${token}`)).toBe("http://127.0.0.1:5/a/b");
  });

  it("redacts the core's addresses and secrets in whatever the console is given", () => {
    knowCore("http://127.0.0.1:61234", token, "link-token-0123456789");
    expect(redact(`could not wake (Error: loading 'http://127.0.0.1:61234/?surface=chat#${token}')`)).toBe("could not wake (Error: loading 'http://127.0.0.1:61234/')");
    const printed: unknown[][] = [];
    const target = { log: (...a: unknown[]) => printed.push(a), info: (...a: unknown[]) => printed.push(a), warn: (...a: unknown[]) => printed.push(a), error: (...a: unknown[]) => printed.push(a), debug: (...a: unknown[]) => printed.push(a) } as unknown as Console;
    installConsoleRedaction(target);
    target.error("Shell: unknown message", `{"type":"core.ready","token":"${token}","link":{"token":"link-token-0123456789"}}`);
    target.warn(new Error(`at http://127.0.0.1:61234/x?y#${token}`));
    target.log({ url: `http://127.0.0.1:61234/?a#${token}` });
    const all = JSON.stringify(printed);
    expect(all).not.toContain(token);
    expect(all).not.toContain("link-token-0123456789");
    expect(all).toContain("(secret)");
  });
});

// Sol's fourth reading (9a5cb92f): as written, in vitest.
describe("redact, as the net under diagnostics that keep secrets out at their source", () => {
  it("still hides known credentials when a diagnostic percent-encodes them or folds them", () => {
    const secret = "fixture-demo-token";
    knowCore("http://127.0.0.1:1", secret);
    expect(redact("header: " + secret)).toBe("header: (secret)");
    const encoded = secret.replace("f", "%66");
    const folded = secret.replace("-demo", "\n-demo");
    expect(redact("http://127.0.0.1:1/chat#" + encoded)).toBe("http://127.0.0.1:1/chat");
    expect([redact("header: " + encoded), redact("header: " + folded)]).toEqual(["header: (secret)", "header: (secret)"]);
    // Hex in either case.
    expect([redact("x " + secret.replace("-", "%2D")), redact("x " + secret.replace("-", "%2d"))]).toEqual(["x (secret)", "x (secret)"]);
  });
});
