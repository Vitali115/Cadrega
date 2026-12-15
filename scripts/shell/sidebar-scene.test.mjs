// The sidebar scene's pure parts: its pictures' reading, the corner's radius, the ink of a sign,
// and the catalogue it seeds (sidebar-scene-data.mjs, sidebar-scene-lib.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVITY, BENCH, NOW, ageMs, botSet, catalogue } from "./sidebar-scene-data.mjs";
import { corner, crop, difference, ink, measure, readPng, writePng } from "./sidebar-scene-lib.mjs";
import { savedOf } from "./sidebar-scene-data.mjs";

/** A ground with a rounded rectangle of `r` image pixels from (x, y), drawn with coverage. */
function card({ width = 80, height = 60, x = 10, y = 10, w = 60, h = 40, r = 16, ground = 20, fill = 60 } = {}) {
  const data = Buffer.alloc(width * height * 4);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      let cover = 0;
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const px = i + (sx + 0.5) / 4, py = j + (sy + 0.5) / 4;
          const cx = Math.min(Math.max(px, x + r), x + w - r), cy = Math.min(Math.max(py, y + r), y + h - r);
          if (px >= x && px <= x + w && py >= y && py <= y + h && (px - cx) ** 2 + (py - cy) ** 2 <= r * r) cover++;
        }
      const v = Math.round(ground + (fill - ground) * (cover / 16));
      data.set([v, v, v, 255], (j * width + i) * 4);
    }
  return { width, height, data };
}

test("a picture goes through PNG and back unchanged, and is cut and enlarged pixel for pixel", () => {
  const image = card();
  const back = readPng(writePng(image));
  assert.deepEqual([back.width, back.height], [image.width, image.height]);
  assert.ok(back.data.equals(image.data));
  const lens = crop(image, [10, 10, 4, 3], 8);
  assert.deepEqual([lens.width, lens.height], [32, 24]);
  assert.deepEqual([...lens.data.subarray(0, 4)], [...image.data.subarray((10 * 80 + 10) * 4, (10 * 80 + 10) * 4 + 4)]);
});

test("«Per dopo»'s saved chats are this Mac's, newest first, and fill the third view's three groups", () => {
  for (const set of ["activity", "banco", "riposo"]) {
    const saved = savedOf(set);
    const here = new Set(catalogue(set).bootstrap.conversations.map((c) => c.id));
    assert.ok(saved.length > 0 && saved.every((l) => here.has(l.id)), `${set}: a saved chat that is not this Mac's`);
    assert.deepEqual(saved.map((l) => l.at), saved.map((l) => l.at).sort((a, b) => b - a));
  }
  const activity = savedOf("activity");
  // «Ora», «Per dopo», «In arrivo», and a note in two of them.
  assert.ok(activity.some((l) => l.until !== undefined && l.until <= NOW));
  assert.ok(activity.some((l) => l.until === undefined));
  assert.ok(activity.some((l) => l.until > NOW));
  assert.ok(activity.filter((l) => l.note).length >= 2);
  // Nothing saved where no set says so.
  assert.deepEqual(savedOf("orologio"), []);
});

test("a corner's radius is read back from its drawn insets, on either side", () => {
  for (const r of [8, 16]) {
    const image = card({ r });
    const left = corner(image, [10, 10, 60, 40], { ground: [20, 20, 20], fill: [60, 60, 60], side: "left" });
    const right = corner(image, [10, 10, 60, 40], { ground: [20, 20, 20], fill: [60, 60, 60], side: "right" });
    assert.ok(Math.abs(left.radius - r) < 0.6, `${r}: ${left.radius}`);
    assert.ok(Math.abs(right.radius - r) < 0.6, `${r}: ${right.radius}`);
  }
  // Too faint to tell: no radius rather than a made-up one.
  assert.equal(corner(card({ fill: 22 }), [10, 10, 60, 40], { ground: [20, 20, 20], fill: [22, 22, 22] }).radius, null);
});

