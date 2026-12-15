import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { TitleEngines, TitleWriterChoice } from "@cadrega/contracts";
import { useT } from "../i18n";
import { Sheet } from "./controls";
import { GeneratorLines } from "../voice/GeneratorLines";
import { titleWriterSay } from "./titleWriterSay";

/**
 * Who writes a chat's title (docs/sidebar.md, «Il titolo»), chosen as the dictation's cleanup is
 * (Settings › Voice), with the same lines: a generator of an account configured in Settings ›
 * Providers, its account, its model; or «Automatico». Saved in the appearance (`titleWriter`).
 */
export function TitleWriterLines({ client, value, onChange }: { client: Client; value: TitleWriterChoice | undefined; onChange: (choice: TitleWriterChoice | undefined) => void }) {
  const t = useT();
  const [engines, setEngines] = useState<TitleEngines | null>(null);
  useEffect(() => {
    let live = true;
    // Opening the page asks again: an account added meanwhile shows at once.
    void client
      .request<TitleEngines>({ method: "titles.engines" })
      .then((list) => live && setEngines(list))
      .catch(() => live && setEngines({ generators: [] }));
    return () => void (live = false);
  }, [client]);
  const generators = engines?.generators ?? [];
  const { say, warn } = titleWriterSay(value, engines);
  return (
    <Sheet>
      <GeneratorLines
        ids={{ generator: "title-writer", account: "title-writer-account", model: "title-writer-model" }}
        labels={{
          generator: t("settings.titles.writer.generator"),
          automatic: t("settings.titles.writer.automaticLabel"),
          account: t("settings.titles.writer.account"),
          model: t("settings.titles.writer.model"),
        }}
        generators={generators}
        value={value ?? {}}
        automatic={t("settings.titles.writer.automatic")}
        say={say}
        warn={warn}
        accounts
        onChange={(choice) => onChange(choice.provider ? choice : undefined)}
      />
    </Sheet>
  );
}
