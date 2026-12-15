import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEVICE_FINISHES, DEVICE_FINISH_NAMES, readDeviceFinish, readDeviceView, writeDeviceFinish, writeDeviceView } from "./deviceView";

const { DeviceStreamView } = await import("./DeviceStreamView");

const shown = (view: "2d" | "3d", name = "iPhone 17 Pro") =>
  renderToStaticMarkup(
    <DeviceStreamView
      deviceId="A1B2"
      deviceName={name}
      stream={null}
      renewTicket={async () => {
        throw new Error("not asked in a still render");
      }}
      active={false}
      // No page here: the session is given the one thing it reads of it when made.
      env={{ origin: "http://127.0.0.1:4321" }}
      view={view}
      model={name}
    />,
  );

/** The elements from the root down to the first `<canvas>`, by tag: what React compares to keep a node or make another. */
function pathToCanvas(html: string): string[] {
  const path: string[] = [];
  for (const [, closing, tag, , selfClosing] of html.matchAll(/<(\/?)([a-z0-9]+)((?:"[^"]*"|[^>"])*?)(\/?)>/g)) {
    if (closing) path.pop();
    else if (tag === "canvas") return [...path, "canvas"];
    else if (!selfClosing && !["img", "input", "br", "hr"].includes(tag!)) path.push(tag!);
  }
  return [];
}
const count = (html: string, piece: string) => html.split(piece).length - 1;

describe("the 2D/3D switch keeps the stream alive", () => {
  it("the canvas the session paints on stays the same element in both views, at the same place in the tree", () => {
    const flat = shown("2d"),
      solid = shown("3d");
    // One canvas of the stream in either view, never two, never none: the session's sink is not taken away and given back.
    expect(count(flat, 'class="dv-media"')).toBe(1);
    expect(count(solid, 'class="dv-media"')).toBe(1);
    expect(pathToCanvas(flat)).toEqual(["div", "div", "div", "canvas"]);
    expect(pathToCanvas(solid)).toEqual(pathToCanvas(flat));
  });

  it("in 3D the bezel is kept unseen and the body's stage stands beside it; in 2D there is no stage", () => {
    const flat = shown("2d"),
      solid = shown("3d");
    expect(solid).toContain("dv-bezel is-kept");
    expect(solid).toMatch(/class="dv-bezel is-kept"[^>]*aria-hidden="true"|aria-hidden="true"[^>]*class="dv-bezel is-kept"/);
    expect(solid).toContain('class="dv-stage3d"');
    expect(solid).toContain('data-device-body="pro"');
    expect(solid).toContain("Raddrizza");
    expect(flat).not.toContain("is-kept");
    expect(flat).not.toContain("dv-stage3d");
    expect(flat).not.toContain("Raddrizza");
    expect(flat).not.toMatch(/dv-bezel[^>]*aria-hidden/);
  });

  it("the body follows the simulator, and only the one that folds has the fold's three stops", () => {
    expect(shown("3d", "iPhone 17 Pro Max")).toContain('data-device-body="proMax"');
    expect(shown("3d", "iPad Pro 13-inch (M5)")).toContain('data-device-body="tablet"');
    const duo = shown("3d", "iPhone Duo");
    expect(duo).toContain('data-device-body="duo"');
    for (const word of ["Chiuso", "A metà", "Aperto"]) expect(duo).toContain(word);
    expect(shown("3d")).not.toContain("Aperto");
  });
});

describe("which view a simulator opens in", () => {
  const store = (initial: Record<string, string> = {}) => {
    const kept = new Map(Object.entries(initial));
    return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), kept };
  };

  it("3D until the person chooses 2D, and their choice from then on", () => {
    const s = store();
    expect(readDeviceView(s)).toBe("3d");
    writeDeviceView("2d", s);
    expect(readDeviceView(s)).toBe("2d");
    writeDeviceView("3d", s);
    expect(readDeviceView(s)).toBe("3d");
    expect([...s.kept.keys()]).toEqual(["cadrega.dispositivo.vista"]);
  });

  it("anything else kept there, no storage, or a storage that refuses reads as 3D and does not throw", () => {
    expect(readDeviceView(store({ "cadrega.dispositivo.vista": "4d" }))).toBe("3d");
    expect(readDeviceView(undefined)).toBe("3d");
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readDeviceView(refusing)).toBe("3d");
    expect(() => writeDeviceView("2d", refusing)).not.toThrow();
  });
});

describe("the body's finish", () => {
  const store = (initial: Record<string, string> = {}) => {
    const kept = new Map(Object.entries(initial));
    return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), kept };
  };

  it("Ossidiana until the person chooses another, and their choice from then on, beside the view's and apart from it", () => {
    const s = store();
    expect(readDeviceFinish(s)).toBe("ossidiana");
    writeDeviceFinish("sabbia", s);
    expect(readDeviceFinish(s)).toBe("sabbia");
    expect(readDeviceView(s)).toBe("3d");
    writeDeviceView("2d", s);
    expect(readDeviceFinish(s)).toBe("sabbia");
    expect([...s.kept.keys()].sort()).toEqual(["cadrega.dispositivo.finitura", "cadrega.dispositivo.vista"]);
  });

  it("a finish no longer offered, no storage, or a storage that refuses reads as Ossidiana", () => {
    expect(readDeviceFinish(store({ "cadrega.dispositivo.finitura": "bordeaux" }))).toBe("ossidiana");
    expect(readDeviceFinish(undefined)).toBe("ossidiana");
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readDeviceFinish(refusing)).toBe("ossidiana");
    expect(() => writeDeviceFinish("argento", refusing)).not.toThrow();
  });

  it("the 3D dock offers the five, each by its name, one chosen; the 2D view offers none", () => {
    const solid = shown("3d");
    expect(DEVICE_FINISHES).toHaveLength(5);
    for (const id of DEVICE_FINISHES) expect(solid).toContain(`aria-label="${DEVICE_FINISH_NAMES[id]}"`);
    expect(count(solid, 'class="dv-swatch')).toBe(6);
    expect(count(solid, 'class="dv-swatch is-on"')).toBe(1);
    expect(solid).toMatch(/aria-checked="true"[^>]*aria-label="Ossidiana"/);
    expect(shown("2d")).not.toContain("dv-swatch");
  });
});