test("two pictures differ where a part changed, and nowhere else", () => {
  const a = card();
  const b = { ...a, data: Buffer.from(a.data) };
  for (let j = 20; j < 24; j++) for (let i = 30; i < 36; i++) b.data.set([200, 200, 200, 255], (j * 80 + i) * 4);
  const d = difference(a, b);
  assert.equal(d.count, 24);
  assert.deepEqual(d.boxes, [{ x0: 30, x1: 35, y0: 20, y1: 23 }]);
  assert.equal(difference(a, a).count, 0);
});

test("a sign's ink has its edges and its runs, apart where more than the gap is empty", () => {
  const image = { width: 40, height: 10, data: Buffer.alloc(40 * 10 * 4) };
  const paint = (x0, x1) => { for (let j = 2; j < 8; j++) for (let i = x0; i < x1; i++) image.data.set([255, 255, 255, 255], (j * 40 + i) * 4); };
  paint(4, 10);
  paint(18, 22);
  const found = ink(image, [0, 0, 20, 5], [0, 0, 0], 2);
  assert.deepEqual([found.l, found.r], [2, 11]);
  assert.deepEqual(found.runs.map((r) => [r.l, r.r]), [[2, 5], [9, 11]]);
  assert.equal(ink(image, [12, 0, 3, 5], [0, 0, 0], 2), null);
});

test("a row is measured from the shell's places: level, columns, signs and the right margin", () => {
  const scale = 2;
  const image = { width: 400, height: 100, data: Buffer.alloc(400 * 100 * 4) };
  image.data.fill(0);
  const paint = (x0, x1, y0, y1) => { for (let j = y0 * scale; j < y1 * scale; j++) for (let i = x0 * scale; i < x1 * scale; i++) image.data.set([250, 250, 250, 255], (j * 400 + i) * 4); };
  paint(14, 20, 15, 21); // the state mark: axis 17 from the row's left
  paint(37, 120, 13, 23); // the title, whole
  paint(170, 179, 13, 23); // the age, its right 11 from the row's right
  const placed = {
    "sb-rows": [0, 0, 190, 100],
    "chat:f": [0, 0, 190, 37], "chat:f#lead": [8, 9.5, 18, 18], "chat:f#title": [37, 7.5, 120, 22], "chat:f#age": [170, 9, 9, 18],
  };
  const [row] = measure({ placed, scale, viewport: [200, 50] }, image);
  assert.equal(row.level, "fork");
  assert.equal(row.markX, 17);
  assert.equal(row.titleX, 37);
  assert.equal(row.signs.length, 1);
  assert.equal(row.signs[0].kind, "età");
  assert.equal(row.signs[0].gap, 50);
  assert.equal(row.pad, 11);
});

