import { t } from "../i18n";

/**
 * How the Dispositivo tab shows a simulator: flat in its bezel, or as a body in 3D. The choice is
 * the person's last one, for every Dispositivo tab of this Mac's Cadrega (localStorage, which
 * every page of the app shares); 3D until they choose otherwise.
 */
export type DeviceView = "2d" | "3d";

const KEY = "cadrega.dispositivo.vista";
type Store = Pick<Storage, "getItem" | "setItem">;
const storage = (): Store | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

export function readDeviceView(store: Store | undefined = storage()): DeviceView {
  try {
    return store?.getItem(KEY) === "2d" ? "2d" : "3d";
  } catch {
    return "3d";
  }
}

export function writeDeviceView(view: DeviceView, store: Store | undefined = storage()) {
  try {
    store?.setItem(KEY, view);
  } catch {
    // A page without storage keeps the choice while it lives.
  }
}

/**
 * The finish of the body in 3D: the person's last choice, kept as the view is. The ids are the stage's
 * (scene3d/studio.ts); here they are only words, so that the tab does not load the stage to remember one.
 */
export const DEVICE_FINISHES = ["ossidiana", "titanioScuro", "titanioNaturale", "sabbia", "argento"] as const;
export type DeviceFinish = (typeof DEVICE_FINISHES)[number];
export const DEVICE_FINISH_NAMES: Readonly<Record<DeviceFinish, string>> = {
  get ossidiana() {
    return t("device.finish.ossidiana");
  },
  get titanioScuro() {
    return t("device.finish.titanioScuro");
  },
  get titanioNaturale() {
    return t("device.finish.titanioNaturale");
  },
  get sabbia() {
    return t("device.finish.sabbia");
  },
  get argento() {
    return t("device.finish.argento");
  },
};
/** What each looks like on its dot in the tab: the band's own colour. */
export const DEVICE_FINISH_DOTS: Readonly<Record<DeviceFinish, string>> = { ossidiana: "#24272e", titanioScuro: "#55555a", titanioNaturale: "#b3aea6", sabbia: "#b8a88f", argento: "#e6e3dc" };
const FINISH_KEY = "cadrega.dispositivo.finitura";

export function readDeviceFinish(store: Store | undefined = storage()): DeviceFinish {
  try {
    const kept = store?.getItem(FINISH_KEY);
    return (DEVICE_FINISHES as readonly string[]).includes(kept ?? "") ? (kept as DeviceFinish) : "ossidiana";
  } catch {
    return "ossidiana";
  }
}

export function writeDeviceFinish(finish: DeviceFinish, store: Store | undefined = storage()) {
  try {
    store?.setItem(FINISH_KEY, finish);
  } catch {
    // A page without storage keeps the choice while it lives.
  }
}
