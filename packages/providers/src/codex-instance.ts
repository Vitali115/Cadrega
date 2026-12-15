import { personEnvironment } from "../../shared/src/person-environment";
import { createHash } from "node:crypto";
import type { JsonRpcProcess } from "./json-rpc";
import { DEFAULT_CODEX_ACCOUNT } from "@cadrega/contracts";

/** Backend only. Never sent to the renderer or written to the journal. */
export interface CodexLaunch {
  instanceId: string;
  key: string;
  home?: string;
  storage?: "keyring" | "file";
  identity?: string;
}
export function codexArgs(launch?: CodexLaunch) {
  return launch?.home
    ? [
        "-c",
        `cli_auth_credentials_store=${JSON.stringify(launch.storage)}`,
        "-c",
        'forced_login_method="chatgpt"',
      ]
    : [];
}
export function codexEnvironment(
  launch?: CodexLaunch,
  env: NodeJS.ProcessEnv = personEnvironment(),
): NodeJS.ProcessEnv {
  if (!launch?.home) {
    if (launch && launch.instanceId !== DEFAULT_CODEX_ACCOUNT)
      throw new Error("Codex account has no home");
    return { ...env };
  }
  const clean = { ...env };
  // A managed ChatGPT profile must not inherit an alternate identity or endpoint.
  for (const key of Object.keys(clean))
    if (
      /^(OPENAI_|CODEX_(?:HOME|API_KEY|ACCESS_TOKEN|AUTH|CHATGPT|BASE_URL|INTERNAL|AGENT_IDENTITY|SECRETS))/i.test(
        key,
      )
    )
      delete clean[key];
  return { ...clean, CODEX_HOME: launch.home };
}

export type CodexAccountRead = {
  account?: { type: string; email?: string | null; planType?: string } | null;
  workspaceRouting?: { chatgptAccountId?: string } | null;
};
/** A one-way identity marker, never credentials. Workspace routing is optional in the native protocol. */
export function accountIdentity(status: CodexAccountRead): string | undefined {
  const email = status.account?.email?.trim().toLowerCase();
  const workspace = status.workspaceRouting?.chatgptAccountId;
  if (status.account?.type !== "chatgpt" || (!email && !workspace))
    return undefined;
  return createHash("sha256")
    .update(JSON.stringify([email ?? null, workspace ?? null]))
    .digest("hex");
}
export async function verifyCodexIdentity(
  rpc: Pick<JsonRpcProcess, "request">,
  launch?: CodexLaunch,
): Promise<CodexAccountRead | undefined> {
  if (!launch?.home) return undefined;
  const status = await rpc.request<CodexAccountRead>("account/read", {
    refreshToken: false,
  });
  if (!launch.identity || accountIdentity(status) !== launch.identity)
    throw new Error(
      "L’accesso di questo profilo Codex non corrisponde all’account collegato. Accedi con lo stesso account dalle impostazioni oppure aggiungi un nuovo profilo.",
    );
  return status;
}
