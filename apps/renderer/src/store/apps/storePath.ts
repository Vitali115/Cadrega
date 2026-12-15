import type { StoreView } from "./parts";

/** The pages `apps/<path>` can open on (Settings deep links, the island, search rows). */
export const APP_STORE_PATHS = ["", "included", "mine", "updates", "folder"] as const;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseStorePath(path: string | undefined): { stack: StoreView[]; install: boolean } {
  const [head = "", ...rest] = (path ?? "").replace(/^\/+|\/+$/g, "").split("/");
  if (head === "detail" && rest.length) return { stack: [{ name: "mine" }, { name: "detail", id: safeDecode(rest.join("/")) }], install: false };
  if (head === "included") return { stack: [{ name: "included" }], install: false };
  if (head === "updates") return { stack: [{ name: "updates" }], install: false };
  return { stack: [{ name: "mine" }], install: head === "folder" };
}
