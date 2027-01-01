import assert from "node:assert/strict";
import { test } from "node:test";
import { playedVisibility } from "../src/server/played-visibility.ts";
import { asSeenBy, hidings } from "../src/server/unseen.ts";

const source = { room: "room", uuid: "placed:one" };
const viewer = { uuid: "player", isStaff: false };
const owner = "staff";
const person = (id: string) => ({ id, uuid: owner });

test("a hidden placed figure stays hidden in the replacement account body and its lists", () => {
  const hiding = hidings();
  hiding.hide(source.room, source.uuid, { from: [viewer.uuid], forMs: 10000 });
  const links = playedVisibility<{ id: string; uuid: string }>((one) => one.uuid);
  const ownBody = person("p1");
  links.start(source, owner, [ownBody]);
  assert.equal(links.sourceOf(ownBody), undefined, "the prior own character keeps its own hiding");
  const npcBody = person("p2");
  const worn = links.sourceOf(npcBody)!;
  assert.deepEqual(worn, source);
  const isHidden = hiding.isFrom(worn.room, viewer, worn.uuid);
  assert.equal(isHidden, true);
  const sees = {
    hidden: new Set(isHidden ? [npcBody.id] : []),
    hiddenUuids: new Set(isHidden ? [npcBody.uuid] : []),
  };
  assert.equal(asSeenBy(sees, { type: "came", value: { id: npcBody.id, name: "Cook" } }), null);
  assert.deepEqual(
    asSeenBy(sees, { type: "room", value: { people: [{ id: npcBody.id, name: "Cook" }] } })?.value
      .people,
    [],
  );
  const packet = asSeenBy(sees, {
    type: "sync",
    value: { players: { [npcBody.id]: { name: "Cook", x: 32 } } },
  });
  assert.equal(packet!.value.players[npcBody.id], "$delete");
});

test("out, take and remove keep the retiring NPC body hidden until its sprite leaves", () => {
  for (const reason of ["out", "take", "remove"]) {
    const links = playedVisibility<{ id: string; uuid: string }>((one) => one.uuid);
    const before = person("p1");
    links.start(source, owner, [before]);
    const npcBody = person("p2");
    links.end(source, owner, [before, npcBody]);
    assert.deepEqual(links.sourceOf(npcBody), source, reason);
    const ownBody = person("p3");
    assert.equal(
      links.sourceOf(ownBody),
      undefined,
      "new own-body visit restores the account's hiding",
    );
    links.left(npcBody);
    assert.equal(
      links.sourceOf(npcBody),
      undefined,
      "the link ends only after the old sprite is gone",
    );
  }
});

test("a failed step in does not change the original account's hiding", () => {
  const links = playedVisibility<{ id: string; uuid: string }>((one) => one.uuid);
  const before = person("p1");
  links.start(source, owner, [before]);
  links.end(source, owner, [before]);
  assert.equal(links.sourceOf(before), undefined);
  assert.equal(links.sourceOf(person("p2")), undefined);
});

test("stepping straight into another figure keeps the old retiring body's hiding", () => {
  const links = playedVisibility<{ id: string; uuid: string }>((one) => one.uuid);
  links.start(source, owner, []);
  const old = person("p1");
  assert.deepEqual(links.sourceOf(old), source);
  links.end(source, owner, [old]);
  const next = { room: "room", uuid: "placed:two" };
  links.start(next, owner, [old]);
  assert.deepEqual(links.sourceOf(old), source);
  assert.deepEqual(links.sourceOf(person("p2")), next);
  links.end(source, owner, [old]);
  assert.deepEqual(links.sourceOf(person("p3")), next, "a stale end cannot clear the newer figure");
});

test("source hiding expires in an empty room without consuming the room's show notification", () => {
  let now = 0;
  const hiding = hidings(() => now);
  hiding.hide(source.room, source.uuid, { seenBy: [], forMs: 1000 });
  const links = playedVisibility<{ id: string; uuid: string }>((one) => one.uuid);
  links.start(source, owner, []);
  const worn = links.sourceOf(person("p1"))!;
  now = 1001;
  assert.equal(hiding.isFrom(worn.room, viewer, worn.uuid), false);
  assert.equal(hiding.isHidden(worn.room, worn.uuid), false);
  assert.deepEqual(hiding.from(worn.room, viewer.uuid), []);
  assert.deepEqual(hiding.over(worn.room), [source.uuid]);
});

test("leaving a figure in another room copies its hiding without resetting its deadline", () => {
  let now = 0;
  const hiding = hidings(() => now);
  hiding.hide(source.room, source.uuid, { from: [viewer.uuid], forMs: 1000 });
  now = 400;
  hiding.copy(source.room, source.uuid, "next-room");
  assert.equal(hiding.isFrom("next-room", viewer, source.uuid), true);
  assert.equal(
    hiding.isFrom(source.room, viewer, source.uuid),
    true,
    "the retiring old body still uses the source",
  );
  now = 1001;
  assert.equal(hiding.isFrom("next-room", viewer, source.uuid), false);
});
