import { describe, expect, it } from "vitest";
import { agentCommands, agentQuote, agentShellNote, cleanEnvironmentCommand } from "./agent-commands";

/**
 * What server.ts wrote before agent-commands.ts, copied as it was (its `quote`, `own`,
 * `nodeCommand` and `historyCommand`, with the platform made a parameter): macOS and Linux must get
 * these very bytes.
 */
function before(platform: NodeJS.Platform, historyBinary: string | undefined, here: string, execPath: string, prefix: string) {
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const own = (command: string) =>
    platform === "win32" ? command : `/usr/bin/env -i CADREGA_HISTORY_URL="$CADREGA_HISTORY_URL" CADREGA_HISTORY_TOKEN="$CADREGA_HISTORY_TOKEN" ${command}`;
  const nodeCommand = `${prefix}${quote(execPath)}`;
  const historyCommand = historyBinary
    ? platform === "win32"
      ? `"${historyBinary}"`
      : own(quote(historyBinary))
    : own(`${nodeCommand} ${quote(`${here}/history.mjs`)}`);
  return { history: historyCommand, environment: own(`${nodeCommand} ${quote(`${here}/environment.mjs`)}`) };
}

/** As server.ts builds them now: its `quote` is agentQuote, its `nodeCommand` the same expression. */
function now(platform: NodeJS.Platform, historyBinary: string | undefined, here: string, execPath: string, prefix: string, separator = "/") {
  return agentCommands(
    {
      historyBinary,
      historyScript: `${here}${separator}history.mjs`,
      environmentScript: `${here}${separator}environment.mjs`,
      nodeCommand: `${prefix}${agentQuote(execPath, platform)}`,
    },
    platform,
  );
}

describe("the agents' commands on macOS and Linux", () => {
  const heres = ["/Applications/Cadrega.app/Contents/Resources/dist/core", "/Users/o'brien/Cadrega dev/dist/core"];
  const nodes = ["/Applications/Cadrega.app/Contents/Frameworks/Cadrega Helper.app/Contents/MacOS/Cadrega Helper", "/opt/node's/bin/node"];
  for (const platform of ["darwin", "linux"] as const)
    for (const here of heres)
      for (const execPath of nodes)
        for (const prefix of ["ELECTRON_RUN_AS_NODE=1 ", ""])
          for (const historyBinary of [undefined, `${here}/../bin/cadrega-history`])
            it(`are byte for byte what they were (${platform}, ${historyBinary ? "native" : "Node"}, ${prefix ? "Electron" : "Node runtime"}, ${here})`, () => {
              expect(now(platform, historyBinary, here, execPath, prefix)).toEqual(before(platform, historyBinary, here, execPath, prefix));
            });

  it("start through env -i with the two values only, their paths in single quotes", () => {
    const { history, environment } = now("darwin", undefined, "/x/core", "/x/node", "");
    expect(history).toBe(`/usr/bin/env -i CADREGA_HISTORY_URL="$CADREGA_HISTORY_URL" CADREGA_HISTORY_TOKEN="$CADREGA_HISTORY_TOKEN" '/x/node' '/x/core/history.mjs'`);
    expect(environment).toBe(`/usr/bin/env -i CADREGA_HISTORY_URL="$CADREGA_HISTORY_URL" CADREGA_HISTORY_TOKEN="$CADREGA_HISTORY_TOKEN" '/x/node' '/x/core/environment.mjs'`);
  });

  it("keep the instructions' words as they were", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(agentShellNote(platform)).toBe("");
      expect(agentQuote("npm run dev", platform)).toBe("'npm run dev'");
      expect(agentQuote("Dev server", platform)).toBe("'Dev server'");
      expect(cleanEnvironmentCommand("'/x/h'", platform)).toBe(`/usr/bin/env -i CADREGA_HISTORY_URL="$CADREGA_HISTORY_URL" CADREGA_HISTORY_TOKEN="$CADREGA_HISTORY_TOKEN" '/x/h'`);
    }
  });
});

describe("the agents' commands on Windows", () => {
  const here = "C:\\Program Files\\Cadrega\\dist\\core";
  const node = "C:\\Program Files\\Cadrega\\node\\node.exe";

  it("name the native history command as before: its path in double quotes, nothing around it", () => {
    const binary = "C:\\Program Files\\Cadrega\\dist\\bin\\cadrega-history.exe";
    const { history } = now("win32", binary, here, node, "", "\\");
    expect(history).toBe(`"${binary}"`);
    expect(history).toBe(before("win32", binary, here, node, "").history);
  });

  it("start the Node scripts by their quoted paths, never through /usr/bin/env nor in single quotes", () => {
    const { history, environment } = now("win32", undefined, here, node, "", "\\");
    expect(history).toBe(`"${node}" "${here}\\history.mjs"`);
    expect(environment).toBe(`"${node}" "${here}\\environment.mjs"`);
    for (const line of [history, environment]) {
      expect(line).not.toContain("/usr/bin/env");
      expect(line).not.toContain("env -i");
      expect(line).not.toContain("'");
      expect(line).not.toContain("$CADREGA");
    }
  });

  it("keep Electron's runtime word before Electron as Node (Git Bash honours it)", () => {
    const { environment } = now("win32", undefined, here, node, "ELECTRON_RUN_AS_NODE=1 ", "\\");
    expect(environment).toBe(`ELECTRON_RUN_AS_NODE=1 "${node}" "${here}\\environment.mjs"`);
  });

  it("quote the instructions' examples for cmd too, and say how PowerShell runs them", () => {
    expect(agentQuote("npm run dev", "win32")).toBe('"npm run dev"');
    expect(agentQuote("Dev server", "win32")).toBe('"Dev server"');
    expect(cleanEnvironmentCommand('"C:\\x\\h.exe"', "win32")).toBe('"C:\\x\\h.exe"');
    const note = agentShellNote("win32");
    expect(note.startsWith("\n")).toBe(true);
    expect(note).toContain("PowerShell");
    expect(note).toContain("&");
  });
});
