/** Backend self-check: pure logic plus placement and turn-bank rules against a throwaway PGlite database. Run with `pnpm check`. */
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
  const { listCubes, listTops, placeCube, removeCube } = await import("../lib/server/cubes");
  const { readTurnBank, refundTurn, spendTurn } = await import("../lib/server/turns");
  const { MAX_TURNS } = await import("../lib/constants");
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

  // placement runs with the default (dev) cooldown; the turn bank is exercised directly below with cooldown 30.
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

  // turn bank: cooldown 0 never runs out
  const endless = await newActor();
  for (let spend = 0; spend < MAX_TURNS + 5; spend += 1) assert.ok(await spendTurn(endless.key, 0));
  assert.equal((await readTurnBank(endless.key, 0)).turns, MAX_TURNS);
  assert.equal((await readTurnBank(endless.key, 0)).nextTurnAt, null);

  // turn bank: cooldown 30 gives 60 spends, the 61st fails, 30 s later one more works
  const spender = await newActor();
  assert.equal((await readTurnBank(spender.key, 30)).turns, MAX_TURNS);
  for (let spend = 0; spend < MAX_TURNS; spend += 1) assert.ok(await spendTurn(spender.key, 30), `spend ${spend + 1}`);
  assert.ok(!(await spendTurn(spender.key, 30)));
  const empty = await readTurnBank(spender.key, 30);
  assert.equal(empty.turns, 0);
  assert.ok(empty.nextTurnAt && Date.parse(empty.nextTurnAt) > Date.now() - 1000);
  await query("update turn_banks set updated_at = updated_at - interval '30 seconds' where actor_key = $1", [spender.key]);
  assert.ok(await spendTurn(spender.key, 30));
  assert.ok(!(await spendTurn(spender.key, 30)));

  // turn bank: concurrent spends with one turn left yield exactly one success
  const lastTurn = await newActor();
  for (let spend = 0; spend < MAX_TURNS - 1; spend += 1) await spendTurn(lastTurn.key, 30);
  const concurrent = await Promise.all(Array.from({ length: 5 }, () => spendTurn(lastTurn.key, 30)));
  assert.equal(concurrent.filter(Boolean).length, 1);

  // turn bank: a refund never exceeds MAX_TURNS (missing row or full bank)
  const refunded = await newActor();
  await refundTurn(refunded.key);
  await spendTurn(refunded.key, 30);
  await refundTurn(refunded.key);
  await refundTurn(refunded.key);
  assert.equal((await readTurnBank(refunded.key, 30)).turns, MAX_TURNS);
  assert.equal((await query<{ turns: number }>("select turns from turn_banks where actor_key = $1", [refunded.key]))[0].turns, MAX_TURNS);

  // dev cooldown is 0, so even a drained cooldown-30 bank can place (placement uses the current cooldown)
  assert.equal(await codeOf(placeCube(spender, { latitude: 50, longitude: 50, level: 0, colorIndex: 1 })), "ok");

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
  assert.equal(live[0].count, 8);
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
