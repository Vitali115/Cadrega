import { useT } from "./i18n";
import { appsAt, providersAt } from "./settings/sections";
import { lazy, Suspense, useEffect } from "react";
import { SURFACE, shell } from "./surfaces/bridge";
import { loadSettings } from "./settings/loadSettings";
const Surface = lazy(() => loadSettings().then((m) => ({ default: m.Settings })));
type Props = React.ComponentProps<typeof Surface>;
/** Settings, loaded the first time it opens. */
export function Settings(props: Props) {
  const t = useT();
  if (SURFACE && SURFACE.surface !== "settings") return <SettingsElsewhere {...props} />;
  return (
    <Suspense fallback={<div className="runtime-catalog st st-loading" role="status" aria-label={t("chat.catalogSurface.loadingSettings")} />}>
      <Surface {...props} />
    </Suspense>
  );
}
/**
 * In a surface of the native shell, Settings takes the window: it is a surface of its
 * own, asked of the shell, and this page's is closed at once. What it would have done
 * for the page («Use in this chat») is not carried over.
 */
function SettingsElsewhere({ initialSection, initialAccount, initialAppPath, initialAddress, onClose }: Props) {
  useEffect(() => {
    // A whole address («providers/versioni») is said as it is: the shell's `section` carries it.
    const section = initialAddress ? initialAddress : initialSection === "providers" && initialAccount ? providersAt(initialAccount) : initialSection === "apps" && initialAppPath ? appsAt(initialAppPath) : initialSection;
    void shell.request({ action: "settings.open", ...(section ? { section } : {}) }).catch(() => {});
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
