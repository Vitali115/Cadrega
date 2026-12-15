export const KEEPER = `
const { DatabaseSync } = require("node:sqlite");
const [path, wait] = [process.argv[1], Number(process.argv[2])];
const until = Date.now() + wait;
const tryHold = () => {
  const lock = new DatabaseSync(path);
  try {
    lock.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
    globalThis.held = lock;
    process.stdout.write("held\\n");
    process.stdin.on("end", () => process.exit(0)).on("error", () => process.exit(0)).resume();
  } catch (error) {
    lock.close();
    if (!/locked|busy/i.test(String(error && error.message))) { process.stdout.write("error " + String(error && error.message).split("\\n")[0] + "\\n"); process.exit(1); }
    if (Date.now() >= until) { process.stdout.write("taken\\n"); process.exit(73); }
    setTimeout(tryHold, 250);
  }
};
for (const signal of ["SIGHUP", "SIGINT"]) process.on(signal, () => {});
tryHold();
`;
