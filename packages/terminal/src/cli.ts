// Invoked through the provider's existing shell permissions, scoped by the core's session token.
const [action = "list", ...args] = process.argv.slice(2);
try {
  const history = process.env.CADREGA_HISTORY_URL,
    token = process.env.CADREGA_HISTORY_TOKEN;
  if (!history || !token)
    throw new Error("Run this command from a Cadrega agent session.");
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const methods: Record<string, string> = {
    start: "terminal.open",
    list: "environment.list",
    read: "terminal.read",
    stop: "environment.stop",
  };
  if (!methods[action])
    throw new Error(
      'Usage: start --command "npm run dev" [--title "Dev server"] | list | read ID [--offset N] | stop ID',
    );
  if (action === "start" && !option("--command"))
    throw new Error("start requires --command");
  const response = await fetch(new URL("/environment", history), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      method: methods[action],
      command: option("--command"),
      title: option("--title"),
      id: args[0],
      offset: Number(option("--offset") ?? 0),
    }),
    signal: AbortSignal.timeout(15000),
  });
  const data = (await response.json()) as { result?: unknown; error?: string };
  if (!response.ok || data.error)
    throw new Error(data.error ?? `HTTP ${response.status}`);
  console.log(JSON.stringify(data.result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
export {};
