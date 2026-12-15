import { personEnvironment } from "../../shared/src/person-environment";
import { createHash } from "node:crypto";
import { DEFAULT_CLAUDE_ACCOUNT } from "@cadrega/contracts";
import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";

/** Backend only: never serialize this launch, its environment or its API key. */
export interface ClaudeLaunch {
  instanceId: string;
  key: string;
  home?: string;
  kind?: "account" | "apiKey";
  apiKey?: string;
  identity?: string;
}

export function claudeEnvironment(
  launch?: ClaudeLaunch,
  env: NodeJS.ProcessEnv = personEnvironment(),
): NodeJS.ProcessEnv {
  if (!launch?.home) {
    if (launch && launch.instanceId !== DEFAULT_CLAUDE_ACCOUNT)
      throw new Error("Il profilo Claude non ha una directory privata.");
    return { ...env };
  }
  const clean = { ...env };
  // Keep HOME and the user's macOS keychain; only Claude's own state moves.
  // A subscription profile must never inherit an API key or another backend.
  for (const name of Object.keys(clean))
    if (
      /^(ANTHROPIC_|CLAUDE_(?:CONFIG_DIR|SECURESTORAGE_CONFIG_DIR)$|CLAUDE_CODE_(?:OAUTH_|USE_|API_KEY|AUTH_|BASE_URL|SESSION_ACCESS_TOKEN|HOST_AUTH|HOST_CREDS|HOST_GATEWAY|SDK_HAS_(?:HOST_AUTH|OAUTH)_REFRESH|USER_EMAIL|ACCOUNT_UUID|ORGANIZATION_UUID))/i.test(
        name,
      )
    )
      delete clean[name];
  clean.CLAUDE_CONFIG_DIR = launch.home;
  if (launch.kind === "apiKey") {
    if (!launch.apiKey)
      throw new Error("Aggiungi una chiave API a questo profilo Claude.");
    clean.ANTHROPIC_API_KEY = launch.apiKey;
    // The native host integration prevents settings files from replacing our
    // key, endpoint or provider, including during hot reload. It also makes the
    // CLI ignore the sign-in it stored itself (the host is expected to pass the
    // token), so a subscription profile must not get it: there, the identity
    // check before the first prompt rejects any other source.
    clean.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = "1";
  }
  return clean;
}

/** A one-way account marker; credentials and raw identities stay out of the registry. */
export function claudeAccountIdentity(account: Pick<AccountInfo, "email">) {
  const email = account.email?.trim().toLowerCase();
  return email
    ? createHash("sha256").update(`claude.ai:${email}`).digest("hex")
    : undefined;
}

export async function verifyClaudeIdentity(
  q: { accountInfo(): Promise<AccountInfo> },
  launch?: ClaudeLaunch,
) {
  if (!launch?.home) return;
  const account = await q.accountInfo();
  if (account.apiProvider !== "firstParty")
    throw new Error(
      "Il profilo Claude non sta usando il provider Anthropic selezionato.",
    );
  if (launch.kind === "apiKey") {
    if (
      account.apiKeySource !== "ANTHROPIC_API_KEY" ||
      account.tokenSource !== "none"
    )
      throw new Error(
        "Il profilo Claude non sta usando la chiave API selezionata.",
      );
    return;
  }
  // Subscription auth omits tokenSource in the pinned native AccountInfo.
  if (
    (account.apiKeySource && account.apiKeySource !== "none") ||
    (account.tokenSource && account.tokenSource !== "claude.ai")
  )
    throw new Error(
      "Il profilo Claude non sta usando l’accesso con account selezionato.",
    );
  if (!launch.identity || claudeAccountIdentity(account) !== launch.identity)
    throw new Error(
      "L’accesso di questo profilo Claude non corrisponde all’account collegato. Accedi con lo stesso account dalle impostazioni oppure aggiungi un nuovo profilo.",
    );
}
