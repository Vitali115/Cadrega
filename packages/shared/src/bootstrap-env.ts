// What changes the code a Node or Electron process loads, or how it trusts, at its start: never
// inherited by Cadrega's own processes from a bundle (docs/shell.md, "The app bundle"). Every
// NODE_* (NODE_OPTIONS, NODE_PATH, NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED…), every
// ELECTRON_* and DYLD_*, OpenSSL's configuration and trust files. The same list as
// apps/shell/src/installation.rs `BOOTSTRAP` (scripts/shell/bundle-shell.test.mjs compares them).
// A name ending in `_` is a prefix.
export const BOOTSTRAP = [
  "NODE_",
  "ELECTRON_",
  "DYLD_",
  "OPENSSL_CONF",
  "OPENSSL_MODULES",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

/** Whether a variable changes what a Node or Electron process loads, or trusts, at its start. */
export function isBootstrap(name: string): boolean {
  return BOOTSTRAP.some((entry) => entry === name || (entry.endsWith("_") && name.startsWith(entry)));
}

/**
 * The environment of one of Cadrega's own Node children (the core's workers in a process of
 * their own): the given one without any bootstrap variable, and with what the child needs.
 */
export function ownChildEnvironment(env: NodeJS.ProcessEnv, needs: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined && !isBootstrap(name)) out[name] = value;
  return { ...out, ...needs };
}
