/** Backend self-check: pure logic plus placement, pricing and credit-bank rules against a throwaway PGlite database. Run with `pnpm check`. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Ghost } from "../lib/types";

const directory = mkdtempSync(join(tmpdir(), "our-earth-check-"));
process.env.PGLITE_DIR = directory;
process.env.DATABASE_URL = "";

/** Runs every check in order; each assert throws on failure so the process exits non-zero. */
async function main() {
  const { cellCenter, cellFor, cellKey, columnForLongitude, neighborKeys, ROWS_PER_BAND } = await import("../lib/grid");
  const { guestName, ensureGuest, networkOf } = await import("../lib/session");
  const { maskProfanity } = await import("../lib/server/chat");
  const { listCubes, listTops, placeCube, removeCube, teleportTarget } = await import("../lib/server/cubes");
  const { awardCredits, creditsPerSecondFor, readCreditBank, refundCredits, spendCredits } = await import("../lib/server/credits");
  const { activityMultiplier, baseCost, placementCost } = await import("../lib/server/pricing");
  const { BASE_PLACE_COST, BLOCKS_FREE, MAX_CREDITS } = await import("../lib/constants");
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

  // names: new players are "Guest" + 6 digits and can pick their own; bad names are refused
  assert.match(guestName(), /^Guest\d{6}$/);
  const { setDisplayName } = await import("../lib/server/auth");
  const namer = await ensureGuest(randomUUID());
  assert.match(namer.displayName, /^Guest\d{6}$/);
  assert.equal((await setDisplayName(namer, { displayName: "  Ada   Builder " })).displayName, "Ada Builder");
  assert.equal((await ensureGuest(namer.guestToken!)).displayName, "Ada Builder", "the chosen name sticks");
  for (const displayName of ["ab", "x".repeat(21), "<script>", "shithead", 42]) {
    await assert.rejects(setDisplayName(namer, { displayName }), (error: unknown) => error instanceof ApiFailure && error.code === "invalid");
  }

  // networks: one per IPv4 address or IPv6 /64, hashed; forwarded lists use the first (client) address
  assert.equal(networkOf("203.0.113.7, 10.0.0.1"), networkOf("203.0.113.7"));
  assert.notEqual(networkOf("203.0.113.7"), networkOf("203.0.113.8"));
  assert.equal(networkOf("2001:db8:aa:bb:1:2:3:4"), networkOf("2001:DB8:aa:bb:9:9:9:9"), "same IPv6 /64");
  assert.notEqual(networkOf("2001:db8:aa:bb::1"), networkOf("2001:db8:aa:cc::1"));
  assert.equal(networkOf(null), null);
  assert.ok(!networkOf("203.0.113.7")!.includes("203"), "never the raw address");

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

  // weekly limited colors: 3 new vivid colors every Monday (UTC); old ones keep rendering but can no longer be placed
  const { availableColorIndices, colorHex, isColorAvailable, weekEndsAt, weekNumber, weeklyColorIndices, weeklyColors } = await import("../lib/colors");
  const monday = Date.UTC(2026, 11, 14);
  const thisWeek = weeklyColorIndices(monday);
  assert.deepEqual(weeklyColorIndices(monday - 1).map((index) => index + 3), thisWeek, "a new week moves on by three indices");
  assert.equal(weekEndsAt(monday), monday + 7 * 86_400_000);
  assert.equal(availableColorIndices(monday).length, 19);
  assert.ok(isColorAvailable(thisWeek[2], monday) && !isColorAvailable(thisWeek[2], weekEndsAt(monday)) && !isColorAvailable(-1, monday));
  for (let week = 0; week < 200; week += 1) {
    const colors = weeklyColors(week);
    assert.equal(new Set(colors).size, 3);
    for (const color of colors) {
      const [red, green, blue] = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
      const lightness = (Math.max(red, green, blue) + Math.min(red, green, blue)) / 510;
      assert.ok(/^#[0-9A-F]{6}$/.test(color) && lightness > 0.4 && lightness < 0.67, `week ${week}: ${color} is not near black or white`);
    }
  }
  assert.equal(colorHex(thisWeek[1]), weeklyColors(weekNumber(monday))[1], "an index always maps to that week's color");
  assert.equal(colorHex(5), "#E50000");

  // pricing: Midtown Manhattan is far pricier than Banff; activity only ever raises the price.
  const timesSquare = baseCost(40.758, -73.9855);
  const banff = baseCost(51.178, -115.571);
  assert.ok(timesSquare > 10 * banff, `Times Square ${timesSquare} vs Banff ${banff}`);
  assert.ok(banff < BASE_PLACE_COST && timesSquare < MAX_CREDITS);
  assert.equal(activityMultiplier(0, 0), 1);
  assert.ok(activityMultiplier(1000, 0) === 2 && activityMultiplier(0, 120) === 2);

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

  // credit bank: a refund restores the balance exactly; awards can overflow the cap, and an overflowed balance does not decay
  const refunded = await newActor();
  await spendCredits(refunded.key, 100, rate);
  await refundCredits(refunded.key, 100);
  assert.equal(Math.round((await readCreditBank(refunded.key, rate)).credits), MAX_CREDITS);
  await awardCredits(refunded.key, 3000, rate);
  await query("update credit_banks set updated_at = updated_at - interval '1 hour' where actor_key = $1", [refunded.key]);
  assert.equal(Math.round((await readCreditBank(refunded.key, rate)).credits), MAX_CREDITS + 3000);
  assert.ok(await spendCredits(refunded.key, 100, rate));
  assert.equal(Math.round((await readCreditBank(refunded.key, rate)).credits), MAX_CREDITS + 2900);
  const awardedNewcomer = await newActor();
  await awardCredits(awardedNewcomer.key, 10, rate);
  assert.equal(Math.round((await readCreditBank(awardedNewcomer.key, rate)).credits), MAX_CREDITS + 10, "no bank row yet = full, plus the award");

  // a drained bank cannot place (unless blocks are free), and the failure leaves no cube behind
  assert.equal(await codeOf(placeCube(spender, { latitude: 50, longitude: 50, level: 0, colorIndex: 1 })), BLOCKS_FREE ? "ok" : "no_credits");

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

  // undo: deleting your latest cube within 5 s is free and refunds the price paid then; otherwise removal is charged
  const undoer = await newActor();
  const undoPlaced = await placeCube(undoer, { latitude: 63, longitude: 63, level: 0, colorIndex: 1 });
  await query("update cubes set paid_credits = 123 where id = $1", [undoPlaced.cube.id]); // stands in for "the price has changed since"
  const undone = await removeCube(undoer, { cubeId: undoPlaced.cube.id });
  assert.equal(undone.refunded, 123, "refunds the stored price, not today's");
  // free mode never creates a bank row, so there is no balance to refund into
  if (!BLOCKS_FREE) assert.ok(Math.abs(undone.credits - (undoPlaced.credits + 123)) < 1, "free, plus the refund");
  const older = await placeCube(undoer, { latitude: 63, longitude: 63.001, level: 0, colorIndex: 1 });
  await placeCube(undoer, { latitude: 63, longitude: 63.002, level: 0, colorIndex: 1 });
  assert.equal((await removeCube(undoer, { cubeId: older.cube.id })).refunded, 0, "only the most recent cube");
  const tooLate = await placeCube(undoer, { latitude: 63, longitude: 63.003, level: 0, colorIndex: 1 });
  await query("update cubes set placed_at = placed_at - interval '6 seconds' where id = $1", [tooLate.cube.id]);
  assert.equal((await removeCube(undoer, { cubeId: tooLate.cube.id })).refunded, 0, "only within 5 s");
  const justPlaced = await placeCube(undoer, { latitude: 63, longitude: 63.004, level: 0, colorIndex: 1 });
  assert.equal((await removeCube(await newActor(), { cubeId: justPlaced.cube.id })).refunded, 0, "only your own");

  // kudos (likes): pay an online builder 6x the spot's current price, once per liker; never your own cube; nothing when offline
  const { likeCube } = await import("../lib/server/likes");
  const liked = await placeCube(builder, { latitude: 61, longitude: 61, level: 0, colorIndex: 2 });
  const builderBefore = (await readCreditBank(builder.key, rate)).credits;
  const fan = await newActor();
  const like = await likeCube(fan, { cubeId: liked.cube.id });
  assert.deepEqual(like, { creditsAwarded: 6 * (await placementCost(liked.cube.latitude, liked.cube.longitude)), builderOnline: true, usedToday: 1 });
  assert.ok((await readCreditBank(builder.key, rate)).credits >= builderBefore + like.creditsAwarded - 1, "the builder got paid");
  assert.equal(await codeOf(likeCube(fan, { cubeId: liked.cube.id })), "conflict", "one like per player");
  assert.equal(await codeOf(likeCube(builder, { cubeId: liked.cube.id })), "invalid", "not your own cube");
  assert.equal(await codeOf(likeCube(fan, { cubeId: placed.cube.id })), "not_found", "removed cubes cannot be liked");
  await query("update guests set last_seen_at = now() - interval '1 hour' where token = $1", [builder.guestToken]);
  assert.deepEqual(await likeCube(await newActor(), { cubeId: liked.cube.id }), { creditsAwarded: 0, builderOnline: false, usedToday: 1 });
  // daily cap: 5 likes per player per day, then 429 until midnight New York time
  const { LIKES_PER_DAY } = await import("../lib/constants");
  const heavyLiker = await newActor();
  const likeable = await Promise.all(
    Array.from({ length: LIKES_PER_DAY + 1 }, (_, index) => placeCube(builder, { latitude: 62, longitude: 62 + index * 0.001, level: 0, colorIndex: 3 })),
  );
  const counts = [];
  for (const { cube } of likeable.slice(0, LIKES_PER_DAY)) counts.push((await likeCube(heavyLiker, { cubeId: cube.id })).usedToday);
  assert.deepEqual(counts, [1, 2, 3, 4, 5], "counts up toward the daily limit");
  assert.equal(await codeOf(likeCube(heavyLiker, { cubeId: likeable[LIKES_PER_DAY].cube.id })), "rate_limited");
  await query("update cube_likes set created_at = created_at - interval '1 day' where actor_key = $1", [heavyLiker.key]);
  assert.equal((await likeCube(heavyLiker, { cubeId: likeable[LIKES_PER_DAY].cube.id })).builderOnline, false, "yesterday's likes do not count");

  const live = await query<{ count: number }>("select count(*)::int as count from cubes where removed_at is null");
  assert.equal(live[0].count, BLOCKS_FREE ? 16 : 15); // free mode lets the drained spender place too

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
  // place search: biggest matching city first, accents folded, a comma narrows by region or country
  const { searchPlaces } = await import("../lib/server/places");
  const firstPlace = (q: string) => searchPlaces(new URLSearchParams({ q })).places[0];
  assert.equal(firstPlace("new york")?.name, "New York City");
  assert.equal(firstPlace("sao pa")?.name, "São Paulo");
  assert.equal(firstPlace("banff")?.detail, "Alberta, Canada");
  assert.equal(firstPlace("paris, tex")?.detail, "Texas, United States");
  assert.equal(searchPlaces(new URLSearchParams({ q: "p" })).places.length, 0);

  // daily landmark: switches at midnight New York time (EST in winter, EDT in summer) and walks the rotation
  const { LANDMARKS, landmarkOfTheDay } = await import("../lib/server/landmarks");
  const firstDay = landmarkOfTheDay(Date.parse("2026-12-08T20:00:00Z"));
  assert.deepEqual([firstDay.rules.name, firstDay.startsAt, firstDay.endsAt], ["Times Square", "2026-12-08T05:00:00.000Z", "2026-12-09T05:00:00.000Z"]);
  assert.equal(landmarkOfTheDay(Date.parse("2026-12-09T04:59:59Z")).rules.name, "Times Square", "still Dec 8 in New York");
  assert.equal(landmarkOfTheDay(Date.parse("2026-12-09T05:00:00Z")).rules.name, LANDMARKS[1].name);
  assert.equal(landmarkOfTheDay(Date.parse("2026-12-08T20:00:00Z") + LANDMARKS.length * 86_400_000).rules.name, "Times Square", "wraps around");
  assert.equal(landmarkOfTheDay(Date.parse("2027-07-04T12:00:00Z")).startsAt, "2027-07-04T04:00:00.000Z", "EDT in summer");
  assert.equal(landmarkOfTheDay(Date.parse("2026-12-01T12:00:00Z")).rules.name, LANDMARKS.at(-7)!.name, "days before the start count backwards");

  // landmark event: half price inside its radius while it runs, normal price outside it
  const farFromEverything = { latitude: 64.5, longitude: -40 }; // Greenland ice: no cubes, so no activity
  const priceAt = (northOffset: number) => placementCost(farFromEverything.latitude + northOffset, farFromEverything.longitude);
  const [insideBefore, outsideBefore] = [await priceAt(0), await priceAt(0.01)]; // 0.01° north is ~1.1 km away
  assert.equal(insideBefore, Math.round(baseCost(farFromEverything.latitude, farFromEverything.longitude) / 2), "every price is halved");
  await query(
    "insert into events (type, title, starts_at, ends_at, rules) values ('landmark_of_the_week', 'Half price', now() - interval '1 minute', now() + interval '1 hour', $1::jsonb)",
    [JSON.stringify({ name: "Test", ...farFromEverything, heading: 0, radiusMeters: 250 })],
  );
  assert.equal(await priceAt(0), Math.round(insideBefore / 2), "half price inside the radius");
  assert.equal(await priceAt(0.01), outsideBefore, "full price outside it");

  // ghosts: shared with others (never echoed to the owner), removable only by the owner, gone after their lifetime, capped per player
  const { placeGhost, refreshGhosts, removeGhost } = await import("../lib/server/ghosts");
  const { GHOST_LIFETIME_SECONDS, MAX_LIVE_GHOSTS_PER_PLAYER } = await import("../lib/constants");
  const ghostBox = { south: "69.99", west: "69.99", north: "70.01", east: "70.01", ghosts: "1" };
  const ghostsSeenBy = async (viewerKey: string | null) => (await listCubes(new URLSearchParams(ghostBox), viewerKey)).ghosts ?? [];
  const ghostOwner = await newActor();
  const ghostViewer = await newActor();
  const shared = await placeGhost(ghostOwner, { latitude: 70, longitude: 70, level: 3, colorIndex: 4 });
  assert.deepEqual((await ghostsSeenBy(ghostViewer.key)).map((ghost) => [ghost.id, ghost.creatorName]), [[shared.id, ghostOwner.displayName]]);
  assert.deepEqual((await ghostsSeenBy(ghostOwner.key)).map((ghost) => ghost.mine), [true], "the owner gets their own back, marked mine");
  assert.deepEqual((await ghostsSeenBy(ghostViewer.key)).map((ghost) => ghost.mine), [false]);
  assert.equal((await ghostsSeenBy(null)).length, 1, "a visitor without a cookie sees shared ghosts");
  assert.equal((await listCubes(new URLSearchParams({ ...ghostBox, ghosts: "0" }))).ghosts, undefined);
  const delta = await listCubes(new URLSearchParams({ ...ghostBox, ghostsSince: String(shared.id) }), ghostViewer.key);
  assert.deepEqual([delta.ghosts, delta.liveGhosts?.map(([id]) => id)], [[], [shared.id]], "a delta lists ids only for known ghosts");
  await removeGhost(ghostViewer, { ghostId: shared.id });
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 1, "someone else cannot remove it");
  await removeGhost(ghostOwner, { ghostId: shared.id });
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "the owner can");
  const stale = await placeGhost(ghostOwner, { latitude: 70, longitude: 70, level: 4, colorIndex: 4 });
  await query(`update ghosts set created_at = now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS + 1}) where id = $1`, [stale.id]);
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "expired ghosts are not listed");
  // builder goes offline: their ghosts vanish at once, and are deleted (not brought back) when they return
  const leaver = await newActor();
  await placeGhost(leaver, { latitude: 70, longitude: 70, level: 6, colorIndex: 4 });
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 1);
  await query("update guests set last_seen_at = now() - interval '10 minutes' where token = $1", [leaver.guestToken]);
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "an offline builder's ghosts are hidden");
  await ensureGuest(leaver.guestToken!);
  assert.equal((await ghostsSeenBy(ghostViewer.key)).length, 0, "and stay gone when they come back");
  // refresh: restarts only the caller's own live ghosts
  const ageOf = async (ghostId: number) =>
    Number((await query<{ age: number }>("select extract(epoch from now() - created_at) as age from ghosts where id = $1", [ghostId]))[0].age);
  const aging = await placeGhost(ghostOwner, { latitude: 70, longitude: 70, level: 5, colorIndex: 4 });
  await query("update ghosts set created_at = now() - interval '10 seconds' where id = any($1::bigint[])", [[aging.id, stale.id]]);
  await refreshGhosts(ghostViewer, { ghostIds: [aging.id] });
  assert.ok((await ageOf(aging.id)) >= 9, "someone else cannot keep my ghost alive");
  await refreshGhosts(ghostOwner, { ghostIds: [aging.id, stale.id] });
  assert.ok((await ageOf(aging.id)) < 1, "the owner can");
  assert.equal(await codeOf(refreshGhosts(ghostOwner, { ghostIds: ["1"] })), "invalid");
  const spammer = await newActor();
  await query(
    `insert into ghosts (actor_key, "row", column_index, level, latitude, longitude, color_index)
     select $1, 0, 0, 0, 71, 71, 1 from generate_series(1, $2::int - 1)`,
    [spammer.key, MAX_LIVE_GHOSTS_PER_PLAYER],
  );
  await placeGhost(spammer, { latitude: 71, longitude: 71, level: 0, colorIndex: 1 }); // the last one that fits
  assert.equal(await codeOf(placeGhost(spammer, { latitude: 71, longitude: 71, level: 0, colorIndex: 1 })), "rate_limited");

  // client ghost logic: fade, visibility filter, merging other players' ghosts
  const { createWorld, ghostOpacity, isGhostVisible, mergeForeignGhosts, refreshConnectedGhosts } = await import("../lib/client/worldSketch");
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
  /** Merges a full ghost list, the way a poll without ghostsSince arrives. */
  const mergeGhosts = (ghosts: Ghost[], now: number) =>
    mergeForeignGhosts(world, ghosts.map((ghost): [number, number] => [ghost.id, ghost.ageMilliseconds]), ghosts, now);
  world.ghosts.set(cellKey(1, 1, 0), fresh);
  const foreign = { id: 9, row: 2, column: 2, level: 0, latitude: 70, longitude: 70, colorIndex: 3, ageMilliseconds: 4000, creatorName: "Ada", mine: false };
  mergeGhosts([foreign], 10_000);
  assert.equal(world.ghosts.get(cellKey(2, 2, 0))?.placedAt, 6000, "age is converted to the local clock");
  assert.equal(world.ghosts.get(cellKey(2, 2, 0))?.cube.creatorName, "Ada", "the builder's name comes along");
  mergeGhosts([], 11_000);
  assert.ok(!world.ghosts.has(cellKey(2, 2, 0)) && world.ghosts.has(cellKey(1, 1, 0)), "gone from the server = gone; mine untouched");
  world.occupied.add(cellKey(2, 2, 0));
  mergeGhosts([foreign], 12_000);
  assert.ok(!world.ghosts.has(cellKey(2, 2, 0)), "a real cube in the slot wins");
  world.occupied.delete(cellKey(2, 2, 0));
  mergeGhosts([foreign], 12_000);
  mergeGhosts([{ ...foreign, ageMilliseconds: 500 }], 13_000);
  assert.equal(world.ghosts.get(cellKey(2, 2, 0))?.placedAt, 12_500, "a restarted foreign ghost gets its new age");
  mergeForeignGhosts(world, [[9, 1000]], [], 15_000);
  assert.equal(world.ghosts.get(cellKey(2, 2, 0))?.placedAt, 14_000, "a delta poll updates ages without details");
  mergeGhosts([{ ...foreign, id: 10, row: 3, mine: true }], 14_000);
  assert.equal(world.ghosts.get(cellKey(3, 2, 0))?.mine, true, "my own ghosts come back after a reload");

  // structure refresh: my ghosts joined to the new block through my ghosts or real cubes restart; theirs and detached ones do not
  const structure = createWorld({ latitude: 70, longitude: 70 }, 0);
  const ghostAt = (row: number, mine: boolean, serverId: number) => {
    const ghost = { ...fresh, cube: { ...fresh.cube, row }, mine, serverId };
    structure.ghosts.set(cellKey(row, 0, 0), ghost);
    return ghost;
  };
  const touching = ghostAt(1, true, 101); // next to the new block at row 0
  const pastRealCube = ghostAt(3, true, 103); // joined through the real cube at row 2
  structure.occupied.add(cellKey(2, 0, 0));
  const pastTheirs = ghostAt(5, true, 105); // only joined through another player's ghost at row 4
  const otherPlayers = ghostAt(4, false, 104);
  const joined = refreshConnectedGhosts(structure, [{ row: 0, column: 0, level: 0 }], 50_000);
  assert.deepEqual(joined.sort(), [101, 103]);
  assert.deepEqual([touching, pastRealCube, pastTheirs, otherPlayers].map((ghost) => ghost.placedAt), [50_000, 50_000, 0, 0]);
  // corners count: a ghost touching only at a corner restarts, and so does one chained on through another corner
  const diagonal = createWorld({ latitude: 70, longitude: 70 }, 0);
  const ghostIn = (row: number, column: number, level: number, serverId: number) => {
    const ghost = { ...fresh, cube: { ...fresh.cube, row, column, level }, mine: true, serverId };
    diagonal.ghosts.set(cellKey(row, column, level), ghost);
    return ghost;
  };
  const corner = ghostIn(-1, 1, 1, 201);
  const chained = ghostIn(-2, 2, 2, 202);
  const gap = ghostIn(-2, 4, 2, 203); // two columns past the chain: not touching
  assert.deepEqual(refreshConnectedGhosts(diagonal, [{ row: 0, column: 0, level: 0 }], 60_000).sort(), [201, 202]);
  assert.deepEqual([corner, chained, gap].map((ghost) => ghost.placedAt), [60_000, 60_000, 0]);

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
