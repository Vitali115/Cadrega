/**
 * GPT-6.2 Astra's proofs of the computers' side of the relay at 0bf1eaa9 (review-tests/
 * relay.review.test.ts and bounds.review.test.ts), kept next to the code. As written: C1.
 * Adapted (said at each): D1 (the manual corrected: rotation ends tickets) and P2 (the rule asked
 * for: nothing before consent); after the second reading, N2; after the third reading's four
 * changes, every case's API (a room made and hosted through `withRoom`, a window saving in a folder
 * of Computers), and N4 (the half-state), N3 (the one writer), N5, N6 and N9 (the carrier is the
 * `ws` package's: a stand-in relay on loopback in place of a stubbed global WebSocket). N1, N7, N8,
 * N10 and P1 are in services/relay/src/bounds.test.ts.
 */
import { mkdtemp, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, it, expect, vi } from "vitest";
import { startNodeRelay } from "../../../services/relay/src/node";
import { seatOf, ticket, signAuth, withRoom } from "./room";
import { hostRoom, makeRoom } from "./room-rig";
import { standIn } from "./loopback-rig";
import { WORDS } from "./words";
import { authMessage, ticketSeat, verifySignature } from "../../../services/relay/src/protocol";
import { newCode, acceptPairing, HALF_WINDOW, offerPairing } from "./pairing";
import { rotateRoom } from "./relay-agent";
import { openRelaySocket } from "./relay-socket";
import { computerFile, readComputer, saveComputer } from "./computer-file";
import { loadIdentity } from "./identity";
import { readTrust } from "./trust";
import type { Duplex } from "node:stream";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {try {for (const f of cleanup.splice(0).reverse()) await f();} finally {vi.restoreAllMocks();}});
async function folder() {
  const path = await mkdtemp(join(tmpdir(), "case-"));
  cleanup.push(() => rm(path, {recursive:true, force:true}));
  return path;
}
async function relay() {
  const node = await startNodeRelay({listen:"127.0.0.1:0"});
  cleanup.push(() => node.close());
  return node;
}
it("N2 a pairing expires even if the person leaves the confirmation prompt open", async () => {
  const home = await relay(), hostDir=await folder(), clientDir=await folder();
  const room=await makeRoom(hostDir,home.url);
  let shown!:(code:string)=>void, release!:()=>void, atPrompt!:()=>void;
  const code=new Promise<string>(done=>shown=done);
  const answer=new Promise<boolean>(done=>release=()=>done(false));
  const prompted=new Promise<void>(done=>atPrompt=done);
  let finished=false;
  const host=offerPairing({identityDir:hostDir,room,ttl:1500,onCode:shown,confirm:async()=>{atPrompt();return answer;}});
  const recorded=host.then(()=>{finished=true;},()=>{finished=true;});
  const typed=await code;
  await wait(40);
  const client=acceptPairing({identityDir:clientDir,relay:home.url,code:typed,confirm:async()=>false,computers:await folder()});
  const ended=Promise.allSettled([recorded,client]);
  try {
    await Promise.race([prompted,host]);
    await wait(1700);
    expect(finished).toBe(true);
  } finally {release(); await ended;}
  expect(await readTrust(hostDir)).toEqual([]);
});
// Adapted: the one writer (saveComputer) names the file after the key it pins.
it("N3 a Computer file containing a ticket must not be readable by other users", async () => {
  const dir=await folder();
  const identity=await loadIdentity(dir,"Fixture");
  const room=await makeRoom(dir,"wss://relay.invalid");
  const computers=join(dir,"computers");
  const file=await saveComputer(computers,{name:"Fixture",identity:dir,pin:identity.fingerprint,relay:{url:room.relay,room:room.room,
    ticket:ticket(room,seatOf(room,identity.fingerprint),Date.now()+50000)}});
  expect(file).toBe(computerFile(computers,identity.fingerprint));
  await expect(readComputer(file)).resolves.toHaveProperty("relay");
  await chmod(file,0o644);
  const accepted = await readComputer(file).then(() => true, () => false);
  expect(accepted).toBe(false);
});
// Adapted: the manual now says what is true. A relay that lost its store lets an old ticket in
// again once the Computer comes back with the same room; rotating the room on the Computer is
// what ends every ticket given before.
it("D1 a relay that lost its store admits old tickets again; rotating the room ends them",async()=>{
  const dir = await folder();
  const first = await startNodeRelay({listen:"127.0.0.1:0"});
  const port = new URL(first.url).port;
  const options = {admits:async () => true, accept:(carrier:import("node:stream").Duplex) => {
    carrier.on("error", () => {}); carrier.pipe(carrier);
  }};
  const firstHost = await hostRoom(dir, first.url, options);
  const before = firstHost.room;
  const oldTicket = ticket(before, seatOf(before, "window fixture"), Date.now()+60000);
  try { await firstHost.ready; }
  finally { await firstHost.close(); await first.close(); }
  // No data directory: the second Node process's equivalent starts with a completely empty namespace.
  const replacement = await startNodeRelay({listen:"127.0.0.1:"+port});
  cleanup.push(() => replacement.close());
  expect(replacement.kept()).toEqual({});
  const enter = (room: string, t: string) => openRelaySocket(replacement.url+"/v1/rooms/"+room+"/connect", {
    waitOpen:true, timeout:1000, first:JSON.stringify({t:"enter",ticket:t}),
  }).then(s => {s.on("error", () => {}); s.destroy(); return true;}, () => false);
  const secondHost = await hostRoom(dir, replacement.url, options);
  const after = secondHost.room;
  await secondHost.ready;
  expect(await enter(after.room, oldTicket)).toBe(true);
  await secondHost.close();
  // The person rotates the room (host stopped): the old room is forgotten there, a new one made here.
  const { room: rotated, forgotten } = await withRoom(dir, (token) => rotateRoom(token));
  expect(forgotten).toBe(true);
  expect(rotated.room).not.toBe(before.room);
  const thirdHost = await hostRoom(dir, replacement.url, options);
  cleanup.push(() => thirdHost.close());
  await thirdHost.ready;
  expect(await enter(rotated.room, oldTicket)).toBe(false);
  expect(await enter(before.room, oldTicket)).toBe(false);
});
it("C1 ticket, seat, room, nonce and expiry controls",async()=>{
  const a=await makeRoom(await folder(),"wss://relay.invalid"), b=await makeRoom(await folder(),"wss://relay.invalid");
  const now=Date.now(), seat=seatOf(a,"one"), t=ticket(a,seat,now+1000);
  expect(seatOf(a,"one")).toBe(seat);
  expect(seatOf(a,"two")).not.toBe(seat);
  expect(seatOf(b,"one")).not.toBe(seat);
  expect(await ticketSeat(a.publicKey,a.room,t,now)).toBe(seat);
  expect(await ticketSeat(a.publicKey,a.room,t,now+1000)).toBeUndefined();
  expect(await ticketSeat(b.publicKey,a.room,t,now)).toBeUndefined();
  expect(await ticketSeat(a.publicKey,b.room,t,now)).toBeUndefined();
  const n="a".repeat(43), sig=signAuth(a,n);
  expect(await verifySignature(a.publicKey,sig,authMessage(a.room,n))).toBe(true);
  expect(await verifySignature(a.publicKey,sig,authMessage(b.room,n))).toBe(false);
  expect(await verifySignature(a.publicKey,sig,authMessage(a.room,"b".repeat(43)))).toBe(false);
  expect(new Set(WORDS).size).toBe(256);
  expect(newCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
});

// Adapted to rule 1 of the third reading: a save that fails comes after the Computer's point of
// no return, so the Computer trusts the key and the window says the half-state, with its cause.
it("N4 a save that fails after the Computer trusts the window leaves the one half-state, said on both sides", async () => {
  const home = await relay(), hostDir = await folder(), guestDir = await folder(), computers = await folder();
  const room = await makeRoom(hostDir, home.url);
  let publish!: (code: string) => void;
  const issued = new Promise<string>(done => { publish = done; });
  const host = offerPairing({ identityDir: hostDir, room, ttl: 3000, onCode: publish, confirm: async () => true });
  const code = await issued;
  await wait(45);
  // The folder of Computers cannot hold the private staging folder: a file is in its place.
  await (await import("node:fs/promises")).writeFile(join(computers, ".staging"), "not a folder");
  const window = acceptPairing({ identityDir: guestDir, relay: home.url, code, confirm: async () => true, computers });
  const results = await Promise.allSettled([host, window]);
  expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(results[0].status === "fulfilled" && results[0].value.kept).toBe(false);
  expect(results[1].status === "rejected" && String(results[1].reason)).toContain(HALF_WINDOW);
  expect((await readTrust(hostDir)).length).toBe(1);
});

// Adapted: the carrier and the control socket are the ws package's, so the relay is a stand-in on
// loopback (in place of a stubbed global WebSocket) that says «ready» and then a window's «dial».
it("N5 stopping a host cancels an arrival whose local admission check is still running", async () => {
  const roomDir = await folder();
  const accepts: string[] = [];
  let control!: import("ws").WebSocket;
  const relayed = await standIn((ws, path) => {
    if (path.endsWith("/host")) control = ws;
    else accepts.push(path);
  });
  cleanup.push(() => relayed.close());
  let finish!: (result:boolean) => void;
  const result = new Promise<boolean>(done => { finish = done; });
  const admits = vi.fn(() => result);
  const accept = vi.fn((stream: import("node:stream").Duplex) => stream.destroy());
  const host = await hostRoom(roomDir, relayed.url, { admits, accept });
  try {
    await vi.waitFor(() => expect(control).toBeDefined());
    control.send(JSON.stringify({t:"ready"}));
    await host.ready;
    control.send(JSON.stringify({t:"dial",conn:"c".repeat(22),seat:"s".repeat(22)}));
    await vi.waitFor(() => expect(admits).toHaveBeenCalledOnce());
    const stopped = host.close();
    finish(true);
    await stopped;
    await wait(10);
    expect({sockets:accepts.length, admissions:accept.mock.calls.length}).toEqual({sockets:0, admissions:0});
  } finally { finish(false); await host.close(); }
});

// Adapted to the rule asked for: nothing about either side crosses before the words are
// confirmed. Each person is asked with the words alone, and refusing ends it there.
it("P2 a person rejecting the pairing learns nothing of the other endpoint", async () => {
  const local = await relay(), a=await folder(), b=await folder();
  const room=await makeRoom(a,local.url);
  let publish!:(code:string)=>void;
  const published=new Promise<string>(done=>{publish=done;});
  const hostSaw:unknown[][]=[], windowSaw:unknown[][]=[];
  const offered=offerPairing({identityDir:a,name:"Computer fixture",room,ttl:2500,onCode:publish,
    confirm:async(...args)=>{hostSaw.push(args);return false;}});
  const code=await published; await wait(40);
  const accepted=acceptPairing({identityDir:b,name:"Window fixture",relay:local.url,code,
    confirm:async(...args)=>{windowSaw.push(args);return false;},computers:await folder()});
  const results=await Promise.allSettled([offered,accepted]);
  expect(results.map(x=>x.status)).toEqual(["rejected","rejected"]);
  for (const seen of [hostSaw, windowSaw]) {
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(/fixture/);
  }
  expect(JSON.stringify(results)).not.toMatch(/fixture/);
  expect(await readTrust(a)).toEqual([]);
});

// Adapted: a stand-in that takes the connection and never answers its upgrade, then drops it.
it("N9 an offer publishes no usable code before the relay accepts the offering socket", async () => {
  const { createServer } = await import("node:net");
  const sockets: import("node:net").Socket[] = [];
  const server = createServer((socket) => void sockets.push(socket));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => new Promise<void>((done) => server.close(() => done())));
  const dir=await folder(), room=await makeRoom(dir,`ws://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`);
  const publish=vi.fn();
  const attempted=offerPairing({identityDir:dir,room,ttl:1000,onCode:publish,confirm:async()=>false});
  const result=attempted.then(()=>false,()=>true);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  // The relay has neither accepted the connection nor registered the code.
  const publishedBeforeAccept=publish.mock.calls.length;
  sockets[0]!.destroy();
  expect(await result).toBe(true);
  expect(publishedBeforeAccept).toBe(0);
  expect(publish).not.toHaveBeenCalled();
});

