import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { roomAt, withRoom, type RoomHeld } from "./room";

/**
 * The relay's road after the third reading (docs/connect.md, «Il relay» and «Abbinare»): four
 * mechanisms removed, and in their place one place each. Their behaviour is proved elsewhere
 * (relay-third.test.ts, relay-second.test.ts, relay-review.test.ts, services/relay/src/bounds.test.ts);
 * here, that the one place is not bypassed, with a mutation for each that must make the check
 * fail. The hub's (change 4) is in services/relay/src/structure.test.ts.
 */
const connect = __dirname;
const relay = join(__dirname, "../../../services/relay/src");
const source = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** Every product file of packages/connect and services/relay (not tests, not test rigs). */
function productFiles() {
  const pick = (dir: string, label: string) =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/rig\.ts$|^fake-core\.ts$/.test(f))
      .map((f) => ({ file: `${label}/${f}`, text: source(dir, f) }));
  return [...pick(connect, "connect"), ...pick(relay, "relay")];
}
/** A top-level function's text, from its declaration to the next one. */
function functionOf(text: string, name: string) {
  const code = withoutComments(text);
  const starts = [...code.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)];
  const at = starts.findIndex((m) => m[1] === name);
  if (at < 0) return "";
  return code.slice(starts[at]!.index!, starts[at + 1]?.index ?? code.length);
}

/**
 * Change 2: pull, never push. What another side sends is taken only when a reader asks: the
 * carrier is the `ws` package's stream, and every other reader is read.ts's, which holds one
 * partial piece. So what grows from the other side's input is listed in `input`, and it is only
 * that piece and, at the Node relay, the frames `ws` hands over while a socket is paused (it
 * stops the network, not frames already parsed: counted, at least one byte each, bounded by
 * LIMITS.queue) and the arrivals waiting their turn at a place (LIMITS.waiting). Every other point
 * that grows something is in `own`, with why it is not the other side's input.
 */
