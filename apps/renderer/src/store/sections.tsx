import { lazy, Suspense, useEffect, type ComponentProps, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { useCell } from "../ui";
import { appsStore } from "../settings/appsStore";
import type { SettingsSection } from "../settings/sections";
import type { ConnectTarget } from "./apps/parts";
import "../settings/appearance.css";
import "../settings/apps.css";
import "./store.css";

const WalletScreen = lazy(() => import("./WalletScreen").then((m) => ({ default: m.WalletScreen })));

/**
 * Settings › Connect e App › Wallet: the cards, in the panel of Settings' sheet. App is one link
 * away, never imported here. `fallback` is drawn while the cards' own code loads (the view's bar).
 */
export function ConnectSection({ client, fallback = null, ...props }: Omit<ComponentProps<typeof WalletScreen>, "apps"> & { fallback?: ReactNode }) {
  const store = appsStore(client);
  const apps = useCell(store.apps) ?? [];
  useEffect(() => void store.refresh().catch(() => {}), [store]);
  return (
    <Suspense fallback={fallback}>
      <WalletScreen client={client} apps={apps} {...props} />
    </Suspense>
  );
}

// The Store's own chunk: Connect's cards and their 3D never load it, and it never loads them.
const AppsScreen = lazy(() => import("./apps/AppsScreen").then((m) => ({ default: m.AppsScreen })));

/** Settings › App: Store, My apps, Updates. */
export function AppsSection({ client, initialPath, onOpenConnect, onOpenSection, onClose }: {
  client: Client;
  /** `detail/<id>`, `updates`, `mine`, `included`, `creativity`, `development`, `folder`; empty for Scopri. */
  initialPath?: string;
  onOpenConnect?: (to?: ConnectTarget) => void;
  /** A Settings section an included app is managed in (`managedIn`: Memoria → history, Bot → bots). */
  onOpenSection?: (section: SettingsSection) => void;
  /** An app opened in the window: Settings closes. */
  onClose?: () => void;
}) {
  return (
    <Suspense fallback={null}>
      <AppsScreen
        client={client}
        {...(initialPath ? { initialPath } : {})}
        {...(onOpenConnect ? { onOpenConnect } : {})}
        {...(onOpenSection ? { onOpenSection: (section: string) => onOpenSection(section as SettingsSection) } : {})}
        {...(onClose ? { onClose } : {})}
      />
    </Suspense>
  );
}
