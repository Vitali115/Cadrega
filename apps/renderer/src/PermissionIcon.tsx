import type { PermissionMode } from "@cadrega/contracts";
import { icons, line } from "./icons";

export const permissionGlyphs: Record<PermissionMode, string> = {
  ask: line('<path d="M8.05 13.4V6.35a1.5 1.5 0 0 1 3 0V11M11.05 10.6V4.35a1.5 1.5 0 0 1 3 0V11M14.05 10V5.95a1.5 1.5 0 0 1 3 0V12M17.05 10.4V8.8a1.5 1.5 0 0 1 3 0V14.7Q20.05 21.25 13.35 21.25 9.25 21.25 7.25 18.6L3.75 13.85C2.55 12.2 4.5 10.45 6.05 11.75L8.05 13.4"/>'),
  acceptEdits: icons.shield,
  auto: line('<path d="M12 2.95 19.7 5.6V11.3Q19.7 18.3 12 21.35 4.3 18.3 4.3 11.3V5.6ZM8.35 9.15 10.75 11.55 8.35 13.95M12.65 14H15.8"/>'),
  fullAccess: line('<path d="M12 2.95 19.7 5.6V11.3Q19.7 18.3 12 21.35 4.3 18.3 4.3 11.3V5.6ZM12 7.55V12.1"/><circle cx="12" cy="15.55" r="1" fill="currentColor" stroke="none"/>'),
};

export function PermissionIcon({ mode }: { mode: PermissionMode }) {
  return (
    <svg
      className="permission-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: permissionGlyphs[mode] }}
    />
  );
}
