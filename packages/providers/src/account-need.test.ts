import { describe, expect, it } from "vitest";
import { antigravityFailure } from "./antigravity";
import { DEMO_REFUSALS } from "./demo";
import { accountNeed, accountRefusal, claudeCredential, claudeFailure, codexAuthMode, codexCredential, codexFailure, grokFailure, metaFailure, type NeedEvidence } from "./failure";
import { grokCredential } from "./grok-protocol";
import { RpcRequestError } from "./json-rpc";

// What a provider's refusal may carry besides the reason: none of it may leave as the account's need.
const EMAIL = "diag.person@example.com";
const KEY = "sk-ant-api03-DIAGkeyfragment9";
const TOKEN = "DIAGtoken42";
const at = Date.UTC(2026, 10, 18, 12);
const failed = (text: string, status?: number) => ({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", result: text, ...(status ? { api_error_status: status } : {}) });

describe("what an account needs (failure.ts accountNeed): one rule, on structure only", () => {
  it("a 402 or a billing code is a payment, whatever else the answer says", () => {
    expect(accountNeed({ status: 402 })).toBe("billing");
    expect(accountNeed({ status: 402, credential: "key" })).toBe("billing");
    expect(accountNeed({ code: "billing_error" })).toBe("billing");
    expect(accountNeed({ code: "SUBSCRIPTION_REQUIRED" })).toBe("billing");
    // A code outranks a status: billing named by code beside a 401.
    expect(accountNeed({ code: "billing_error", status: 401, credential: "login" })).toBe("billing");
  });

  it("a key named invalid is the key, a sign-in for an account that logs in; a sign-in asked by name is a sign-in", () => {
    expect(accountNeed({ code: "invalid_api_key" })).toBe("key");
    expect(accountNeed({ code: "invalid_api_key", credential: "login" })).toBe("signin");
    expect(accountNeed({ code: "token_expired" })).toBe("signin");
    expect(accountNeed({ code: "authRequired" })).toBe("signin");
  });

  it("credentials refused (a 401, unauthorized) need what the account signs in with, and nothing when that is unknown", () => {
    expect(accountNeed({ status: 401, credential: "login" })).toBe("signin");
    expect(accountNeed({ status: 401, credential: "key" })).toBe("key");
    expect(accountNeed({ code: "authentication_failed", credential: "key" })).toBe("key");
    expect(accountNeed({ code: "UNAUTHENTICATED", credential: "login" })).toBe("signin");
    // Silence is the safe side.
    expect(accountNeed({ status: 401 })).toBeUndefined();
    expect(accountNeed({ code: "unauthorized" })).toBeUndefined();
  });

  it("says nothing when the answer says none of the three: a 403, an account on hold, a permission", () => {
    expect(accountNeed({ status: 403 })).toBeUndefined();
    expect(accountNeed({ code: "account_on_hold" })).toBeUndefined();
    expect(accountNeed({ code: "PERMISSION_DENIED", status: 403 })).toBeUndefined();
    expect(accountNeed({})).toBeUndefined();
  });

  it("takes no words at all: the evidence has no place for a message", () => {
    // @ts-expect-error a message is not evidence (rule 1, docs/notch.md)
    const words: NeedEvidence = { message: "402 Payment Required" };
    expect(accountNeed(words)).toBeUndefined();
  });

  it("answers only one of three words: the e-mail, the key and the token stay in the chat's own record", () => {
    for (const { message, evidence } of Object.values(DEMO_REFUSALS)) {
      const failure = accountRefusal(`${message} ${EMAIL} ${KEY} https://x.example/?token=${TOKEN}`, evidence)!;
      expect(["signin", "key", "billing"]).toContain(failure.need);
      for (const secret of [EMAIL, KEY, TOKEN, "example.com", "sk-ant"]) expect(JSON.stringify(failure.need)).not.toContain(secret);
    }
  });
});

// Astra's review of ed378aa5 (review-tests/classifiers.test.ts), as tracked tests. `textFailure` is
// gone: each text now goes through every border that once could read it, and none may make a need.
describe("review R1: a provider's or a tool's words never make an account's need", () => {
  const TEXTS = [
    "Tool failed: cannot open /tmp/billing/report.csv: ENOENT",
    "Grok stopped: rate_limit; retry in 401 seconds",
    "Meta Code turn ended: error; test expected 402 but received 200",
    "Network timeout requesting https://example.test/login",
    "Tool failed: missing header x-api-key in local fixture",
  ];
  it.each(TEXTS)("R1 unrelated error must not become an account need: %s", (text) => {
    // Grok: a local error, and a JSON-RPC answer with neither ACP's auth code nor a status.
    expect(grokFailure(new Error(text), "login")).toBeUndefined();
    expect(grokFailure(new RpcRequestError(-32603, text), "login")).toBeUndefined();
    expect(grokFailure(new RpcRequestError(undefined, text, { detail: text }), "key")).toBeUndefined();
    // Meta: a terminal error of another kind.
    expect(metaFailure({ kind: "toolFailed", message: text })).toBeUndefined();
    expect(metaFailure({ message: text })).toBeUndefined();
    // Claude, Codex, Antigravity: the same words without a status or a code are no refusal of the account.
    expect(claudeFailure(failed(text), { limits: [], credential: "login" }, at).need).toBeUndefined();
    expect(codexFailure({ message: text }, [], at).need).toBeUndefined();
    expect(antigravityFailure({ message: text }).need).toBeUndefined();
  });

  it("R1 trusted authentication status must outrank unrelated words in the error", () => {
    expect(claudeFailure(failed("Unauthorized; request for /billing failed", 401), { limits: [], credential: "login" }, at)).toMatchObject({ class: "auth", need: "signin" });
    expect(claudeFailure(failed("You've hit your session limit · 402 Payment Required", 401), { limits: [], credential: "key" }, at)).toMatchObject({ class: "auth", need: "key" });
    expect(codexFailure({ message: "billing temporarily unavailable", codexErrorInfo: "unauthorized" }, [], at, "login")).toMatchObject({ class: "auth", need: "signin" });
  });
});

describe("review R2: a structured 402 is billing for every provider", () => {
  it("R2 explicit Claude 402 must feed the billing row", () => {
    expect(claudeFailure({ type: "result", is_error: true, api_error_status: 402, result: "Payment Required" }, { limits: [] })).toMatchObject({ class: "auth", need: "billing" });
  });
  it("R2 explicit Codex 402 must feed the billing row", () => {
    expect(codexFailure({ message: "Payment Required", codexErrorInfo: { other: { httpStatusCode: 402 } } }, [])).toMatchObject({ class: "auth", need: "billing" });
  });
  it("R2 explicit Antigravity 402 must feed the billing row", () => {
    expect(antigravityFailure({ message: "Payment Required", data: { status: 402 } })).toMatchObject({ class: "auth", need: "billing" });
  });
  it("R2 Grok's JSON-RPC answer with a 402 is billing too; Meta's terminal has no status, so nothing", () => {
    expect(grokFailure(new RpcRequestError(-32603, "Payment Required", { status: 402 }), "login")).toMatchObject({ class: "auth", need: "billing" });
    expect(metaFailure({ kind: "quotaExceeded", message: "402 Payment Required" })).toBeUndefined();
  });
});

describe("each provider's border gives the need beside its `auth`", () => {
  it("positive structured rates and transport do not produce account needs", () => {
    expect(claudeFailure({ api_error_status: 429, result: "billing temporarily overloaded" }, { limits: [] })).toMatchObject({ class: "rate_limit" });
    expect(codexFailure({ message: "401 quoted", codexErrorInfo: "httpConnectionFailed" }, []).need).toBeUndefined();
    expect(antigravityFailure({ message: "401 timeout" }, true)).toMatchObject({ class: "transport" });
  });

  it("Claude: the profile's credential decides a bare 401; billing_error is billing; a 403 alone says nothing", () => {
    expect(claudeFailure(failed("Unauthorized", 401), { limits: [], credential: "key" }, at)).toMatchObject({ class: "auth", need: "key" });
    expect(claudeFailure(failed("Unauthorized", 401), { limits: [], credential: "login" }, at)).toMatchObject({ class: "auth", need: "signin" });
    expect(claudeFailure(failed("Unauthorized", 401), { limits: [] }, at).need).toBeUndefined();
    expect(claudeFailure(failed("Invalid API key · Please run /login"), { assistantError: "authentication_failed", limits: [], credential: "login" }, at)).toMatchObject({ need: "signin" });
    expect(claudeFailure(failed("Your account has a billing problem"), { assistantError: "billing_error", limits: [] }, at)).toMatchObject({ class: "auth", need: "billing" });
    expect(claudeFailure(failed("Forbidden", 403), { limits: [] }, at).need).toBeUndefined();
  });

  it("Codex: unauthorized or a 401 needs what the session signs in with, whatever its words say; unknown, nothing", () => {
    expect(codexFailure({ message: "unauthorized", codexErrorInfo: "unauthorized" }, [], at, "login")).toMatchObject({ class: "auth", need: "signin" });
    expect(codexFailure({ message: "Incorrect API key provided", codexErrorInfo: { unauthorized: { httpStatusCode: 401 } } }, [], at, "login")).toMatchObject({ need: "signin" });
    expect(codexFailure({ message: "unauthorized", codexErrorInfo: "unauthorized" }, [], at, "key")).toMatchObject({ class: "auth", need: "key" });
    expect(codexFailure({ message: "unauthorized", codexErrorInfo: "unauthorized" }, [], at)).toMatchObject({ class: "auth" });
    expect(codexFailure({ message: "unauthorized", codexErrorInfo: "unauthorized" }, [], at).need).toBeUndefined();
    expect(codexFailure({ message: "Forbidden", codexErrorInfo: { other: { httpStatusCode: 403 } } }, [], at, "login").need).toBeUndefined();
  });

  it("Antigravity: a Google sign-in, a subscription is billing, a permission says nothing", () => {
    expect(antigravityFailure({ code: -32000, message: "Authentication required" })).toMatchObject({ class: "auth", need: "signin" });
    expect(antigravityFailure({ message: "x", data: { code: "SUBSCRIPTION_REQUIRED" } })).toMatchObject({ class: "auth", need: "billing" });
    expect(antigravityFailure({ message: "x", data: { code: "PERMISSION_DENIED", status: 403 } }).need).toBeUndefined();
  });

  it("Grok: only its JSON-RPC answer, read by the method the session signed in with", () => {
    expect(grokCredential("cached_token")).toBe("login");
    expect(grokCredential("xai.api_key")).toBe("key");
    expect(grokFailure(new RpcRequestError(-32000, "401 Unauthorized"), "login")).toMatchObject({ class: "auth", evidence: "structured", need: "signin" });
    expect(grokFailure(new RpcRequestError(-32000, "Incorrect API key provided: sk-fixture-only"), "key")).toMatchObject({ need: "key" });
    expect(grokFailure(new RpcRequestError(-32603, "Unauthorized", { status: 401 }), "key")).toMatchObject({ need: "key" });
    // The method unknown: silence.
    expect(grokFailure(new RpcRequestError(-32000, "Authentication required"))).toBeUndefined();
    // Its free words, as the adapter throws them for `stopReason: error`: nothing.
    expect(grokFailure(new Error("401 Unauthorized"), "login")).toBeUndefined();
  });

  it("Meta: only Muse's `authRequired`", () => {
    expect(metaFailure({ kind: "authRequired", message: "Sign in to Meta" })).toMatchObject({ class: "auth", evidence: "structured", need: "signin" });
    expect(metaFailure({ kind: "providerError", message: "401 Unauthorized" })).toBeUndefined();
    expect(metaFailure(undefined)).toBeUndefined();
  });

  it("positive: a refusal's provider words never travel in its need", () => {
    const failure = claudeFailure(failed("fixture.person@example.test sk-fixture-only", 401), { limits: [], credential: "login" }, at);
    expect(failure.need).toBe("signin");
    expect(JSON.stringify(failure.need)).not.toContain("fixture");
  });

  it("the diagnostic refusals read as their names say, through the same rule as every border", () => {
    const need = (name: string) => accountRefusal(DEMO_REFUSALS[name]!.message, DEMO_REFUSALS[name]!.evidence)?.need;
    expect(need("accesso scaduto")).toBe("signin");
    expect(need("chiave non valida")).toBe("key");
    expect(need("pagamento rifiutato")).toBe("billing");
  });
});

// Astra's second reading of 48ffe8e8 (review-tests/second*.test.ts), as tracked tests: the remedy
// is named only when the sign-in method is ascertained (rule C). The adapters' own proofs are in
// claude.test.ts and codex.test.ts.
describe("review S6: what a session signs in with is ascertained, never assumed", () => {
  it("Codex: its app-server's own answer for the home it launched", () => {
    expect(codexCredential({ account: { type: "chatgpt" } })).toBe("login");
    expect(codexCredential({ account: { type: "apiKey" } })).toBe("key");
    expect(codexCredential({ account: null })).toBeUndefined();
    expect(codexCredential(undefined)).toBeUndefined();
  });

  it("Claude: a profile Cadrega made by its launch; the default one only by what its CLI reports", () => {
    expect(claudeCredential({ kind: "apiKey" })).toBe("key");
    expect(claudeCredential({ kind: "account" })).toBe("login");
    // The default profile, nothing reported: unknown, even with a key in its environment.
    expect(claudeCredential({})).toBeUndefined();
    expect(claudeCredential(undefined)).toBeUndefined();
    // Its CLI's account.
    expect(claudeCredential({}, { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY" })).toBe("key");
    expect(claudeCredential({}, { apiProvider: "firstParty", apiKeySource: "apiKeyHelper" })).toBe("key");
    expect(claudeCredential({}, { apiProvider: "firstParty", apiKeySource: "none", tokenSource: "claude.ai", email: "fixture@example.test" })).toBe("login");
    expect(claudeCredential({}, { apiProvider: "firstParty", email: "fixture@example.test" })).toBe("login");
    // A bearer token, another backend, no account: not a claude.ai sign-in.
    expect(claudeCredential({}, { apiProvider: "firstParty", apiKeySource: "none", tokenSource: "ANTHROPIC_AUTH_TOKEN", email: "x@example.test" })).toBeUndefined();
    expect(claudeCredential({}, { apiProvider: "bedrock" })).toBeUndefined();
    expect(claudeCredential({}, { apiProvider: "firstParty", apiKeySource: "none" })).toBeUndefined();
    // The key source the CLI reported at the turn's start.
    expect(claudeCredential({}, undefined, "ANTHROPIC_API_KEY")).toBe("key");
    expect(claudeCredential({}, undefined, "none")).toBeUndefined();
  });

  it("S6 a 401 on a session whose method is unknown names no remedy, for Claude and Codex", () => {
    expect(claudeFailure(failed("Unauthorized", 401), { limits: [], credential: claudeCredential({}) }, at)).toMatchObject({ class: "auth" });
    expect(claudeFailure(failed("Unauthorized", 401), { limits: [], credential: claudeCredential({}) }, at).need).toBeUndefined();
    expect(codexFailure({ message: "Unauthorized", codexErrorInfo: "unauthorized" }, [], at, codexCredential({ account: { type: "apiKey" } }))).toMatchObject({ need: "key" });
  });

  it("positive quoted words and string status cannot become a native HTTP status", () => {
    const message = "Unauthorized: 402 /login";
    expect(grokFailure(new RpcRequestError(-32603, message, { status: "402" }), "key")).toBeUndefined();
    expect(claudeFailure({ api_error_status: "402", result: message }, { limits: [], credential: "key" }).need).toBeUndefined();
    expect(antigravityFailure({ code: -32603, message, data: { status: "402" } }).need).toBeUndefined();
    expect(codexFailure({ message, codexErrorInfo: { other: { httpStatusCode: "402" } } }, []).need).toBeUndefined();
    expect(metaFailure({ kind: message, message })).toBeUndefined();
  });
});

// Astra's third reading (T7, T8): the most recent structured evidence wins; evidence that cannot
// be reconciled leaves the remedy unnamed. The adapters' own proofs are in claude.test.ts and codex.test.ts.
describe("review T7, T8: the latest structured word decides what a session signs in with", () => {
  const login = { apiProvider: "firstParty", apiKeySource: "none", email: "previous@example.test" };
  const keyed = { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY" };

  it("Claude: the turn's own report outranks the session's account", () => {
    expect(claudeCredential({}, login, "ANTHROPIC_API_KEY")).toBe("key");
    expect(claudeCredential({}, login, "none")).toBe("login");
    // No key this turn, a key said for the session: irreconcilable.
    expect(claudeCredential({}, keyed, "none")).toBeUndefined();
    // Nothing reported this turn: the account's word stands.
    expect(claudeCredential({}, login)).toBe("login");
    expect(claudeCredential({}, keyed)).toBe("key");
  });

  it("Codex: its app-server's later word (`account/updated` authMode)", () => {
    expect(codexAuthMode("chatgpt")).toBe("login");
    expect(codexAuthMode("chatgptAuthTokens")).toBe("login");
    expect(codexAuthMode("apikey")).toBe("key");
    expect(codexAuthMode(null)).toBeUndefined();
    expect(codexAuthMode("somethingNew")).toBeUndefined();
  });
});
