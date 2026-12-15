import { startNodeRelay } from "./node";

/**
 * The relay as a plain Node server, from the command line (docs/connect.md, «Il relay»):
 *
 *   node serve.mjs [--listen 127.0.0.1:8787] [--data <folder>]
 *
 * It says one line when it listens (`cadrega-relay ws://…`), and nothing else, ever.
 */
const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const relay = await startNodeRelay({ listen: option("--listen") ?? "127.0.0.1:8787", dataDir: option("--data") });
process.stdout.write(`cadrega-relay ${relay.url}\n`);
const stop = () => void relay.close().finally(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