test("the catalogue seeds the kit's cases: groups by state, families, Computers, Orchestra", () => {
  assert.equal(ageMs("4mo"), 4 * 2592000 * 1000);
  const banco = catalogue("banco");
  const ids = banco.bootstrap.conversations.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "every chat once");
  const byId = Object.fromEntries(banco.bootstrap.conversations.map((c) => [c.id, c]));
  // The open family with everything at its end, on this Mac: a fork for each state.
  assert.deepEqual(["l-b-fam-1", "l-b-fam-2", "l-b-fam-3", "l-b-fam-5", "l-b-fam-6"].map((id) => byId[id].state), ["completed", "running", "approval", "failed", "completed"]);
  assert.ok(byId["l-b-fam-6"].outcome > byId["l-b-fam-6"].seen, "a fork that ended and is not read");
  assert.equal(byId["l-b-fam-2"].forkRoot, "l-b-fam");
  // Forks newest first by creation, as the app lists them: the kit's first fork last made.
  assert.ok(byId["l-b-fam-1"].createdAt > byId["l-b-fam-2"].createdAt && byId["l-b-fam-2"].createdAt > byId["l-b-fam"].createdAt);
  // Orchestra's number is that many started chats, one at work.
  const started = banco.bootstrap.conversations.filter((c) => c.orchestra?.parent === "l-b-fam");
  assert.equal(started.length, BENCH.find((k) => k.id === "b-fam").orchestra.count);
  assert.equal(started.filter((c) => c.runId).length, 1);
  assert.deepEqual(banco.selected, "l-b-fam-6");
  assert.deepEqual(banco.openFamilies.sort(), ["b-fam", "b-uguali", "l-b-fam"]);
  // The kit's Computers as a broker says them: a list, then each one's catalogue, whose rows say
  // a started chat's place by presence (catalog.ts) and carry no pull request.
  const [list, ...catalogs] = banco.broker;
  assert.equal(list.type, "computers");
  assert.deepEqual(list.list.map((c) => [c.name, c.machine]), [["MacBook", "laptop"], ["Mac mini", "desktop"]]);
  for (const c of catalogs) {
    assert.equal(c.type, "catalog");
    assert.equal(c.total, c.rows.length);
    for (const row of c.rows) {
      assert.ok(/^[A-Za-z0-9_-]+$/.test(row.id) && typeof row.waiting === "boolean");
      if (row.orchestra) assert.ok(!("shown" in row.orchestra) && (row.orchestra.live === undefined || row.orchestra.live === true));
    }
  }
  assert.ok(catalogs[0].rows.some((r) => r.id === "b-fam-3" && r.state === "approval" && r.waiting));
  // Activity: every group full, a failed and a stopped chat already read (Inattivo), 118 at rest.
  const act = catalogue("activity");
  const a = Object.fromEntries(act.bootstrap.conversations.map((c) => [c.id, c]));
  assert.equal(a["x-2"].state, "failed");
  assert.ok(a["x-2"].seen >= a["x-2"].outcome);
  assert.equal(a["i-1"].state, "interrupted");
  assert.ok(a["d-2"].outcome > a["d-2"].seen && a["d-2"].turnEndedAt === NOW - ageMs("1h"));
  assert.equal(act.bootstrap.approvals.length, ACTIVITY.filter((k) => k.status === "ask" && !k.computer).length);
  assert.equal(a["a-2"].orchestraAsks.length, 2);
  const resting = act.bootstrap.conversations.filter((c) => !c.orchestra && !c.runId && c.state !== "approval" && c.outcome <= c.seen);
  assert.ok(resting.length >= 110, `${resting.length}`);
  // The rest scene: nothing at work, nothing that moves.
  assert.ok(catalogue("riposo").bootstrap.conversations.every((c) => !c.runId && !c.orchestra));
  // Every chat on this Mac: no paired Computer, the same chats.
  const locale = catalogue("activity-locale");
  assert.equal(locale.broker.length, 0);
  assert.equal(locale.bootstrap.conversations.length, act.bootstrap.conversations.length + act.broker.slice(1).reduce((n, f) => n + f.rows.length, 0));
  assert.throws(() => catalogue("activity-altro"));
});

test("the owner's Bots: this Mac's tiles and rows, and the Mac mini's in its catalogue", () => {
  const bots = botSet();
  const here = new Map(bots.conversations.map((c) => [c.id, c]));
  // Four tiles of this Mac, a group of two of its Bots among them; two rows.
  assert.equal(bots.pinned.length, 4);
  assert.ok(bots.pinned.every((id) => here.get(id)?.bot));
  assert.ok(here.get("bot-gruppo").group.members.every((id) => here.get(id)?.bot && !here.get(id).group));
  assert.equal(bots.conversations.filter((c) => !bots.pinned.includes(c.id)).length, 2);
  // The Mac mini's rows reach its catalogue, its tile pinned by presence (catalog.ts).
  const c = catalogue("banco", { remote: bots.remote });
  const mini = c.broker.find((f) => f.type === "catalog" && f.rows.some((r) => r.id === "bot-studio"));
  assert.ok(mini && mini.rows.find((r) => r.id === "bot-studio").pinned === true && mini.rows.some((r) => r.id === "bot-segretario2" && r.bot && !r.pinned));
  assert.equal(mini.total, mini.rows.length);
  // Without it the catalogue is as it was.
  assert.deepEqual(catalogue("banco"), catalogue("banco", { remote: {} }));
});
