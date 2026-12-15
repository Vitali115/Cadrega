// Sol's second check of codex/tasto-perso (03ac2a3a): `field.delete` on the real page script.
// Copied next to the code. ADAPTED: the import path only.
import { afterEach, expect, it, vi } from "vitest";
import { installInput } from "./shell-input";

afterEach(() => vi.unstubAllGlobals());

/**
 * The page's own check of a replacement named for a chat (shell-input.ts `field.replace` with
 * `chat`), on the real isolated-world script: only the DOM is a stand-in (two chats' boxes, their
 * fields). Return is the real key, guarded by return-guard.ts (return-guard.test.ts).
 */
function page(front: string | undefined) {
  class Element {
    events: string[] = [];
    clicked = 0;
    shadowRoot = null;
    constructor(
      public tagName: string,
      public box: Box | null,
      private kinds: string[],
    ) {}
    matches(selector: string) {
      return selector.split(",").some((s) => this.kinds.includes(s.trim()));
    }
    closest(selector: string) {
      return selector === "[data-composer-chat]" ? this.box : null;
    }
    dispatchEvent(event: { type: string; init: { key: string } }) {
      this.events.push(`${event.type} ${event.init.key}`);
      return true;
    }
    click() {
      this.clicked++;
    }
  }
  class Box {
    constructor(
      public chat: string,
      public inert = false,
    ) {}
    getAttribute(name: string) {
      return name === "data-composer-chat" ? this.chat : null;
    }
    hasAttribute(name: string) {
      return name === "inert" && this.inert;
    }
  }
  class Area extends Element {
    value = "testo";
    selectionStart = 5;
    selectionEnd = 5;
    type = "textarea";
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    getBoundingClientRect() {
      return { width: 0, height: 0 };
    }
  }
  const window: any = {};
  const document: any = { activeElement: null, designMode: "off", addEventListener() {}, body: { dataset: { composerFront: front } }, execCommand: () => true };
  class KeyboardEvent {
    constructor(
      public type: string,
      public init: { key: string },
    ) {}
  }
  class Input {}
  for (const [name, value] of Object.entries({ window, document, HTMLTextAreaElement: Area, HTMLInputElement: Input, HTMLElement: Element, KeyboardEvent, addEventListener() {} })) vi.stubGlobal(name, value);
  installInput();
  const boxA = new Box("A", front !== "A"),
    boxB = new Box("B", front !== "B");
  const fieldA = new Area("TEXTAREA", boxA, ["textarea.composer-input"]),
    fieldB = new Area("TEXTAREA", boxB, ["textarea.composer-input"]),
    button = new Element("BUTTON", null, ["button"]);
  const until = Date.now() + 800;
  return {
    document,
    fieldA,
    fieldB,
    button,
    boxA,
    replace: (chat: string) => window.__cadrega.field.replace({ element: 0, start: 0, end: 1, was: null, text: "T", until, chat }),
    insert: (chat: string) => window.__cadrega.field.insert({ chat, text: "e" }),
    window,
  };
}


it("a delete rechecks the named chat and target after the page keydown handler",()=>{
 const p=page("A"); p.document.activeElement=p.fieldA;
 const edits:string[]=[];
 p.window.getSelection=()=>({isCollapsed:true,modify(){}});
 p.document.execCommand=()=>{edits.push(p.document.activeElement===p.fieldB?"B":"A");return true;};
 p.fieldA.dispatchEvent=()=>{p.document.body.dataset.composerFront="B";p.document.activeElement=p.fieldB;return true;};
 const result=p.window.__cadrega.field.delete({chat:"A",key:"Backspace",direction:"backward",granularity:null});
 expect(edits).toEqual([]);expect(result).toBe("refused");
});
it("busy, selection-wide delete, repeated keys and a handler taking Backspace",()=>{
 const p=page("A");p.document.activeElement=p.fieldA;
 const edits:string[]=[];
 p.window.getSelection=()=>({isCollapsed:true,modify(){throw Error("whole selection must not be extended");}});
 p.document.execCommand=(cmd:string)=>{edits.push(cmd);return true;};
 const del=()=>p.window.__cadrega.field.delete({chat:"A",key:"Backspace",direction:"backward",granularity:"word"});
 (p.fieldA as any).readOnly=true;expect(del()).toBe("read-only");expect(edits).toEqual([]);expect(p.fieldA.events).toEqual([]);
 (p.fieldA as any).readOnly=false;p.fieldA.selectionStart=0;p.fieldA.selectionEnd=5;
 expect(del()).toBe("applied");expect(del()).toBe("applied");expect(edits).toEqual(["delete","delete"]);
 p.fieldA.dispatchEvent=()=>false;expect(del()).toBe("applied");expect(edits).toHaveLength(2);
});