const ACCUMULATIONS: Record<"input" | "own", Array<{ file: string; at: string; why: string }>> = {
  input: [
    { file: "connect/read.ts", at: "parts.push(piece.subarray(0, count))", why: "fragments retained without copying, after checking the cumulative byte budget" },
    { file: "connect/read.ts", at: "bytes += count", why: "the cumulative byte count of the partial piece, at most its LIMITS key" },
    { file: "connect/read.ts", at: "Buffer.concat(parts, length)", why: "one assembly after the full frame (including delimiter) passes the byte budget" },
    { file: "relay/node.ts", at: "queue = queue.then(work)", why: "a socket's events in order: frames in hand while it is paused, counted in `handling` (each at least one byte), closed past LIMITS.queue" },
    { file: "relay/node.ts", at: "handling += cost;", why: "the count of the frames in hand, against LIMITS.queue" },
    { file: "relay/node.ts", at: "turn.last = turn.last.then(", why: "a place's arrivals, one at a time: at most LIMITS.waiting wait, the next is refused (503)" },
  ],
  own: [
    { file: "connect/app-files.ts", at: "out.push({ pin, file, computer: await readComputer(file) });", why: "one per pairing file in connect/computers, written by this Mac's own pairing" },
    { file: "connect/app-files.ts", at: "owners.length < 20) owners.push(owner);", why: "the GitHub owners this Mac's own page named in its settings, at most 20" },
    { file: "connect/app-files.ts", at: "folderRoots.push({ path: r.path, dev: r.dev, ino: r.ino });", why: "the parent folders this Mac's own page added in its settings for the other Computers, at most 64" },
    { file: "connect/app-files.ts", at: "out.push({ pin, file, error: (error as Error).message });", why: "one per pairing file in connect/computers, written by this Mac's own pairing" },
    { file: "connect/app-files.ts", at: "settingsWriters.set(key, writer);", why: "one writer per data folder this process names (the app's own), never from the other side" },
    { file: "connect/app-files.ts", at: "adoptedWriters.set(key, writer);", why: "one writer per data folder this process names (the app's own), never from the other side" },
    { file: "connect/host.ts", at: 'url.searchParams.set("token", core.remote);', why: "the one `token` of the core's query, put by toCore in place of any the window sent" },
    { file: "connect/asn1.ts", at: "bytes.unshift(rest", why: "encoding this computer's own certificate" },
    { file: "connect/asn1.ts", at: "Buffer.concat(content)", why: "encoding this computer's own certificate" },
    { file: "connect/asn1.ts", at: "Buffer.concat([Buffer.from([tag])", why: "encoding this computer's own certificate" },
    { file: "connect/asn1.ts", at: "body = Buffer.concat([Buffer.from([0]), body])", why: "encoding this computer's own certificate" },
    { file: "connect/asn1.ts", at: "chunk.unshift(0x80", why: "encoding this computer's own certificate" },
    { file: "connect/asn1.ts", at: "out.push(...chunk)", why: "encoding this computer's own certificate" },
    { file: "connect/channel.ts", at: "said.set(kind", why: "the log's rate limiter: one entry per kind, kinds written in the code" },
    { file: "connect/door.ts", at: "bytes += chunk.length;", why: "the cumulative size of one reader RPC reply, cut at its byte budget with no additional queue" },
    { file: "connect/door.ts", at: "tunnels.add(socket)", why: "this Mac's own pages' sockets, each removed when it closes" },
    { file: "connect/door.ts", at: "i += 2", why: "a loop counter" },
    { file: "connect/door.ts", at: "head += `${name}: ${value}", why: "a request of this Mac's own pages, bounded by Node's HTTP server (16 KiB of headers)" },
    { file: "connect/mux.ts", at: "closingSessions.add(session)", why: "one deadline per closing HTTP/2 session, tracked weakly" },
    { file: "connect/host.ts", at: "live.set(session", why: "one entry per session, sessions bounded by the host's carriers (MAX_CARRIERS)" },
    { file: "connect/host.ts", at: "bindings.set(session", why: "a WeakMap, one entry per session" },
    { file: "connect/host.ts", at: "sockets.add(socket)", why: "a session's tunnels, bounded by HTTP/2's streams per session (mux.ts SETTINGS)" },
    { file: "connect/host.ts", at: "pageStreams.add(stream);", why: "delivery 3: the pages' streams at once, bounded by BROWSER_STREAMS_MAX + BROWSER_DOWNLOADS_MAX, checked just before" },
    { file: "connect/door.ts", at: "if (window) head += `${WINDOW_HEADER}: ${window}\\r\\n`;", why: "delivery 3: one line, the door's own window (at most 200 characters), never the request's" },
    { file: "connect/host.ts", at: "carriers.add(carrier)", why: "bounded by MAX_CARRIERS and MAX_HANDSHAKES, checked just before" },
    { file: "connect/relay-socket.ts", at: "at += FRAME", why: "a loop counter (one write sent as several frames)" },
    { file: "connect/read.ts", at: "from.unshift(piece.subarray(end))", why: "what followed the delimiter, given back to the stream it came from" },
    { file: "connect/trust.ts", at: "deadlines.add(deadline)", why: "a WeakSet of the deadlines made here, each made by this Computer's own pairing" },
    { file: "connect/computer-locks.ts", at: "issued.add(hold)", why: "a WeakSet of the publication holds this module issued and still holds, each removed when its work ends" },
    { file: "connect/room.ts", at: "held.add(token)", why: "the tokens of the withRoom calls running now, each removed when its call ends" },
    { file: "connect/meter.ts", at: "this.roads.set(road,", why: "one count per road, three roads at most (direct, relay, lan), written in the code" },
    { file: "connect/meter.ts", at: "count.in += bytes", why: "a counter: a number, never a buffer" },
    { file: "connect/meter.ts", at: "count.out += bytes", why: "a counter: a number, never a buffer" },
    { file: "connect/meter.ts", at: "count.out += socket.bytesRead", why: "a counter: a number, never a buffer" },
    { file: "connect/meter.ts", at: "count.in += socket.bytesWritten", why: "a counter: a number, never a buffer" },
    { file: "connect/meter.ts", at: "this.listeners.add(listener)", why: "the meter's listeners: its publisher, in this process" },
    { file: "connect/meter.ts", at: "this.live.set(socket,", why: "this Mac's own local sockets counted while open, each removed at its close" },
    { file: "connect/meter.ts", at: "writing = writing.then(", why: "the state file's writes, one after the other, at most one every fileEvery ms" },
    { file: "connect/direct-address.ts", at: ".length < MAX_PER_FAMILY) found.push(", why: "this Mac's own interface addresses, at most MAX_PER_FAMILY of each family" },
    { file: "connect/direct-address.ts", at: "out.add(entry.address.toLowerCase())", why: "this Mac's own interface addresses, as the system lists them" },
    { file: "connect/direct-address.ts", at: "out.push({ address: allowed.address, port: tuple.port,", why: "a catalogue's tuples, already read whole within LIMITS.hello, at most MAX_ENDPOINTS looked at" },
    { file: "connect/direct-knock.ts", at: "Buffer.concat([nonce, mac(secret,", why: "this Mac's own knock: 48 bytes" },
    { file: "connect/direct-knock.ts", at: "Buffer.concat([hostNonce, mac(secret,", why: "this host's own answer: 48 bytes" },
    { file: "connect/direct-knock.ts", at: "this.taken.set(key, found.window)", why: "nonces of knocks whose MAC came back (only a holder of a pairing's secret adds one), at most DIRECT.remembered, below the floor removed" },
    { file: "connect/direct-listen.ts", at: "failures.set(source, entry)", why: "one entry per source address whose knock failed, at most PREFACE.sources (the oldest go)" },
    { file: "connect/direct-listen.ts", at: "waiting.set(socket, { source, failed: false, timer })", why: "sockets waiting for their knock, at most PREFACE.perSource of one address and PREFACE.total in all (an older one evicted just before); each removed at its answer, its closing time or its close" },
    { file: "connect/direct-listen.ts", at: "proven.add(socket)", why: "sockets whose knock proved the secret, until their admission or closing time: at most PREFACE.proven (checked just before; a new one past it gets no answer)" },
    { file: "connect/direct-listen.ts", at: "bySource.set(source, (bySource.get(source) ?? 0) + 1)", why: "the same sockets counted by source, at most PREFACE.total entries" },
    { file: "connect/direct-listen.ts", at: "if (left > 0) bySource.set(entry.source, left)", why: "the same sockets counted by source, at most PREFACE.total entries" },
    { file: "connect/direct-listen.ts", at: "const next = step.then(", why: "the listeners' steps, one at a time, each started by this host (its start, a trust change, its PING interval)" },
    { file: "connect/direct-listen.ts", at: "open.set(at.address,", why: "one listener per address of this Mac's own, at most MAX_ENDPOINTS" },
    { file: "connect/direct-road.ts", at: "endpoints.push({ address: at.address,", why: "a catalogue's tuples, already read whole within LIMITS.hello, at most MAX_ENDPOINTS (checked before)" },
    { file: "connect/direct-road.ts", at: "failedRoads.set(error, road)", why: "a WeakMap, one entry per error this process's own dial threw" },
    { file: "connect/direct-road.ts", at: "attempts.add(attempt)", why: "one dial's attempts: at most DIRECT_ROAD.candidates and the bridge" },
    { file: "connect/host.ts", at: "directCarriers.add(carrier)", why: "bounded by DIRECT_CARRIERS and DIRECT_HANDSHAKES, checked just before" },
    { file: "connect/relay-agent.ts", at: "open.set(socket, new Promise<void>", why: "the sockets this agent opened, each with the promise of its own close, removed when it closes" },
    { file: "connect/relay-agent.ts", at: "requests.set(id, { revision, finish });", why: "at most PUSH_IN_FLIGHT local requests, removed on reply, timeout or disconnect" },
    { file: "connect/mobile-push.ts", at: "setAAD(Buffer.concat([context, binding]))", why: "fixed host and room context plus the 32-byte trust commitment" },
    { file: "connect/mobile-push.ts", at: "Buffer.concat([decipher.update(bytes.subarray(44, -16)), decipher.final()])", why: "one authenticated local file within MAX_BYTES" },
    { file: "connect/mobile-push.ts", at: "Buffer.concat([nonce, binding, body, cipher.final(), cipher.getAuthTag()])", why: "one encrypted local file of at most MAX_RECORDS bounded registrations" },
    { file: "connect/mobile-push.ts", at: "this.drops.push({ env, link, revision });", why: "at most MAX_RECORDS opaque cleanup requests awaiting capability" },
    { file: "connect/mobile-push.ts", at: "this.starting.push(next);", why: "one per peer awaiting proof dispatch, bounded by PUSH_IN_FLIGHT" },
    { file: "connect/mobile-push.ts", at: "this.boxes.set(eid,", why: "short-lived retries of this host's own notices, oldest evicted at MAX_RECORDS" },
    { file: "connect/mobile-push.ts", at: "const next = this.turn.then(", why: "local checks and commits from at most PUSH_IN_FLIGHT requests and one trust check" },
    { file: "connect/mobile-push.ts", at: "this.turn = next.then(", why: "local commits in order, bounded by PUSH_IN_FLIGHT and one coalesced trust check" },
    { file: "connect/relay-agent.ts", at: "joins.add(work)", why: "windows being joined, at most MAX_JOINING, each removed when done" },
    { file: "connect/tunnel.ts", at: "headers.push([name", why: "parsing a head already within LIMITS.head" },
    { file: "connect/screen-door.ts", at: "view.streams.add(connection)", why: "at most two admitted screen streams per viewing, removed after their sockets close" },
    { file: "connect/screen-door.ts", at: "retired.add(view.session)", why: "a WeakSet that prevents a finishing HTTP/2 session from starting another viewing" },
    { file: "connect/screen-door.ts", at: "view.serviceSockets.add(socket)", why: "each viewing tracks at most two service sockets from creation until observed close" },
    { file: "connect/code-identity.ts", at: "sockets.push({ ...owner", why: "the sockets of macOS's own nettop list, read once for one check, its output bounded (TOOL_OUTPUT)" },
    { file: "connect/code-identity.ts", at: "pids.add(pid)", why: "the distinct owners of one exact tuple in one nettop snapshot, bounded by TOOL_OUTPUT" },
    { file: "connect/code-identity.ts", at: "hashes.add(", why: "the CDHash of each architecture of one Apple file, at most four" },
    { file: "connect/code-identity.ts", at: "chosen.push(s)", why: "the sockets of nettop's list naming a port, for one log line: at most six (`max`)" },
    { file: "connect/viewer.ts", at: "connections.add(connection)", why: "at most two admitted local connections per viewing, removed after they close" },
    { file: "connect/viewer.ts", at: "closed.push(socketClosed)", why: "one answer waits for its stream and, at most, its own local socket to close" },
    { file: "connect/viewer.ts", at: "held = undefined", why: "clears the slot for the only stream opened before a local viewer takes it" },
    { file: "connect/screen-door.ts", at: "attempts.set(fingerprint", why: "the floor between viewings: an attempt record per paired Mac" },
    { file: "connect/broker.ts", at: "waiting.push(take);", why: "the dials waiting for one of MAX_DIALS places: at most one per paired Computer, each taken out when its place comes or its session closes, its listener on the session with it" },
    { file: "connect/broker.ts", at: "lease.watches.add(watch);", why: "a lease's event streams: at most MAX_WATCHES, checked just before, each removed when its request ends; at most MAX_LEASES leases a door" },
    { file: "connect/broker.ts", at: "peer!.leases.set(lease.id, lease);", why: "a door's leases, asked by this Mac's shell alone: at most MAX_LEASES, checked just before" },
    { file: "connect/broker.ts", at: "ids.add(m.id);", why: "the ids of the shell's writes one attachment took, asked by this Mac's shell alone: at most WRITE_IDS, the oldest taken out just after" },
    { file: "connect/broker.ts", at: "if (read.success) rows.set(read.data.id, read.data);", why: "a Computer's baseline, checked against CATALOG_MAX_BYTES before being applied; one event at most CATALOG_MAX_ROWS rows (catalogFrameSchema)" },
    { file: "connect/broker.ts", at: "if (read.success && peer.rows.has(chat)) peer.pulses.set(chat, read.data);", why: "one pulse per row held, never past the rows" },
    { file: "connect/broker.ts", at: "if (read.success) upsert.push(read.data);", why: "one frame's rows, the frame read whole by read.ts, at most CATALOG_MAX_ROWS (catalogFrameSchema)" },
    { file: "connect/broker.ts", at: "remove.add(id);", why: "one frame's removals, at most CATALOG_MAX_ROWS (catalogFrameSchema) plus its rows" },
    { file: "connect/broker.ts", at: "for (const row of upsert) peer.rows.set(row.id, row);", why: "a Computer's rows after a change: never past CATALOG_MAX_ROWS or CATALOG_MAX_BYTES, counted before the change is applied" },
    { file: "connect/broker.ts", at: "bytes += catalogRowBound", why: "the byte count of the resulting catalog (the live `silent` not counted: catalog.ts catalogRowBound), checked before the delta is applied" },
    { file: "connect/catalogs.ts", at: "length += bytesRead", why: "the number of bytes read into the saved catalog's buffer, bounded before reading" },
    { file: "connect/broker.ts", at: "if (pulse) peer.pulses.set(f.conversationId, pulse);", why: "one pulse per row held, never past the rows" },
    { file: "connect/broker.ts", at: "peer.saving = peer.saving.then(async () => {", why: "a Computer's saves in order: at most one waiting behind the one under way (a save takes what is held at its moment)" },
    { file: "connect/broker.ts", at: "writing.add(work);", why: "the files the broker is writing now (a save: at most one under way and one waiting a Computer; a contact: one a session that came up), each removed when it ends, within its lock's wait" },
    { file: "connect/broker.ts", at: "found.set(pin, {", why: "the pairings of this Mac's own folder of Computers, read at one reading" },
    { file: "connect/broker.ts", at: "peers.set(pin, peer);", why: "one per pairing of this Mac's own folder of Computers" },
    { file: "connect/link.ts", at: "if (!remotes.has(pin)) remotes.set(pin, made);", why: "delivery 4: one per pairing of this Mac's own folder of Computers the core asked about, read before it is made" },
    { file: "connect/catalogs.ts", at: "if (parsed.success) rows.push(withoutLive(parsed.data));", why: "a saved catalog's rows without their live state, at most CATALOG_MAX_ROWS and checked against CATALOG_MAX_BYTES, read from a bounded file" },
    { file: "connect/host.ts", at: "screenListeners.add(listener)", why: "who listens to the screen's changes: this process's own code (main.ts, the tests)" },
    { file: "connect/tunnel.ts", at: "values.set(lower", why: "parsing a head already within LIMITS.head" },
    { file: "relay/hub.ts", at: "deadlines.push(wake)", why: "one settle's deadlines: its living sockets' (at most LIMITS.sockets) and the room's wake" },
    { file: "relay/node.ts", at: "attachments.set(ws, attachment(state))", why: "one entry per open socket (a WeakMap)" },
    { file: "relay/node.ts", at: "live.set(ws, peer)", why: "the index of open sockets: at most LIMITS.sockets per place; places are not bounded (docs)" },
    { file: "relay/node.ts", at: "byTag.set(tag", why: "the index of open sockets, emptied with them (the one helper `index`)" },
    { file: "relay/node.ts", at: "(sockets.set(name, live), tagged.set(name, byTag))", why: "a place's index while it has an open socket" },
    { file: "relay/node.ts", at: "alarms.set(name, timer)", why: "one alarm per place" },
    { file: "relay/node.ts", at: "turns.set(name, turn)", why: "one entry per place with arrivals waiting, removed when none is" },
    { file: "relay/node.ts", at: "alive.add(ws)", why: "open sockets (a WeakSet)" },
    { file: "relay/protocol.ts", at: "text += String.fromCharCode(byte)", why: "encoding bytes this side has (base64url)" },
    { file: "relay/worker.ts", at: "this.cache.set(", why: "a WeakMap, one entry per socket" },
  ],
};
const GROWS = /\.push\(|\+= |Buffer\.concat\(|\.add\(|\.set\(|\.concat\(|\.unshift\(|= \w+(\.\w+)?\.then\(|^\s*held = /;

/** The points that grow something and are not listed, and the listed ones that are gone. */
function unlisted(files: Array<{ file: string; text: string }>) {
  const all = [...ACCUMULATIONS.input, ...ACCUMULATIONS.own];
  const found: string[] = [];
  const used = new Set<string>();
  for (const { file, text } of files)
    for (const line of withoutComments(text).split("\n")) {
      if (!GROWS.test(line)) continue;
      const listed = all.filter((a) => a.file === file && line.includes(a.at));
      if (listed.length) listed.forEach((a) => used.add(`${a.file} ${a.at}`));
      else found.push(`${file}: ${line.trim()}`);
    }
  const stale = all.filter((a) => files.some((f) => f.file === a.file) && !used.has(`${a.file} ${a.at}`)).map((a) => `listed but gone: ${a.file} ${a.at}`);
  return [...found, ...stale];
}

/** Change 2's one places: the carrier is ws's stream, and nothing reads another side by itself. */
function pushes(files: Array<{ file: string; text: string }>) {
  const found: string[] = [];
  for (const { file, text } of files) {
    const code = withoutComments(text);
    if (/\bBounded\b/.test(code)) found.push(`${file}: a queue type (Bounded)`);
    if (/\.on\("data"|\.once\("data"/.test(code)) found.push(`${file}: a data listener (a reader that does not ask)`);
  }
  const carrier = withoutComments(files.find((f) => f.file === "connect/relay-socket.ts")?.text ?? "");
  if (!/createWebSocketStream\(ws\)/.test(carrier)) found.push("connect/relay-socket.ts: not ws's stream");
  if (!/maxPayload: LIMITS\.frame\.value/.test(carrier)) found.push("connect/relay-socket.ts: no frame bound on the socket");
  if (/bufferedAmount|new Duplex\(|\.push\(|setTimeout\(r/.test(carrier)) found.push("connect/relay-socket.ts: a queue or a poll of its own");
  return found;
}

describe("change 2: pull, never push", () => {
  it("what grows from the other side's input is only the listed pieces; everything else that grows is listed with why", () => {
    expect(unlisted(productFiles())).toEqual([]);
    expect(new Set(ACCUMULATIONS.input.map((a) => a.file))).toEqual(new Set(["connect/read.ts", "relay/node.ts"]));
  });

  it("the carrier is ws's stream with the frame bound, and no reader takes what it did not ask for", () => {
    expect(pushes(productFiles())).toEqual([]);
  });

  it("fails for a queue, a listener, or a poll put back", () => {
    const files = productFiles();
    const change = (file: string, from: string, to: string) => {
      const at = files.findIndex((f) => f.file === file);
      expect(files[at]!.text.includes(from), from).toBe(true);
      return files.map((f, i) => (i === at ? { ...f, text: f.text.replace(from, to) } : f));
    };
    // A reader that keeps what came, in the pairing.
    const kept = change("connect/pairing.ts", "  socket.on(\"error\", (error: Error) => void fail(error));", '  let all = "";\n  socket.on("data", (chunk: string) => (all += chunk));\n  socket.on("error", (error: Error) => void fail(error));');
    expect(unlisted(kept).join("\n")).toMatch(/all \+= chunk/);
    expect(pushes(kept).join("\n")).toMatch(/pairing\.ts: a data listener/);
    // A queue of its own in the carrier, fed before the stream.
    const queued = change("connect/relay-socket.ts", "    ws.on(\"message\", before);", "    const early: Buffer[] = [];\n    ws.on(\"message\", (d: Buffer) => early.push(d));\n    ws.on(\"message\", before);");
    expect(unlisted(queued).join("\n")).toMatch(/early\.push\(d\)/);
    expect(pushes(queued).join("\n")).toMatch(/a queue or a poll/);
    // The sender's poll on bufferedAmount.
    const polled = change("connect/relay-socket.ts", "const OPEN = '{\"t\":\"open\"}';", "const OPEN = '{\"t\":\"open\"}';\nconst wait = (ws: WebSocket) => ws.bufferedAmount;");
    expect(pushes(polled).join("\n")).toMatch(/a queue or a poll/);
  });
});

/**
 * Change 1: one point of no return, one save, nothing undone. The Computer writes its trust once,
 * with the deadline checked inside that write; the window saves only after the Computer said it
 * trusts, through the one writer of Computers' files, under the name of the Computer's key; and
 * nothing in the pairing's path removes anything.
 */
function pairingBypasses(pairing: string, file: string) {
  const found: string[] = [];
  const p = withoutComments(pairing), f = withoutComments(file);
  for (const [name, code] of [["pairing.ts", p], ["computer-file.ts", f]] as const)
    for (const undo of [/\brm\(/, /\bunlink\(/, /\brmdir\(/, /\bforgetDevice\(/, /\bdiscard\b/, /\bundo\(/]) if (undo.test(code)) found.push(`${name}: ${undo.source.replace(/\\b|\\/g, "")} (something undone)`);
  const trusts = p.match(/trustDevice\(/g) ?? [];
  if (trusts.length !== 1) found.push(`pairing.ts: ${trusts.length} trust writes`);
  if (!/trustDevice\(options\.identityDir, fingerprint, other, \{\s*until: deadlineAt,/.test(p) || !/const deadlineAt = deadlineIn\(ttl\);/.test(p)) found.push("pairing.ts: the trust is written without the deadline inside it");
  // The room a ticket is made from: read at the point of no return, right before the trust write.
  // ...read inside the trust's transaction (its `alongside`), and nowhere else in the pairing.
  const offer = functionOf(pairing, "offerPairing");
  const inside = /room = await trustDevice\(options\.identityDir, fingerprint, other, \{\s*until: deadlineAt,\s*alongside: \(\) => \{\s*const now = readRoomNow\(options\.identityDir\);/.test(offer);
  if (!inside || (p.match(/\breadRoom(Now)?\(/g) ?? []).length !== 1) found.push("pairing.ts: the room is not read inside the trust's transaction");
  // A pairing the person left: its cancel looked at inside the same transaction (GPT-6.2 Astra's A9).
  if (!/alongside: \(\) => \{[\s\S]*?\},\s*\.\.\.\(options\.cancel \? \{ unless: options\.cancel \} : \{\}\),\s*\}\);/.test(offer)) found.push("pairing.ts: a pairing the person left could still write trust");
  if (!/ticket\(room, seatOf\(room, fingerprint\)/.test(offer) || /options\.room\.(room|key|publicKey)|ticket\(options\.room/.test(offer)) found.push("pairing.ts: the ticket is made from a room read before the point of no return");
  // One rule for names: display when reading, validation before a save or before starting a pairing.
  if (!/const name = shownName\(data\.name\);/.test(functionOf(file, "computerOf"))) found.push("computer-file.ts: the reader has its own rule for names");
  const acceptText = functionOf(pairing, "acceptPairing");
  if (!/const as = options\.as === undefined \? undefined : computerName\(options\.as\);/.test(acceptText) || acceptText.indexOf("computerName(options.as)") > acceptText.indexOf("openRelaySocket(")) found.push("pairing.ts: the alias is not checked before the relay");
  const accept = functionOf(pairing, "acceptPairing");
  const saves = accept.match(/saveComputer\(/g) ?? [];
  if (saves.length !== 1 || /saveComputer\(/.test(functionOf(pairing, "offerPairing"))) found.push("pairing.ts: not one save, on the window's side");
  if (!(accept.indexOf("if (said.trusted !== true)") >= 0 && accept.indexOf("if (said.trusted !== true)") < accept.indexOf("saveComputer("))) found.push("pairing.ts: the save comes before the Computer's word that it trusts");
  const save = functionOf(file, "saveComputer");
  if (!/const name = computerName\(/.test(save)) found.push("computer-file.ts: the writer skips strict name validation");
  if (!/computerOf\(JSON\.parse\(bytes\.toString\("utf8"\)\), computerFile\(dir, pin\)\);/.test(save)) found.push("computer-file.ts: the writer does not run the reader's check");
  if ((f.match(/\brename\(/g) ?? []).length !== 1 || !/await rename\(staged, file\);/.test(save)) found.push("computer-file.ts: not one rename, the save's");
  if (!/const file = computerFile\(dir, pin\);/.test(save)) found.push("computer-file.ts: the destination is not named by the key");
  if (!/open\(staged, "wx", 0o600\)/.test(save)) found.push("computer-file.ts: the staged file is not made exclusively, 0600");
  if (/(?<!handle\.)writeFile\(|writeAtomic\(/.test(f)) found.push("computer-file.ts: another writer");
  if (!/basename\(file\) !== `\$\{pin\}\.json`/.test(functionOf(file, "computerOf"))) found.push("computer-file.ts: the reader takes a file not named after its pin");
  return found;
}

describe("change 1: a pairing has one point of no return, one save, and undoes nothing", () => {
  const pairing = source(connect, "pairing.ts"), file = source(connect, "computer-file.ts");
  it("the trust once, with its deadline inside; the save once, last, named by the key; no removal", () => {
    expect(pairingBypasses(pairing, file)).toEqual([]);
    // And no other file saves a Computer or writes trust for a pairing.
    for (const { file: name, text } of productFiles())
      if (!["connect/computer-file.ts", "connect/pairing.ts"].includes(name)) expect(withoutComments(text), name).not.toMatch(/saveComputer\(/);
  });
  it("fails for each bypass", () => {
    const cases: Array<[string, string, string, RegExp]> = [
      ["pairing", "      talk.send({ kept: false });\n      throw new Error(`${HALF_WINDOW} (${(error as Error).message})`);", "      talk.send({ kept: false });\n      await rm(options.computers, { force: true });\n      throw new Error(`${HALF_WINDOW} (${(error as Error).message})`);", /rm\(/],
      ["pairing", "        until: deadlineAt,\n", "", /without the deadline/],
      ["pairing", "        ...(options.cancel ? { unless: options.cancel } : {}),\n", "", /a pairing the person left/],
      ["pairing", "ticket(room, seatOf(room, fingerprint)", "ticket(options.room as Room, seatOf(options.room as Room, fingerprint)", /made from a room read before/],
      ["pairing", "    let room: Room;\n", "    let room: Room;\n    const before = readRoomNow(options.identityDir)!;\n", /not read inside the trust's transaction/],
      ["pairing", "          const now = readRoomNow(options.identityDir);", "          const now = options.room as Room;", /not read inside the trust's transaction/],
      ["file", "const name = shownName(data.name);", "const name = data.name;", /reader has its own rule/],
      ["file", "const name = computerName(stored && next.name === stored.shown ? stored.original : next.name);", "const name = next.name;", /skips strict name validation/],
      ["file", "  computerOf(JSON.parse(bytes.toString(\"utf8\")), computerFile(dir, pin));\n", "", /does not run the reader's check/],
      ["pairing", "    if (said.trusted !== true) throw", "    await saveComputer(options.computers, { name: \"x\", pin: fingerprint, identity: options.identityDir });\n    if (said.trusted !== true) throw", /not one save|before the Computer's word/],
      ["file", "  const file = computerFile(dir, pin);", "  const file = join(dir, \"computer.json\");", /not named by the key/],
      ["file", "  if (basename(file) !== `${pin}.json`)", "  if (false)", /not named after its pin/],
    ];
    for (const [which, from, to, said] of cases) {
      const text = which === "pairing" ? pairing : file;
      expect(text.includes(from), from).toBe(true);
      const mutated = text.replace(from, to);
      expect(pairingBypasses(which === "pairing" ? mutated : pairing, which === "file" ? mutated : file).join("\n")).toMatch(said);
    }
  });
});

/**
 * Change 3: the room's lock is the first thing taken and the last let go, and the room is not
 * touched without it. room.ts takes the lock only in `withRoom`; every function that makes,
 * replaces, removes or registers the room takes the token only `withRoom` makes, and checks it
 * first; the commands reach them only through `withRoom` (pair-offer reads, never makes).
 */
function roomBypasses(room: string, agent: string, main: string) {
  const found: string[] = [];
  const r = withoutComments(room), a = withoutComments(agent), m = withoutComments(main);
  const lockedIn = [...r.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].map((x) => x[1]!).filter((name) => functionOf(room, name).includes("holdRoom(") && name !== "holdRoom");
  if (lockedIn.join() !== "withRoom") found.push(`the lock is taken in ${lockedIn.join(", ") || "nothing"}`);
  const touching = (text: string, code: string, verbs: RegExp) =>
    [...code.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].map((x) => x[1]!).filter((name) => verbs.test(functionOf(text, name)));
  for (const name of touching(room, r, /underTrustLock\(|replaceWhole\(|rmSync\(join\([^,]*, ROOM_FILE\)|privateDir\(/).filter((n) => n !== "replaceWhole")) {
    const body = functionOf(room, name);
    if (!/^(?:export )?(?:async )?function \w+\(token: RoomHeld[^\n]*\{\n\s*check\(token\);/.test(body)) found.push(`room.ts: ${name} touches the room without the token`);
  }
  // The room's file changes only under the trust list's write lock (a pairing reads it there).
  for (const line of r.split("\n")) {
    const changes = /replaceWhole\(path|rmSync\(join\([^,]*, ROOM_FILE\)/.test(line) && !/^function replaceWhole/.test(line.trim());
    if (changes && !/await underTrustLock\(token\.dir, \(\) => /.test(line)) found.push(`room.ts: the room's file changed outside the trust list's lock: ${line.trim()}`);
  }
  for (const name of ["startRelayAgent", "forgetRoom", "rotateRoom"]) {
    const body = functionOf(agent, name);
    if (!/^(?:export )?(?:async )?function \w+\(token: RoomHeld[^\n]*\{\n\s*check\(token\);/.test(body)) found.push(`relay-agent.ts: ${name} without the token`);
  }
  if (/holdRoom|loadRoom/.test(a + m)) found.push("a lock or a room taken outside room.ts");
  for (const call of m.matchAll(/\b(roomAt|removeRoom|startRelayAgent|rotateRoom|forgetRoom)\(([^,)]*)/g)) if (call[2] !== "token") found.push(`main.ts: ${call[1]}(${call[2]}) not with withRoom's token`);
  if (!/const at = \(await readRoom\(identityDir\)\)\?\.relay;/.test(functionOf(main, "pairOffer")) || !/room: \{ relay: at \}/.test(functionOf(main, "pairOffer"))) found.push("main.ts: pair-offer does not only read the room's relay");
  return found;
}

describe("change 3: the room is touched only with its lock, taken first and let go last", () => {
  const room = source(connect, "room.ts"), agent = source(connect, "relay-agent.ts"), main = source(connect, "main.ts");
  it("one wrapper takes the lock; every function that changes or registers the room asks for its token", () => {
    expect(roomBypasses(room, agent, main)).toEqual([]);
  });
  it("a token not made by withRoom, or one whose withRoom has ended, is refused", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "rules-room-"));
    try {
      await expect(roomAt(Object.freeze({ dir }) as RoomHeld, "ws://127.0.0.1:1")).rejects.toThrow(/lock is not held/);
      let kept: RoomHeld | undefined;
      await withRoom(dir, async (token) => void (kept = token));
      await expect(roomAt(kept!, "ws://127.0.0.1:1")).rejects.toThrow(/lock is not held/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("fails for each bypass", () => {
    const cases: Array<[string, string, string, RegExp]> = [
      ["room", "export async function roomAt(token: RoomHeld, relay?: string, options: { fresh?: boolean } = {}): Promise<Room> {\n  check(token);", "export async function roomAt(token: RoomHeld, relay?: string, options: { fresh?: boolean } = {}): Promise<Room> {", /roomAt touches the room without the token/],
      ["room", "  await underTrustLock(token.dir, () => rmSync(join(token.dir, ROOM_FILE), { force: true }));", "  rmSync(join(token.dir, ROOM_FILE), { force: true });", /changed outside the trust list's lock/],
      ["room", "/** The room file goes (forget-room), under the room's lock and the trust list's write lock. */", "export async function resetRoom(dir: string) {\n  rmSync(join(dir, ROOM_FILE), { force: true });\n}\n\n/** The room file goes (forget-room), under the room's lock and the trust list's write lock. */", /resetRoom touches the room without the token/],
      ["room", "export async function readRoom(dir: string): Promise<Room | undefined> {", "export async function readRoom(dir: string): Promise<Room | undefined> {\n  holdRoom(dir);", /the lock is taken in withRoom, readRoom/],
      ["main", "    await roomAt(token, relay);", "    await roomAt(token, relay);\n    await roomAt(otherToken, relay);", /roomAt\(otherToken\) not with withRoom's token/],
      ["agent", "export function startRelayAgent(token: RoomHeld, options: RelayAgentOptions): RelayAgent {\n  check(token);", "export function startRelayAgent(token: RoomHeld, options: RelayAgentOptions): RelayAgent {", /startRelayAgent without the token/],
    ];
    for (const [which, from, to, said] of cases) {
      const texts = { room, agent, main };
      const text = texts[which as keyof typeof texts];
      expect(text.includes(from), from).toBe(true);
      const changed = { ...texts, [which]: text.replace(from, to) };
      expect(roomBypasses(changed.room, changed.agent, changed.main).join("\n")).toMatch(said);
    }
  });
});
