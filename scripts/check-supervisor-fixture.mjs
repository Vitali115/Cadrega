// Headless children for the supervisor tests.
import { spawn } from "node:child_process";
import { fstatSync, writeSync } from "node:fs";
import { createConnection } from "node:net";

switch (process.argv[2]) {
  case "grandchild": {
    const child = spawn(process.execPath, [process.argv[1], "wait"], { stdio: "ignore" });
    console.log(child.pid);
    process.stdin.resume();
    break;
  }
  case "prompt": {
    const socket = createConnection(process.argv[3], () => socket.write(process.argv[4] + "\n"));
    socket.setTimeout(2000, () => socket.destroy(new Error("prompt fixture timed out")));
    socket.on("error", (error) => { if (error.code !== "ECONNRESET") throw error; });
    socket.pipe(process.stdout, { end: false });
    break;
  }
  case "stdin":
    process.stdin.resume();
    break;
  case "wait":
    await new Promise(() => setInterval(() => {}, 1000));
    break;
  case "exit":
    console.log("from the child");
    const code = Number(process.argv[3]);
    if (process.argv[4] === "file" && !fstatSync(2).isFile()) process.exit(4);
    if (code === 79) {
      writeSync(2, "helper shield violation pid " + process.pid);
      writeSync(2, ": refused a fixture shortcut\n");
    }
    process.exit(code);
    break;
  default:
    throw new Error("unknown supervisor fixture");
}
