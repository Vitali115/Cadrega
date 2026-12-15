import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import MarkdownContent from "../../../apps/renderer/src/MarkdownContent";
import { localFileLink } from "./local-file-link";
it("opens absolute report links as files, including spaces and line references", () => {
  for (const link of [
    "/Users/me/My%20Report.md:12",
    "file:///Users/me/My%20Report.md#L12",
    "/Users/me/My%20Report.md:12:3",
  ])
    expect(localFileLink(link)).toEqual({
      cwd: "/Users/me",
      path: "My Report.md",
    });
  const html = renderToStaticMarkup(
    createElement(MarkdownContent, { text: "[Report](file:///tmp/report.md)" }),
  );
  expect(html).toContain('href="file:///tmp/report.md"');
});
it("leaves web links and anchors alone and rejects malformed local URLs", () => {
  for (const link of [
    "https://example.com/a",
    "//example.com/a",
    "#heading",
    "javascript:alert(1)",
    "file://remote/share/a",
    "/bad%00path",
    "/bad%GG",
    "/folder/",
  ])
    expect(localFileLink(link)).toBeNull();
});
