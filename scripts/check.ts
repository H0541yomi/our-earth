/** Backend self-check: pure logic plus placement, pricing and credit-bank rules against a throwaway PGlite database. Run with `pnpm check`. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const directory = mkdtempSync(join(tmpdir(), "our-earth-check-"));
process.env.PGLITE_DIR = directory;
process.env.DATABASE_URL = "";

/** Runs every check in order; each assert throws on failure so the process exits non-zero. */
async function main() {
  const { cellCenter, cellFor, cellKey, columnForLongitude, neighborKeys, ROWS_PER_BAND } = await import("../lib/grid");
  const { anonymousName, ensureGuest } = await import("../lib/session");
  const { maskProfanity } = await import("../lib/server/chat");
  const { listCubes, listTops, placeCube, removeCube, teleportTarget } = await import("../lib/server/cubes");
  const { creditsPerSecondFor, readCreditBank, refundCredits, spendCredits } = await import("../lib/server/credits");
  const { activityMultiplier, baseCost, placementCost } = await import("../lib/server/pricing");
  const { BASE_PLACE_COST, MAX_CREDITS } = await import("../lib/constants");
  const { ApiFailure } = await import("../lib/server/http");
  const { query } = await import("../lib/db");

  // grid round-trip + neighbors
  const cell = cellFor(40.758, -73.9855);
  const center = cellCenter(cell.row, cell.column);
  assert.deepEqual(cellFor(center.latitude, center.longitude), cell);
  const neighbors = neighborKeys(cell.row, cell.column, 1);
  assert.equal(neighbors.length, 6);
  assert.ok(neighbors.includes(cellKey(cell.row, cell.column, 0)));
  assert.equal(neighborKeys(cell.row, cell.column, 0).length, 5);
  // banded grid: rows in one band share column edges, so the cell north of a cell keeps its column (straight walls).
  const bandStart = Math.floor(cell.row / ROWS_PER_BAND) * ROWS_PER_BAND;
  const longitudeInCell = cellCenter(bandStart, cell.column).longitude;
  for (const row of [bandStart, bandStart + 1, bandStart + ROWS_PER_BAND - 1]) assert.equal(columnForLongitude(row, longitudeInCell), cell.column);

  // anonymous names: new players get "AdjectiveAnimal42", never the old "guest-" form
  assert.match(anonymousName(), /^[A-Z][a-z]+[A-Z][a-z]+\d{1,2}$/);
  assert.ok(!(await ensureGuest(randomUUID())).displayName.startsWith("guest-"));

  // profanity
  assert.equal(maskProfanity("what the Fuck"), "what the ****");

  // placement against a fresh database
  const newActor = () => ensureGuest(randomUUID());
  const codeOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error) => (error instanceof ApiFailure ? error.code : Promise.reject(error)),
    );
  const place = (actor: Awaited<ReturnType<typeof newActor>>, latitude: number, longitude: number, level = 0) =>
    placeCube(actor, { latitude, longitude, level, colorIndex: 3 });

  // pricing: Midtown Manhattan is far pricier than Banff; activity only ever raises the price.
  const timesSquare = baseCost(40.758, -73.9855);
  const banff = baseCost(51.178, -115.571);
  assert.ok(timesSquare > 10 * banff, `Times Square ${timesSquare} vs Banff ${banff}`);
  assert.ok(banff < BASE_PLACE_COST && timesSquare < MAX_CREDITS);
  assert.equal(activityMultiplier(0, 0), 1);
  assert.ok(activityMultiplier(500, 0) === 2 && activityMultiplier(0, 60) === 2);

  // placement spends credits at the default earn rate; the bank itself is exercised directly below.
  const alice = await newActor();
  const bob = await newActor();
  assert.equal(await codeOf(place(alice, 10, 10)), "ok");
  assert.equal(await codeOf(place(alice, 10, 10.001)), "ok");
  assert.equal(await codeOf(place(bob, 10, 10)), "occupied");
  assert.equal(await codeOf(place(bob, 10, 10.001)), "occupied");

  const racers = await Promise.all([newActor(), newActor()]);
  const results = await Promise.all(racers.map((racer) => codeOf(place(racer, 20, 20))));
  assert.deepEqual(results.toSorted(), ["occupied", "ok"]);

  assert.equal(await codeOf(place(await newActor(), 30, 30, 5)), "ok", "cubes may float");
  assert.equal(await codeOf(place(await newActor(), 40, 40)), "ok");
  assert.equal(await codeOf(place(await newActor(), 40, 40, 1)), "ok");

  // tops: the stack at (40, 40) has levels 0 and 1, so its top is level 1; one entry per cell.
  const { tops } = await listTops(new URLSearchParams({ south: "39.99", west: "39.99", north: "40.01", east: "40.01" }));
  assert.equal(tops.length, 1);
  assert.equal(tops[0].level, 1);

  // credit bank: a rate of 0 seconds per base cost (dev) never runs out
  const instant = creditsPerSecondFor(0);
  const endless = await newActor();
  for (let spend = 0; spend < 5; spend += 1) assert.ok(await spendCredits(endless.key, MAX_CREDITS, instant));
  assert.equal((await readCreditBank(endless.key, instant)).credits, MAX_CREDITS);

  // credit bank: starts full, refuses to overdraw, earns BASE_PLACE_COST per 30 s
  const rate = creditsPerSecondFor(30);
  const spender = await newActor();
  assert.equal((await readCreditBank(spender.key, rate)).credits, MAX_CREDITS);
  assert.ok(await spendCredits(spender.key, MAX_CREDITS - 50, rate));
  assert.ok(!(await spendCredits(spender.key, 100, rate)));
  await query("update credit_banks set updated_at = updated_at - interval '30 seconds' where actor_key = $1", [spender.key]);
  const earned = (await readCreditBank(spender.key, rate)).credits;
  assert.ok(earned >= 150 && earned < 151, `earned ${earned}`);
  assert.ok(await spendCredits(spender.key, 150, rate));
  assert.ok(!(await spendCredits(spender.key, 100, rate)));

  // credit bank: concurrent spends that only one can afford yield exactly one success
  const lastSpend = await newActor();
  await spendCredits(lastSpend.key, MAX_CREDITS - 1000, rate);
  const concurrent = await Promise.all(Array.from({ length: 5 }, () => spendCredits(lastSpend.key, 800, rate)));
  assert.equal(concurrent.filter(Boolean).length, 1);

  // credit bank: a refund never exceeds MAX_CREDITS (missing row or full bank)
  const refunded = await newActor();
  await refundCredits(refunded.key, 500);
  await spendCredits(refunded.key, 100, rate);
  await refundCredits(refunded.key, 5000);
  assert.equal(Math.round((await readCreditBank(refunded.key, rate)).credits), MAX_CREDITS);

  // a drained bank cannot place, and the failure leaves no cube behind
  assert.equal(await codeOf(placeCube(spender, { latitude: 50, longitude: 50, level: 0, colorIndex: 1 })), "no_credits");

  // remove: ok, again -> not_found, the freed cell can be placed again, and the cursor feed reports it
  const builder = await newActor();
  const placed = await placeCube(builder, { latitude: 60, longitude: 60, level: 0, colorIndex: 2 });
  const remover = await newActor();
  const removedResult = await removeCube(remover, { cubeId: placed.cube.id });
  assert.equal(removedResult.cubeId, placed.cube.id);
  assert.equal(await codeOf(removeCube(remover, { cubeId: placed.cube.id })), "not_found");
  assert.equal(await codeOf(removeCube(remover, { cubeId: 0 })), "invalid");
  assert.equal(await codeOf(removeCube(remover, { cubeId: "1" })), "invalid");
  assert.equal(await codeOf(place(await newActor(), 60, 60)), "ok");
  const feed = await listCubes(new URLSearchParams({ south: "59.99", west: "59.99", north: "60.01", east: "60.01", since: "0" }));
  assert.ok(feed.removedIds.includes(placed.cube.id));
  assert.equal(feed.cubes.length, 1);

  const live = await query<{ count: number }>("select count(*)::int as count from cubes where removed_at is null");
  assert.equal(live[0].count, 7);

  // activity: a burst of placements in one ~1 km tile raises its price
  const before = await placementCost(45.005, 7.005);
  for (let level = 0; level < 30; level += 1) assert.equal(await codeOf(place(await newActor(), 45.005, 7.005, level)), "ok");
  const after = await placementCost(45.005, 7.005);
  assert.ok(after > before, `price ${before} -> ${after}`);
  assert.equal(await placementCost(45.015, 7.005), before, "the next tile over is unaffected");

  // teleport: hotspot is the tile with the most distinct builders (the 30-player burst above); random is some live cube
  const hotspot = await teleportTarget(new URLSearchParams({ kind: "hotspot" }));
  assert.ok(Math.abs(hotspot.latitude - 45.005) < 0.01 && Math.abs(hotspot.longitude - 7.005) < 0.01, `hotspot ${JSON.stringify(hotspot)}`);
  const random = await teleportTarget(new URLSearchParams({ kind: "random" }));
  const liveAtRandom = await query("select 1 from cubes where removed_at is null and latitude = $1 and longitude = $2", [random.latitude, random.longitude]);
  assert.ok(liveAtRandom.length > 0, "random lands on a live cube");
  assert.equal(await codeOf(teleportTarget(new URLSearchParams({ kind: "nowhere" }))), "invalid");
  // ghosts: shared with others (never echoed to the owner), removable only by the owner, gone after their lifetime, capped per player
  const { placeGhost, removeGhost } = await import("../lib/server/ghosts");
  const { GHOST_LIFETIME_SECONDS, MAX_LIVE_GHOSTS_PER_PLAYER } = await import("../lib/constants");
  const ghostBox = { south: "69.99", west: "69.99", north: "70.01", east: "70.01", ghosts: "1" };
  const ghostsSeenBy = async (viewerKey: string | null) => (await listCubes(new URLSearchParams(ghostBox), viewerKey)).ghosts ?? [];
  const ghostOwner = await newActor();
  const ghostViewer = await newActor();
  const shared = await placeGhost(ghostOwner, { latitude: 70, longitude: 70, level: 3, colorIndex: 4 });
  assert.deepEqual((await ghostsSeenBy(ghostViewer.key)).map((ghost) => ghost.id), [shared.id]);
  assert.equal((await ghostsSeenBy(ghostOwner.key)).length, 0, "owner does not get their own ghosts back");
  assert.equal((await ghostsSeenBy(null)).length, 1, "a visitor without a cookie sees shared ghosts");
  assert.equal((await listCubes(new URLSearchParams({ ...ghostBox, ghosts: "0" }))).ghosts, undefined);
  await removeGhost(ghostViewer, { ghostId: shared.id });
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 1, "someone else cannot remove it");
  await removeGhost(ghostOwner, { ghostId: shared.id });
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "the owner can");
  const stale = await placeGhost(ghostOwner, { latitude: 70, longitude: 70, level: 4, colorIndex: 4 });
  await query(`update ghosts set created_at = now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS + 1}) where id = $1`, [stale.id]);
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "expired ghosts are not listed");
  const spammer = await newActor();
  for (let ghost = 0; ghost < MAX_LIVE_GHOSTS_PER_PLAYER; ghost += 1) await placeGhost(spammer, { latitude: 71, longitude: 71, level: 0, colorIndex: 1 });
  assert.equal(await codeOf(placeGhost(spammer, { latitude: 71, longitude: 71, level: 0, colorIndex: 1 })), "rate_limited");

  // client ghost logic: fade, visibility filter, merging other players' ghosts
  const { createWorld, ghostOpacity, isGhostVisible, mergeForeignGhosts } = await import("../lib/client/worldSketch");
  const lifetimeMilliseconds = GHOST_LIFETIME_SECONDS * 1000;
  const fresh = { cube: { id: 0, row: 1, column: 1, level: 0, latitude: 0, longitude: 0, colorIndex: 0, creatorName: "", placedAt: "" }, placedAt: 0, mine: true, serverId: null };
  assert.equal(ghostOpacity(fresh, 1000), 1);
  assert.ok(Math.abs(ghostOpacity(fresh, lifetimeMilliseconds - 2500) - 0.5) < 1e-9, "half faded 2.5 s before the end");
  assert.equal(ghostOpacity(fresh, lifetimeMilliseconds), 0);
  const theirs = { ...fresh, mine: false };
  assert.deepEqual(
    (["none", "private", "public"] as const).map((mode) => [isGhostVisible(mode, fresh), isGhostVisible(mode, theirs)]),
    [[false, false], [true, false], [true, true]],
  );
  const world = createWorld({ latitude: 70, longitude: 70 }, 0);
  world.ghosts.set(cellKey(1, 1, 0), fresh);
  const foreign = { id: 9, row: 2, column: 2, level: 0, latitude: 70, longitude: 70, colorIndex: 3, ageMilliseconds: 4000 };
  mergeForeignGhosts(world, [foreign], 10_000);
  assert.equal(world.ghosts.get(cellKey(2, 2, 0))?.placedAt, 6000, "age is converted to the local clock");
  mergeForeignGhosts(world, [], 11_000);
  assert.ok(!world.ghosts.has(cellKey(2, 2, 0)) && world.ghosts.has(cellKey(1, 1, 0)), "gone from the server = gone; mine untouched");
  world.occupied.add(cellKey(2, 2, 0));
  mergeForeignGhosts(world, [foreign], 12_000);
  assert.ok(!world.ghosts.has(cellKey(2, 2, 0)), "a real cube in the slot wins");

  console.log("all checks passed");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    rmSync(directory, { recursive: true, force: true });
    process.exit();
  });
