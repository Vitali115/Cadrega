import { SCREEN_PORT } from "./screen-service";

/** The production path takes no arguments. The fixture path must name a non-reserved port. */
export function parseScreenProbeArgs(args: readonly string[]): number | undefined {
  if (!args.length) return undefined;
  if (args.length !== 2 || args[0] !== "--test-against" || !/^\d{1,5}$/.test(args[1]!)) {
    throw new Error(`unknown arguments: ${args.join(" ")}`);
  }
  const port = Number(args[1]);
  if (port < 1024 || port > 65535 || port === SCREEN_PORT) {
    throw new Error(`--test-against takes a test's own loopback port, never ${SCREEN_PORT}`);
  }
  return port;
}
