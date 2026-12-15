import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { FileList } from "@cadrega/contracts";
import { Icon } from "../ui";
import { inOtherWindow, otherComputer } from "../inWindow";
import { tPlural, useT } from "../i18n";

const SHOWN = 200;

/**
 * Libreria: what the Bot made, read from its folder; a file opens in its own
 * app. Empty, Grok Bot's line.
 *
 * bot-remoto: a Bot of a paired Computer lists its folder there (`files.list`, which that Computer's
 * core admits for its Bots' folders by its own rule); a file of it opens on that Computer, never as a
 * path of this Mac: the rows are its names, with no control, and the line says where they open.
 */
export function BotLibrary({ client, cwd, empty }: { client: Client; cwd: string; empty: string }) {
  const t = useT();
  const [files, setFiles] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    client
      .request<FileList>({ method: "files.list", cwd })
      .then((list) => live && setFiles(list.files.filter((f) => !f.endsWith("/"))))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [client, cwd]);
  if (!files) return null;
  const elsewhere = inOtherWindow();
  if (!files.length)
    return (
      <div className="bp-empty">
        <p>{empty}</p>
      </div>
    );
  const open = (path: string) => {
    const desktop = window.cadregaDesktop?.files?.openLocal;
    if (desktop) void desktop(cwd, path).catch((e: unknown) => client.error.set(String(e)));
    else window.dispatchEvent(new CustomEvent("cadrega:open-local-file", { detail: { cwd, path } }));
  };
  return (
    <ul className="bp-files">
      {files.slice(0, SHOWN).map((path) => {
        const cut = path.lastIndexOf("/");
        const body = (
          <>
            <span className="bp-file-icon" aria-hidden="true">
              <Icon name="file" />
            </span>
            <span className="bp-file-name">{path.slice(cut + 1)}</span>
            {cut > 0 && <span className="bp-file-dir">{path.slice(0, cut)}</span>}
          </>
        );
        return (
          <li key={path}>
            {elsewhere ? (
              <span className="bp-file" title={path}>
                {body}
              </span>
            ) : (
              <button type="button" className="bp-file" title={path} onClick={() => open(path)}>
                {body}
              </button>
            )}
          </li>
        );
      })}
      {elsewhere && <li className="bp-files-more" data-bot-library-elsewhere="">{t("bots.library.openElsewhere", { computer: otherComputer() })}</li>}
      {files.length > SHOWN && <li className="bp-files-more">{tPlural("bots.library.moreFiles", files.length - SHOWN)}</li>}
    </ul>
  );
}
