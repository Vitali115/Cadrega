import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Activity, Item } from "@cadrega/contracts";
import { EventIcon } from "../../../apps/renderer/src/EventIcons";

it("uses the Cadrega-2 glyph families at 15px, including deletion and literal unresolved-tool marks", () => {
  const fixtures: [Activity, string][] = [
    [{ kind: "command" }, "terminal"],
    [{ kind: "file.read" }, "reading"],
    [
      { kind: "file.change", files: [{ path: "x", operation: "delete" }] },
      "delete",
    ],
    [
      { kind: "file.change", files: [{ path: "x", operation: "update" }] },
      "edit",
    ],
    [{ kind: "image" }, "image"],
    [{ kind: "mcp" }, "mcp"],
  ];
  for (const [activity, glyph] of fixtures) {
    const html = renderToStaticMarkup(
      createElement(EventIcon, { item: { activity } as Item }),
    );
    expect(html).toContain(`glyph="${glyph}"`);
    expect(html).toContain('width="15" height="15"');
  }
  const unknown = renderToStaticMarkup(
    createElement(EventIcon, {
      item: { activity: { kind: "unknown" } } as Item,
    }),
  );
  expect(unknown).toContain("▙▚");
  expect(unknown).not.toContain("<svg");
});
