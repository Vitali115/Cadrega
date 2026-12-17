import type { Client } from "@cadrega/client";
import type { MediaRef } from "@cadrega/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ReplyMarkdown from "../ReplyMarkdown";

const client = { transport: { attachmentURL: (id: string) => "/attachments/" + id } } as Client;
const picture: MediaRef = {
  id: "art", type: "image/png", name: "art.png", size: 12, origin: "agent", action: "generated",
};
const reply = (text: string, media: MediaRef[]) => renderToStaticMarkup(createElement(ReplyMarkdown, {
  client, conversationId: "c", text, streaming: false, media,
}));

it("shows a direct image without prose and excludes tool reads without a binding", () => {
  const html = reply("", [picture, { ...picture, id: "view", action: "read" }]);
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(html).toContain('src="/attachments/art"');
  expect(html).toContain('aria-label="Ingrandisci art.png"');
});

it("places a bound image at its Unicode path and omits the duplicate from the tail", () => {
  const html = reply("Prima ![Caffè](<disegno è.png>) dopo.", [picture, { ...picture, src: "disegno è.png" }]);
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(html).toMatch(/Prima .*src="\/attachments\/art".*alt="Caffè".* dopo/);
});
