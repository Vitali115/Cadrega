import { describe, expect, it } from "vitest";
import { previewText } from "./previewText";

describe("previewText", () => {
  it("drops emphasis and list markers, as the sidebar showed them raw", () => {
    expect(previewText("Ad oggi, 21/10/2026:\n- **Produzione live:** circa 40 clienti")).toBe(
      "Ad oggi, 21/10/2026: Produzione live: circa 40 clienti",
    );
    expect(previewText("Sonnet 5.5 costa **20 volte** Luna")).toBe("Sonnet 5.5 costa 20 volte Luna");
    expect(previewText("Nel PDF, il codice sorgente **non era compreso** nel")).toBe(
      "Nel PDF, il codice sorgente non era compreso nel",
    );
  });

  it("keeps the words of headings, quotes, links, images and code", () => {
    expect(previewText("## Riepilogo\n> Una citazione\n1. Primo [passo](https://x.y)\n2) `pnpm test`")).toBe(
      "Riepilogo Una citazione Primo passo pnpm test",
    );
    expect(previewText("![grafico](a.png) e <https://example.com>")).toBe("grafico e https://example.com");
    expect(previewText("```ts\nconst a = 1;\n```\nfatto")).toBe("const a = 1; fatto");
  });

  it("leaves words that only look like Markdown", () => {
    expect(previewText("snake_case_name e 2 * 3 * 4")).toBe("snake_case_name e 2 * 3 * 4");
    expect(previewText("prezzo 5 - 10 euro")).toBe("prezzo 5 - 10 euro");
    expect(previewText("*corsivo* e _anche_ e ~~via~~")).toBe("corsivo e anche e via");
  });

  it("reads a table as its cells", () => {
    expect(previewText("| Bot | Stato |\n|---|---|\n| Orione | live |")).toBe("Bot · Stato Orione · live");
  });

  it("collapses previews whose lines were already joined", () => {
    expect(previewText("Ho creato il gruppo **New Bot**,   che trovi")).toBe("Ho creato il gruppo New Bot, che trovi");
  });
});
