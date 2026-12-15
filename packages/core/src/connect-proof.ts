import { createHmac } from "node:crypto";

/**
 * How a core proves it is the one core.json names (docs/connect.md). The Connect host beside a
 * core trusts core.json only once the core at its address answers a fresh nonce with this HMAC,
 * which binds the token to the core's own data folder (its real path) and its pid. A process that
 * took the port of a core that crashed cannot answer; neither can the core of ANOTHER folder whose
 * core.json was copied here (it answers with its own folder, which is not this one). An HMAC tells
 * nothing of its key, so the question needs no token.
 */
import { CONNECT_PROOF_PATH } from "../../shared/src/core-routes";

/** Its path is in the core's one registry of routes (core-routes.ts). */
export { CONNECT_PROOF_PATH };
const NONCE = /^[0-9a-f]{64}$/i;

/**
 * The remote credential of a core: the bearer a window on another Mac reaches it with, through
 * this Computer's Connect host (docs/connect.md, «Chi chiede: questo Mac o un altro Mac»). Derived
 * from the core's token with a label of its own (not the proof's), so it is per run and kept in
 * memory as the token is; the core derives it once and gives it, already derived, to the host it
 * starts; the command-line host, given core.json, derives it there and keeps nothing else. Who
 * holds it cannot get the core's token back (GPT-6.2 Astra's answer to R1).
 */
export const REMOTE_CREDENTIAL_LABEL = "cadrega-connect-remote-credential";
export function remoteCredentialOf(token: string) {
  return createHmac("sha256", token).update(REMOTE_CREDENTIAL_LABEL).digest("hex");
}

export function connectProof(token: string, nonce: string, dataDir: string, pid: number) {
  return createHmac("sha256", token).update(`cadrega-connect-proof\n${nonce}\n${dataDir}\n${pid}`).digest("hex");
}

/**
 * The answer to a request for CONNECT_PROOF_PATH: only a GET with one nonce of 64 hex characters.
 * With `remote` (the core's remote credential, `remoteCredentialOf`), a second HMAC keyed with it:
 * the host the core starts holds that credential and not the core's token (connect-host.ts), and
 * proves the core with it. Each HMAC tells nothing of its key.
 */
export function answerConnectProof(method: string | undefined, url: URL, token: string, dataDir: string, pid: number, remote?: string): { status: number; body: unknown } {
  const nonces = url.searchParams.getAll("nonce");
  if (method !== "GET" || nonces.length !== 1 || !NONCE.test(nonces[0]!)) return { status: 400, body: { error: "A proof needs GET and one nonce of 64 hex characters" } };
  return { status: 200, body: { proof: connectProof(token, nonces[0]!, dataDir, pid), ...(remote ? { remoteProof: connectProof(remote, nonces[0]!, dataDir, pid) } : {}), dataDir, pid } };
}
