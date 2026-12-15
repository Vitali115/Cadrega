# Deploying the Connect relay

> **Early Access / Experimental.** Connect and its relay may change between releases. See [docs/connect.md](../../docs/connect.md) for what the relay does and how computers use it.

The relay joins the outbound connections of two computers and forwards their bytes. The binary streams are sealed end to end with TLS 1.3 between the computers' own keys. The relay sees connection metadata and handles a small set of text control frames. Each room stores its public key and an expiry. **Optional iPhone alerts** add a separate exception on the authenticated host control socket. When enabled and explicitly requested, the Worker sees a device token in memory and sends it to Apple. See [Provider configuration and privacy](#provider-configuration-and-privacy).

Cadrega ships with a default public relay, `wss://relay.cadrega.app`: this same Worker, deployed as described here (see [The default relay](#the-default-relay)). It is best effort and Early Access. You do not need to deploy anything to use Connect, and you can run a private relay. Connect works without the optional Apple provider. Hosts should send device data only to the explicitly supported relay after capability negotiation. This guide deploys the relay to Cloudflare Workers with Durable Objects using the Cloudflare API directly (no `wrangler login` required). `wrangler deploy` with `services/relay/wrangler.json` works as well.

## What is uploaded

`node build.mjs` (in `services/relay`) produces three files in `services/relay/deploy/` from `src/` and `wrangler.json`, without network access or an account. `src/structure.test.ts` fails if `deploy/` drifts from the sources.

| File | Content |
| --- | --- |
| `worker.js` | One readable ES module containing the routing Worker and the SQLite Durable Object classes `Place` and `PushGateway` |
| `metadata.json` | Upload metadata for a **fresh** installation, derived from `wrangler.json` |
| `SHA256SUMS` | SHA-256 of both files, to compare with what is deployed |

The reviewed upload has the following properties.

- **Migration v1** creates `Place`. There is one object per room (`room:<id>`), one per pairing (`pairing:<hash>`) and one for `/v1/health`.
- **Migration v2** adds `PushGateway` via the private `PUSH` binding. It has one instance per configured environment and topic. Only `Place` invokes it through Durable Object RPC. There are still six public GET routes.
- **Jurisdiction.** The shipped configuration uses `JURISDICTION="eu"`. Without a jurisdiction, valid public routes return 500. Push requires `PUSH.jurisdiction("eu")` and stays unavailable if the binding or EU configuration is missing. This controls object location. Traffic to Apple may leave the EU.
- **Isolation.** The Worker rebuilds each public request from the matched route and the upgrade flag alone. No caller headers are forwarded.
- **Secrets.** No credentials are shipped. `keep_bindings: ["secret_text"]` preserves separately configured Worker secrets on API upload. Check this on staging by binding name without reading values. The public defaults are `PUSH_ENABLED="0"` and `APNS_TOPIC=""`. Review the plain text bindings on every upload. The default metadata resets them to these values.
- **No logging.** Workers Logs, invocation logs, traces and Logpush are off, and the code contains no `console` calls (a test enforces it).
- **No compression.** `no_web_socket_compression` stops the runtime from negotiating `permessage-deflate`; compressing sealed bytes gains nothing and costs CPU on every message.

The API token needs **Workers Scripts Write** on the account.

## Deploying with the API

`$ACCOUNT` is the account id and `$NAME` the account's `workers.dev` subdomain. The subdomain is public (it appears in DNS and in TLS SNI), so choose a neutral name. The relay's address will be `https://cadrega-relay.$NAME.workers.dev`; computers use `wss://cadrega-relay.$NAME.workers.dev`.

1. **Inspect** (creates nothing):
   - `GET /accounts/$ACCOUNT/workers/subdomain`: the account's existing subdomain, if any (then skip step 2 and use it).
   - `GET /accounts/$ACCOUNT/workers/scripts`: check for `cadrega-relay` and read its migration tag if it exists. For an existing script follow [Updating](#updating) before step 3.
   - `GET /accounts/$ACCOUNT/workers/durable_objects/namespaces`.
2. **Create the `workers.dev` subdomain**: `PUT /accounts/$ACCOUNT/workers/subdomain` with `{"subdomain": "$NAME"}`.
3. **Upload the Worker**: `PUT /accounts/$ACCOUNT/workers/scripts/cadrega-relay`, `multipart/form-data` with two parts:
   - `metadata`: the contents of `deploy/metadata.json` for a fresh script or the [update metadata](#updating) for an existing script, as `application/json`
   - `worker.js`: the contents of `deploy/worker.js`, filename `worker.js`, content type `application/javascript+module`.

   A fresh upload creates both namespaces with the ordered v1 and v2 steps. Objects are allocated on demand.
4. **Enable `workers.dev`**: `POST /accounts/$ACCOUNT/workers/scripts/cadrega-relay/subdomain` with `{"enabled": true, "previews_enabled": false}`. The address may answer `404` (`error code: 1042`) for a short while before it becomes reachable.

## Checking the deployment

1. `GET https://cadrega-relay.$NAME.workers.dev/v1/health` → `200`, body `ok eu`. The answer comes from a Durable Object and reports the jurisdiction it was created in. Any other body, or a `500`, means the `JURISDICTION` binding is wrong: take the relay down and fix it.
2. `GET …/v1/nothing` → `404`; `GET …/v1/rooms/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/host` without an upgrade → `426`.
3. An upgrade that offers compression must be answered `101` **without** a `Sec-WebSocket-Extensions` header:
   ```sh
   curl -si -H "Upgrade: websocket" -H "Connection: Upgrade" -H "Sec-WebSocket-Version: 13" \
     -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" -H "Sec-WebSocket-Extensions: permessage-deflate" \
     --max-time 3 https://cadrega-relay.$NAME.workers.dev/v1/rooms/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/host
   ```
   (`wrangler dev` negotiates compression regardless of the flag, so this can only be checked on a deployed Worker.)
4. `GET /accounts/$ACCOUNT/workers/scripts/cadrega-relay/script-settings` → `logpush: false`, observability and logs off.
5. `GET /accounts/$ACCOUNT/workers/durable_objects/namespaces` → both `Place` and `PushGateway` for script `cadrega-relay`.
6. `GET /accounts/$ACCOUNT/workers/scripts/cadrega-relay` downloads the deployed module; its SHA-256 must match `deploy/SHA256SUMS`.

Then point Cadrega at the relay: set it in Settings › Computer › Avanzate › Ponte, or set `CADREGA_RELAY_URL=wss://cadrega-relay.$NAME.workers.dev` for `cadrega-core` (see [docs/configuration.md](../../docs/configuration.md)), and pair two computers. A computer that others could already enter through another relay must be paired with them again: a room belongs to one relay.

### A domain of your own

To serve the relay from a hostname of a zone that is active in the same Cloudflare account, attach it to the Worker as a Custom Domain: `PUT /accounts/$ACCOUNT/workers/domains` with the hostname, the service `cadrega-relay`, the environment `production` and the zone's id (or Workers › `cadrega-relay` › Settings › Domains & Routes in the dashboard). Cloudflare creates the DNS record and the certificate. The zone must be active, with its nameservers at Cloudflare: until then the attachment exists but nothing is routed to it. Run the checks above against the new hostname, then use `wss://<hostname>` as the relay's address.

## The default relay

`wss://relay.cadrega.app` is the relay Cadrega names when no other was saved (`DEFAULT_RELAY_URL` in `packages/contracts/src/computers.ts`). The intended configuration for `cadrega-relay` is described here. The repository alone cannot establish the version, flags or secrets on the live service.

- The module and fresh metadata have their SHA-256 in `deploy/SHA256SUMS`. Logging and push start disabled.
- `relay.cadrega.app` is attached to it as a Custom Domain;
- anyone can run the first three checks of [Checking the deployment](#checking-the-deployment) against it: `GET https://relay.cadrega.app/v1/health` is expected to answer `200` with `ok eu`. The others need the owning account.

It is best effort: no service guarantee, no accounts, no plans. It is bounded only by the relay's own limits (`LIMITS` in `src/protocol.ts`) and by the Cloudflare plan it runs on. Connect is off by default in Cadrega, so a computer reaches it only after its owner turns «Raggiungibile» on or pairs a computer. What it can and cannot see is in [docs/connect.md](../../docs/connect.md#the-default-relay).

## What grows, and how to pause it

The relay bounds what a room or a pairing may hold (`LIMITS` in `src/protocol.ts`), not how many exist. Each registered computer leaves one room object holding its public key and a 90-day expiry (about 100 bytes); a room is forgotten 90 days after its computer was last connected, or when the computer asks. A pairing object lives at most ten minutes. Empty room and pairing objects delete their storage entirely (`settle` in `src/hub.ts`).

To monitor: `GET /accounts/$ACCOUNT/workers/durable_objects/namespaces/<id>/objects` lists objects (rooms and pairings in progress); the dashboard's Durable Objects metrics show requests, duration and storage.

To pause without deleting anything: `POST /accounts/$ACCOUNT/workers/scripts/cadrega-relay/subdomain` with `{"enabled": false, "previews_enabled": false}`. The same call with `"enabled": true` restores it; computers reconnect by themselves.

## Taking it down

1. Check that no other Worker references `cadrega-relay` (service bindings, or `durable_object_namespace` bindings with `script_name: "cadrega-relay"`): `force=true` deletes the Worker and its namespaces even when referenced.
2. `DELETE /accounts/$ACCOUNT/workers/scripts/cadrega-relay?force=true` deletes the Worker, both Durable Object namespaces and all their stored data.
3. Optionally `DELETE /accounts/$ACCOUNT/workers/subdomain` if nothing else uses `$NAME.workers.dev`.
4. Check: no namespaces remain and the health address no longer answers.

Deleting the relay does **not** revoke existing pairings: a room belongs to its computer, and a relay redeployed at the same address accepts the same room again. To revoke every pairing of a computer, rotate its room (`connect.mjs rotate-room --identity <its Connect folder>`, with its host stopped) and pair again. To revoke a single window, remove it from the computer's trust list (Settings › Computer, or `connect.mjs trust --dir <folder> --remove <key>`).

## Updating

Use the current migration tag from step 1. Stop if it is unknown. Use `deploy/worker.js` in all three cases. To print the JSON metadata for the upload, run the matching command in `services/relay`.

| Current script | Local command | Migration |
| --- | --- | --- |
| New script | `cat deploy/metadata.json` | Ordered steps for Place and PushGateway, ending at v2 |
| v1 | `node --input-type=module -e 'import {metadata} from "./build.mjs"; console.log(JSON.stringify(metadata("v1")))'` | old_tag v1, new_tag v2, only PushGateway |
| v2 | `node --input-type=module -e 'import {metadata} from "./build.mjs"; console.log(JSON.stringify(metadata("v2")))'` | No migrations field |

The generated checksums cover the module and **fresh** metadata. Review the selected update metadata separately. Keep the existing namespace and the secret bindings. Recheck health, EU jurisdiction, compression, old-host pairing and reconnect, and secret preservation on staging. An update may reconnect the sockets.

## Provider configuration and privacy

Run `node build.mjs --check` and `node test/push.mjs` in this directory with the relay dependencies installed. The latter runs a loopback WebSocket through the built Worker and both SQLite objects in Wrangler's local workerd. It generates throwaway keys, substitutes reserved names, intercepts every provider call and checks that a 307 is refused. It bypasses jurisdiction calls because the local runtime does not implement them.

Leave push disabled for the initial rollout. The Node relay has no adapter or Apple credentials. A host on LAN, a custom relay, or an older relay should never probe for push by sending a token or switch relays to obtain it. A new host waits for a separate `push.cap` immediately after `ready` and clears it on every disconnect. Only a proved, current host socket can use this extension.

1. For a separately approved staging environment, verify the app's signed bundle identifier and entitlement. Set the public `APNS_TOPIC` to that exact identifier. Keep keys out of Git, the app, the release bundle, shell history, logs and traces.
2. Install the complete PKCS#8 PEM (.p8), Apple key ID and team ID through the Worker secret manager. Production uses `APNS_PRIVATE_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`. Development uses `APNS_SANDBOX_PRIVATE_KEY`, `APNS_SANDBOX_KEY_ID`, `APNS_SANDBOX_TEAM_ID`. A missing triple disables that environment. A device is never retried in the other environment.
3. For an authorized test only, enable `PUSH_ENABLED="1"` on isolated staging with an internal device that opted in. Verify the actual **DO → APNs HTTP/2** request for each environment and receipt of the proof and alert. Worker fetch offers no explicit ALPN switch. The local runtime and mocks cannot validate that route. Keep production off until this passes. Redirects are rejected. The Worker probes Request construction without a device and uses `error` where supported. On workerd it uses `manual` and rejects every 3xx before reading the body. Never enable tracing of outbound URLs or authorization headers.
4. **Rapid rollback** sets `PUSH_ENABLED="0"` while retaining the topic, namespaces, bindings and migrations. With that configuration, new sockets receive no capability and existing sockets receive `disabled` for provider commands. Drop, room invalidation and expiry cleanup remain available. Requests already sent to Apple cannot be recalled. Revoke a compromised credential at Apple and rotate it before re-enabling. Rotation changes the encrypted cache key.

**What crosses the relay.** The user explicitly opts in on the paired phone. The Worker sees the room, room public key, token, opaque identifiers, encrypted route, timestamps, size and frequency. It can correlate a token with a room. Apple receives the device token, app topic, generic visible alert and either a verification challenge or opaque identifiers and the encrypted route. Chat content, call details, Connect pins, pairing secrets and route keys remain outside this control protocol. An APNs acceptance establishes neither delivery nor opening.

**What persists.** Place retains its two Connect fields and unchanged socket attachments. The private gateway stores SHA-256 digests of the context, token, single-use challenge and deduplication identifiers. A pending proof expires in 5 minutes, verification in at most 90 days without extension by events, and deduplication in 15 minutes. A separate alarm and access cleanup remove expired records. Quota debits and provider backoff survive revocation to prevent abuse. The only cached provider token is encrypted with AES-GCM using a distinct HKDF key tied to the credential, with a 50-minute expiry measured from JWT issuance. There is no device directory, outbound queue, plaintext provider token, device token, challenge, box or body in storage. Drop removes the matching generation. Forget attempts to invalidate that room and host key. Neither operation revokes a different Mac.

**Initial limits per environment and topic.** Proofs allow one per token every ten minutes and three per rolling day across rooms, five per room per hour and two pending per host. Global proof limits are 60 per minute and 1,000 per day. Events use buckets of three, refilling one every six seconds, with rolling caps of ten per minute and 100 per hour independently for the room and device. The gateway also limits events to 600 per minute. Five bad device token responses in a minute pause the provider for 15 minutes. Monitor aggregate rates and storage costs during the pilot. Preserve the kill switch.

## Plans and limits

Durable Objects with SQLite storage, the WebSocket Hibernation API and `workers.dev` are available on the Workers Free plan. Its daily limits (reset at 00:00 UTC) include 100,000 Worker requests, 100,000 Durable Object requests, 13,000 GB-s of duration, 100,000 SQLite rows written and 10 ms of CPU per invocation; when a limit is exceeded, further operations of that type fail until the reset.

For the relay, the binding limit is incoming WebSocket messages: every frame of a channel enters the room's object once. Each attached window exchanges an HTTP/2 keep-alive every 15 seconds in both directions (about 23,000 messages a day per idle window), and a streaming chat sends tens of messages per second. Liveness pings from computers (`{"t":"ping"}`) are answered by the runtime's auto-response and are not billed. Whether the Free plan counts incoming messages 1:1 or with the 20:1 ratio documented for billing is not specified; check your account's Durable Objects metrics after a day of real use before relying on Free. The Workers Paid plan includes 1 million Durable Object requests and 400,000 GB-s per month, which comfortably covers a few computers.

Current figures are in Cloudflare's documentation:

- Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Data location and jurisdictions: https://developers.cloudflare.com/durable-objects/reference/data-location/
- WebSockets and hibernation: https://developers.cloudflare.com/durable-objects/best-practices/websockets/

## Self-hosting without Cloudflare

The same relay logic (`src/hub.ts`) also runs as a plain Node server (`src/node.ts`, `src/serve.ts`), used by the repository's tests. It keeps its state in one file (`rooms.json`, mode 0600, in a 0700 folder), listens on loopback only, and pings every socket every 30 seconds. To expose it, put it behind a TLS-terminating reverse proxy that forwards WebSocket upgrades.