// Adapted: no queue of its own is left to fill; the reader that does not read leaves what comes
// in TCP. A stand-in relay sends 16 MiB to a carrier nobody reads: the carrier holds at most its
// mark and what one network read brought, the relay's own socket holds the rest, and all of it
// arrives, in order, once the reader reads.
it("N6 a reader that does not read takes nothing more from the network (pull, never push)", async () => {
  const total = 16 << 20, piece = 256 << 10;
  let sender!: import("ws").WebSocket;
  const relayed = await standIn((ws) => {
    sender = ws;
    ws.once("message", () => { for (let at = 0; at < total; at += piece) ws.send(Buffer.alloc(piece, (at / piece) & 0xff)); });
  });
  cleanup.push(() => relayed.close());
  const reader: Duplex = await openRelaySocket(relayed.url, {waitOpen:false});
  reader.on("error", () => {});
  cleanup.push(() => reader.destroy());
  reader.write(Buffer.from("go"));
  await wait(300);
  expect(reader.readableLength).toBeLessThan(reader.readableHighWaterMark + 2 * piece);
  expect(sender.bufferedAmount).toBeGreaterThan(0);
  let got = 0, inOrder = true;
  reader.on("data", (chunk: Buffer) => { if (chunk[0] !== ((got / piece) & 0xff) && got % piece === 0) inOrder = false; got += chunk.length; });
  await vi.waitFor(() => expect(got).toBe(total), { timeout: 10_000 });
  expect(inOrder).toBe(true);
});
