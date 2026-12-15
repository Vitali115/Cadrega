import type { DeviceUsbDeployRequest } from "@cadrega/contracts";
import { t } from "../i18n";

/**
 * The «Installa sul mio iPhone» sheet's fields, checked here as the core checks them
 * (DeviceHost.ts `validateAppPath`, `validateBundleId`) so a mistake is said beside its field
 * before anything runs. The core checks again.
 */
export interface DeployForm {
  readonly udid: string;
  readonly appPath: string;
  readonly bundleId: string;
  readonly launch: boolean;
}

export type DeployCheck =
  | { readonly ok: true; readonly request: DeviceUsbDeployRequest }
  | { readonly ok: false; readonly field: "udid" | "appPath" | "bundleId"; readonly error: string };

const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function checkDeployForm(form: DeployForm): DeployCheck {
  if (!form.udid) return { ok: false, field: "udid", error: t("device.form.chooseIphone") };
  const appPath = form.appPath.trim().replace(/\/+$/, "");
  if (!appPath) return { ok: false, field: "appPath", error: t("device.form.buildPathRequired") };
  if (!appPath.startsWith("/")) return { ok: false, field: "appPath", error: t("device.form.buildPathAbsolute") };
  if (!/\.(app|ipa)$/i.test(appPath)) return { ok: false, field: "appPath", error: t("device.form.buildPathExtension") };
  if (appPath.split("/").includes("..") || /[\0-\x1f\x7f]/.test(appPath))
    return { ok: false, field: "appPath", error: t("device.form.buildPathInvalid") };
  const bundleId = form.bundleId.trim();
  if (bundleId && (!BUNDLE_ID.test(bundleId) || bundleId.length > 256))
    return { ok: false, field: "bundleId", error: t("device.form.bundleIdInvalid") };
  return {
    ok: true,
    request: {
      udid: form.udid,
      appPath,
      ...(bundleId ? { bundleId, launch: form.launch } : {}),
    },
  };
}

/** What «Apri URL» sends: a link with its scheme (https://, or an app's own like myapp://). */
export function checkDeviceUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const url = raw.trim();
  if (!url) return { ok: false, error: t("device.form.urlRequired") };
  if (/\s/.test(url)) return { ok: false, error: t("device.form.urlNoSpaces") };
  // «example.com» means the web.
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  try {
    const parsed = new URL(withScheme);
    if (["file:", "javascript:", "data:", "vbscript:", "blob:"].includes(parsed.protocol)) return { ok: false, error: t("device.form.urlUnsupportedScheme") };
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.hostname) return { ok: false, error: t("device.form.urlMissingHost") };
  } catch {
    return { ok: false, error: t("device.form.urlInvalid") };
  }
  return { ok: true, url: withScheme };
}

/** A screenshot's file name: the simulator's name and the time, as the Mac names its own. */
export function screenshotName(deviceName: string, at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const safe = deviceName.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || t("device.simulatorFallback");
  return t("device.screenshotFilename", {
    name: safe,
    date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`,
  });
}
