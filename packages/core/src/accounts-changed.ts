/**
 * An account service changed (an account added, renamed, turned on or off, signed in or out):
 * the catalog is made anew, then every window told (`Engine.accountsChanged`, the `accounts`
 * push). One function for every service (server.ts), so none can do one without the other
 * (docs/settings.md, the sub-agents in their account's colour).
 */
export function followAccounts(catalog: { invalidate(): void }, tell: () => void, services: { onChange?: () => void }[]) {
  const changed = () => {
    catalog.invalidate();
    tell();
  };
  for (const service of services) service.onChange = changed;
  return changed;
}
