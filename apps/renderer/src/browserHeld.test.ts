import { expect, it } from "vitest";
import { heldNotice } from "./BrowserHeld";

// The same words as the native row's (apps/shell/src/panel/browser.rs, `a_held_page_says_when_the_agent_goes_on`).
it("says until when the person holds the page, or that a field of theirs keeps it", () => {
  const at = 1_700_000_000_000;
  expect(heldNotice({ until: at + 4000 }, at)).toBe("Stai usando la pagina · l'agente riprende tra 4 s");
  expect(heldNotice({ until: at + 3001 }, at)).toBe("Stai usando la pagina · l'agente riprende tra 4 s");
  expect(heldNotice({ until: at + 3000 }, at)).toBe("Stai usando la pagina · l'agente riprende tra 3 s");
  expect(heldNotice({ until: at }, at)).toBe("Stai usando la pagina · l'agente riprende ora");
  expect(heldNotice({ until: at + 4000, field: true }, at)).toBe("Stai usando la pagina · l'agente aspetta che tu lasci il campo");
});
