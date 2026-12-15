import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerConnectProof, CONNECT_PROOF_PATH, connectProof } from "./connect-proof";

const at = (query: string) => new URL(`http://127.0.0.1:1${CONNECT_PROOF_PATH}${query}`);

describe("the core's proof that it holds its token", () => {
  it("is HMAC-SHA256 keyed with the token, over a fixed label, the nonce, the core's folder and pid", () => {
    const nonce = randomBytes(32).toString("hex");
    const answer = answerConnectProof("GET", at(`?nonce=${nonce}`), "the token", "/data", 42);
    expect(answer).toEqual({ status: 200, body: { proof: createHmac("sha256", "the token").update(`cadrega-connect-proof\n${nonce}\n/data\n42`).digest("hex"), dataDir: "/data", pid: 42 } });
    expect(connectProof("another token", nonce, "/data", 42)).not.toBe(connectProof("the token", nonce, "/data", 42));
    expect(connectProof("the token", "0".repeat(64), "/data", 42)).not.toBe(connectProof("the token", "1".repeat(64), "/data", 42));
    // The same token in another folder (a copy's original) or another process proves another core.
    expect(connectProof("the token", nonce, "/copy", 42)).not.toBe(connectProof("the token", nonce, "/data", 42));
    expect(connectProof("the token", nonce, "/data", 43)).not.toBe(connectProof("the token", nonce, "/data", 42));
  });

  it("answers nothing but a GET with one nonce of 64 hex characters", () => {
    const nonce = "ab".repeat(32);
    expect(answerConnectProof("POST", at(`?nonce=${nonce}`), "t", "/d", 1).status).toBe(400);
    expect(answerConnectProof("GET", at(""), "t", "/d", 1).status).toBe(400);
    expect(answerConnectProof("GET", at(`?nonce=${nonce.slice(1)}`), "t", "/d", 1).status).toBe(400);
    expect(answerConnectProof("GET", at(`?nonce=${"zz".repeat(32)}`), "t", "/d", 1).status).toBe(400);
    expect(answerConnectProof("GET", at(`?nonce=${nonce}&nonce=${nonce}`), "t", "/d", 1).status).toBe(400);
  });

  it("is answered by the core after its Host check and before any token is asked for", () => {
    const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
    const handler = server.indexOf("const server = createServer(async (req, res)");
    const host = server.indexOf('respond(res, 403, { error: "Invalid host" })', handler);
    const proof = server.indexOf('route?.id === "connect.proof"', handler);
    // The handler's first credential: the Authorization header or the token in the address.
    const firstCredential = server.indexOf("req.headers.authorization", handler);
    expect(handler).toBeGreaterThan(0);
    expect(proof).toBeGreaterThan(host);
    expect(proof).toBeLessThan(firstCredential);
  });
});
