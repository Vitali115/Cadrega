import type { Client } from "@cadrega/client";
import type { Attachment } from "@cadrega/contracts";

/** An app that can open an image, as macOS lists them; the default first. */
export interface MediaApp {
  /** The app's bundle path: what `open -a` takes. */
  id: string;
  name: string;
  /** Its icon as a data URL. */
  icon?: string;
  default?: boolean;
}
/** The desktop's side of an image kept by the chat (by attachment id). */
export interface MediaBridge {
  apps(id: string): Promise<MediaApp[]>;
  /** With an app of `apps`, or the default one. */
  open(id: string, app?: string): Promise<void>;
  reveal(id: string): Promise<void>;
  /** The chosen path, or null when cancelled. */
  saveAs(id: string): Promise<string | null>;
  path(id: string): Promise<string>;
}
const bridge = () => window.cadregaDesktop?.media;
const report = (client: Client) => (error: unknown) =>
  client.error.set(error instanceof Error ? error.message : String(error));

/** What the viewer's «Apri» and the tab's ⋯ do; in a browser only what a page can. */
export const mediaActions = {
  available: () => !!bridge(),
  apps: (file: Attachment) =>
    bridge()?.apps(file.id) ?? Promise.resolve([] as MediaApp[]),
  open: (client: Client, file: Attachment, app?: string) =>
    bridge()
      ? bridge()!.open(file.id, app).catch(report(client))
      : void window.open(client.transport.attachmentURL?.(file.id), "_blank"),
  reveal: (client: Client, file: Attachment) =>
    bridge()?.reveal(file.id).catch(report(client)),
  saveAs: (client: Client, file: Attachment) =>
    bridge()?.saveAs(file.id).catch(report(client)),
  /** As Codex's download button: the native save panel. */
  download: async (client: Client, file: Attachment) => {
    if (bridge()) return bridge()!.saveAs(file.id).catch(report(client));
    const link = document.createElement("a");
    link.href = client.transport.attachmentURL?.(file.id) ?? "";
    link.download = file.name;
    link.click();
  },
  copyPath: async (client: Client, file: Attachment) => {
    const path = await bridge()?.path(file.id).catch(report(client));
    if (path) await navigator.clipboard.writeText(path).catch(report(client));
  },
};
