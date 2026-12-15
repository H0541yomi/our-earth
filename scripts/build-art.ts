/**
 * Places a block blueprint (from scripts/voxelize.py) in Our Earth as if players built it, by writing straight to the
 * database in DATABASE_URL. Builders are bot guests with player-like names; their tokens are kept in scripts/.bots.json
 * so `clean` can take everything back. The blueprint's front faces north at heading 0; --heading turns it (degrees clockwise).
 *
 *   pnpm exec tsx --env-file=<.env.local> scripts/build-art.ts <mode> [blueprint.json] [options]
 *   (or PGLITE_DIR=<dir> instead of --env-file, to try it on a local database)
 *   instant  <blueprint> --latitude L --longitude L [--heading D] [--bots 3] [--age-days 8] [--dry-run]
 *            bulk insert, backdated so the art does not raise the area's block price
 *   live     <blueprint> --latitude L --longitude L [--heading D] --bots N --seconds S
 *            N online bots build it bottom-up over S seconds, each in its own slice of the footprint
 *   crew     <blueprint> --latitude L --longitude L [--heading D] --url https://… --bots N
 *            N real clients place it through the game's HTTP API (POST /api/cubes, one player cookie each), every one in
 *            its own district, wandering its walls a few layers at a time in bursts and pauses like a person; needs no
 *            DATABASE_URL (the bots' tokens still go to the registry, so `clean` can take it back)
 *   ghost    <blueprint> --latitude L --longitude L [--heading D] --seconds S [--hold S]
 *            one online bot lays it as ghost blocks over S seconds, then stays online --hold more seconds
 *   clean    [--latitude L --longitude L --radius 100]
 *            removes every cube and ghost the registry's bots placed (only near the point when given)
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CUBE_SIDE_METERS, MAX_BUILD_HEIGHT_CUBES, ONLINE_SECONDS } from "../lib/constants";
import { query } from "../lib/db";
import { cellCenter, cellFor, cellKey, fromLocalMeters, METERS_PER_DEGREE } from "../lib/grid";

type Bot = { token: string; name: string };
type Placement = {
  key: string; row: number; column: number; level: number; latitude: number; longitude: number; colorIndex: number;
  east: number; north: number;
};

const REGISTRY_PATH = join(__dirname, ".bots.json");
const BOT_NAMES = [
  "mossbyte", "Kiri", "tofu_hands", "pixelfern", "nori.v", "glimmerjack", "Wren", "ozzy_builds", "lumen", "quietfox",
  "bramble", "Juno-7", "saltwater", "mika", "cobalt.moth", "peachpit", "Dax", "sunny_side", "tiderunner", "fennec",
  "Ines", "plumtree", "yuzu", "gravelhead", "Otto", "starling", "hazelnut", "brickwitch", "Remy", "cloudberry",
];
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const INSERT_CHUNK = 2000;

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    latitude: { type: "string" }, longitude: { type: "string" }, heading: { type: "string", default: "0" },
    bots: { type: "string", default: "3" }, url: { type: "string" }, seconds: { type: "string", default: "60" }, hold: { type: "string", default: "0" },
    "age-days": { type: "string", default: "8" }, radius: { type: "string", default: "100" }, "dry-run": { type: "boolean", default: false },
  },
});

/** Reads the bot registry (empty when the file does not exist yet). */
function readRegistry(): Bot[] {
  return existsSync(REGISTRY_PATH) ? JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) : [];
}

/** Returns a copy of a list in random order. */
function shuffled<Item>(items: Item[]): Item[] {
  return items.map((item) => ({ item, sort: Math.random() })).sort((first, second) => first.sort - second.sort).map(({ item }) => item);
}

/**
 * Returns count bots in random order, creating guest rows for new ones (and saving them to the registry) when the registry
 * has too few. New bots look like players who joined weeks ago and were last seen around ageDays ago.
 */
async function ensureBots(count: number, ageDays: number): Promise<Bot[]> {
  const registry = readRegistry();
  const unused = shuffled(BOT_NAMES.filter((name) => !registry.some((bot) => bot.name === name)));
  while (registry.length < count) {
    const name = unused.pop();
    if (!name) throw new Error(`at most ${BOT_NAMES.length} bots`);
    const bot = { token: randomUUID(), name };
    await query(
      `insert into guests (token, display_name, name_chosen, created_at, last_seen_at)
       values ($1, $2, true, now() - make_interval(days => $3), now() - make_interval(days => $4))`,
      [bot.token, bot.name, ageDays + 7 + Math.floor(Math.random() * 30), ageDays],
    );
    registry.push(bot);
    writeFileSync(REGISTRY_PATH, JSON.stringify(registry, null, 2) + "\n");
  }
  return shuffled(registry).slice(0, count);
}

/** Marks bots as just seen, so the game shows them online (and keeps their ghost blocks visible). */
async function markOnline(bots: Bot[]): Promise<void> {
  await query("update guests set last_seen_at = now() where token = any($1::uuid[])", [bots.map((bot) => bot.token)]);
}

/**
 * Maps blueprint blocks onto grid cells around the anchor's cell, turned by heading. Walks the world-aligned block offsets
 * and looks each one up in the blueprint, so turned art has no holes. ponytail: a footprint that crosses a grid band edge
 * (every ~1 km of latitude) can gain or lose a column there.
 */
function placementsFor(blocks: number[][], latitude: number, longitude: number, headingDegrees: number): Placement[] {
  const anchor = cellFor(latitude, longitude);
  const origin = cellCenter(anchor.row, anchor.column);
  const columns = new Map<string, number[][]>();
  for (const [east, north, up, colorIndex] of blocks) {
    if (up >= MAX_BUILD_HEIGHT_CUBES) continue;
    const position = `${east},${north}`;
    columns.set(position, [...(columns.get(position) ?? []), [up, colorIndex]]);
  }
  const reach = Math.ceil(Math.max(...blocks.map(([east, north]) => Math.hypot(east, north)))) + 1;
  const radians = (headingDegrees * Math.PI) / 180;
  const placements = new Map<string, Placement>();
  for (let east = -reach; east <= reach; east += 1) {
    for (let north = -reach; north <= reach; north += 1) {
      const blueprintEast = Math.round(east * Math.cos(radians) - north * Math.sin(radians));
      const blueprintNorth = Math.round(east * Math.sin(radians) + north * Math.cos(radians));
      const column = columns.get(`${blueprintEast},${blueprintNorth}`);
      if (!column) continue;
      const point = fromLocalMeters(origin, east * CUBE_SIDE_METERS, north * CUBE_SIDE_METERS);
      const cell = cellFor(point.latitude, point.longitude);
      const center = cellCenter(cell.row, cell.column);
      for (const [level, colorIndex] of column) {
        const key = cellKey(cell.row, cell.column, level);
        placements.set(key, { key, row: cell.row, column: cell.column, level, ...center, colorIndex, east, north });
      }
    }
  }
  return [...placements.values()];
}

/** Puts placements in a believable build order: bottom-up by layer, with a little jitter so layers overlap. */
function buildOrder(placements: Placement[]): Placement[] {
  return placements
    .map((placement) => ({ placement, sort: placement.level + Math.random() * 1.2 }))
    .sort((first, second) => first.sort - second.sort)
    .map(({ placement }) => placement);
}

/** Returns which of N bots builds a placement: the footprint is cut into N pie slices around its center. */
function botIndexFor(placement: Placement, botCount: number): number {
  const angle = Math.atan2(placement.north, placement.east) + Math.PI;
  return Math.min(Math.floor((angle / (2 * Math.PI)) * botCount), botCount - 1);
}

/** Inserts cubes for (placement, bot, placed time) rows, skipping cells that already hold a live cube. Returns how many landed. */
async function insertCubes(rows: { placement: Placement; bot: Bot; placedAt: Date }[]): Promise<number> {
  let inserted = 0;
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const result = await query(
      `insert into cubes (cell_key, "row", column_index, level, latitude, longitude, color_index, guest_token, placed_at)
       select * from unnest($1::text[], $2::bigint[], $3::bigint[], $4::smallint[], $5::float8[], $6::float8[], $7::smallint[], $8::uuid[], $9::timestamptz[])
       on conflict (cell_key) where removed_at is null do nothing returning id`,
      [
        chunk.map((row) => row.placement.key), chunk.map((row) => row.placement.row), chunk.map((row) => row.placement.column),
        chunk.map((row) => row.placement.level), chunk.map((row) => row.placement.latitude), chunk.map((row) => row.placement.longitude),
        chunk.map((row) => row.placement.colorIndex), chunk.map((row) => row.bot.token), chunk.map((row) => row.placedAt.toISOString()),
      ],
    );
    inserted += result.length;
  }
  return inserted;
}

/** Inserts one bot's ghost blocks for some placements (created now). */
async function insertGhosts(placements: Placement[], bot: Bot): Promise<void> {
  await query(
    `insert into ghosts (actor_key, "row", column_index, level, latitude, longitude, color_index)
     select 'g:' || $1, * from unnest($2::bigint[], $3::bigint[], $4::smallint[], $5::float8[], $6::float8[], $7::smallint[])`,
    [
      bot.token, placements.map((placement) => placement.row), placements.map((placement) => placement.column),
      placements.map((placement) => placement.level), placements.map((placement) => placement.latitude),
      placements.map((placement) => placement.longitude), placements.map((placement) => placement.colorIndex),
    ],
  );
}

/**
 * Plays timed items in real time: each second, hands every item whose time has come to `land`, and marks the bots online
 * at least every third of ONLINE_SECONDS. Items carry their time in seconds from the start.
 */
async function playOut<Item extends { at: number }>(items: Item[], bots: Bot[], land: (due: Item[]) => Promise<void>): Promise<void> {
  const started = Date.now();
  let lastSeen = -Infinity;
  let next = 0;
  while (next < items.length) {
    const elapsed = (Date.now() - started) / 1000;
    if (elapsed - lastSeen >= ONLINE_SECONDS / 3) {
      await markOnline(bots);
      lastSeen = elapsed;
    }
    const due: Item[] = [];
    while (next < items.length && items[next].at <= elapsed) due.push(items[next++]);
    if (due.length) await land(due);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** Keeps bots online for some seconds after the work is done. */
async function holdOnline(bots: Bot[], seconds: number): Promise<void> {
  for (let waited = 0; waited < seconds; waited += ONLINE_SECONDS / 3) {
    await markOnline(bots);
    await new Promise((resolve) => setTimeout(resolve, Math.min(ONLINE_SECONDS / 3, seconds - waited) * 1000));
  }
}

/** Returns the latitude/longitude box around placements, padded by one cube. */
function boxOf(placements: { latitude: number; longitude: number }[]) {
  const padding = CUBE_SIDE_METERS / METERS_PER_DEGREE;
  const latitudes = placements.map((placement) => placement.latitude);
  const longitudes = placements.map((placement) => placement.longitude);
  const longitudePadding = padding / Math.cos((latitudes[0] * Math.PI) / 180);
  return {
    south: Math.min(...latitudes) - padding, north: Math.max(...latitudes) + padding,
    west: Math.min(...longitudes) - longitudePadding, east: Math.max(...longitudes) + longitudePadding,
  };
}

/** Counts live cubes inside a box (anyone's). */
async function liveCubesIn(box: ReturnType<typeof boxOf>): Promise<number> {
  const rows = await query<{ count: number }>(
    "select count(*)::int as count from cubes where removed_at is null and latitude between $1 and $2 and longitude between $3 and $4",
    [box.south, box.north, box.west, box.east],
  );
  return Number(rows[0].count);
}

/** Splits placements into `count` districts of about equal size, by halving the footprint along its longer side (whole columns stay together). */
function districts(placements: Placement[], count: number): Placement[][] {
  if (count <= 1) return [placements];
  const easts = placements.map((placement) => placement.east);
  const norths = placements.map((placement) => placement.north);
  const alongEast = Math.max(...easts) - Math.min(...easts) >= Math.max(...norths) - Math.min(...norths);
  const coordinate = (placement: Placement) => (alongEast ? placement.east : placement.north);
  const sorted = [...placements].sort((first, second) => coordinate(first) - coordinate(second));
  const firstCount = Math.floor(count / 2);
  let cut = Math.round((sorted.length * firstCount) / count);
  while (cut < sorted.length && cut > 0 && coordinate(sorted[cut]) === coordinate(sorted[cut - 1])) cut += 1;
  return [...districts(sorted.slice(0, cut), firstCount), ...districts(sorted.slice(cut), count - firstCount)];
}

/**
 * Orders one district the way a person would build it: a few layers at a time from the ground up, and inside those layers
 * a wandering walk to a near unbuilt block (one of the three nearest, so the path is not machine-perfect).
 * ponytail: O(n²) per band of layers, fine for a few thousand blocks per builder.
 */
function humanOrder(placements: Placement[]): Placement[] {
  const LAYERS_PER_BAND = 3;
  const bands = new Map<number, Placement[]>();
  for (const placement of placements) {
    const band = Math.floor(placement.level / LAYERS_PER_BAND);
    bands.set(band, [...(bands.get(band) ?? []), placement]);
  }
  const ordered: Placement[] = [];
  for (const band of [...bands.keys()].sort((first, second) => first - second)) {
    const left = bands.get(band)!;
    let at = ordered.at(-1) ?? left[Math.floor(Math.random() * left.length)];
    while (left.length) {
      const distance = (placement: Placement) => Math.hypot(placement.east - at.east, placement.north - at.north, 1.5 * (placement.level - at.level));
      const nearest = left.map((placement, index) => ({ index, distance: distance(placement) })).sort((first, second) => first.distance - second.distance);
      const pick = nearest[Math.floor(Math.random() * Math.min(3, nearest.length))].index;
      at = left.splice(pick, 1)[0];
      ordered.push(at);
    }
  }
  return ordered;
}

/** Seconds a builder waits before its next block: quick taps inside a burst, then a breather, now and then a long look around. */
function humanGapSeconds(state: { burstLeft: number }): number {
  if (state.burstLeft > 0) {
    state.burstLeft -= 1;
    return 0.2 + Math.random() * 0.5;
  }
  state.burstLeft = 3 + Math.floor(Math.random() * 8);
  const roll = Math.random();
  return roll < 0.7 ? 0.8 + Math.random() * 2.2 : roll < 0.95 ? 3 + Math.random() * 4 : 10 + Math.random() * 10;
}

/** Gets (or makes) count named bot players through the HTTP API: a fresh token is a new guest, and POST /api/me names it. */
async function ensureApiBots(url: string, count: number): Promise<Bot[]> {
  const registry = readRegistry();
  const unused = shuffled(BOT_NAMES.filter((name) => !registry.some((bot) => bot.name === name)));
  while (registry.length < count) {
    const name = unused.pop();
    if (!name) throw new Error(`at most ${BOT_NAMES.length} bots`);
    const bot = { token: randomUUID(), name };
    const response = await fetch(`${url}/api/me`, {
      method: "POST", headers: { "content-type": "application/json", cookie: `gp_guest=${bot.token}` }, body: JSON.stringify({ displayName: name }),
    });
    if (!response.ok) throw new Error(`naming ${name}: ${response.status} ${await response.text()}`);
    registry.push(bot);
    writeFileSync(REGISTRY_PATH, JSON.stringify(registry, null, 2) + "\n");
  }
  return shuffled(registry).slice(0, count);
}

/** Runs one builder: places its blocks in order through POST /api/cubes at a human pace, counting results into progress. */
async function crewMember(url: string, bot: Bot, placements: Placement[], progress: { placed: number; taken: number; failed: number }): Promise<void> {
  const state = { burstLeft: 0 };
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 8000)); // people do not all start on the same second
  for (const placement of placements) {
    const body = JSON.stringify({ latitude: placement.latitude, longitude: placement.longitude, level: placement.level, colorIndex: placement.colorIndex });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(`${url}/api/cubes`, { method: "POST", headers: { "content-type": "application/json", cookie: `gp_guest=${bot.token}` }, body });
        if (response.ok) progress.placed += 1;
        else if (response.status === 409) progress.taken += 1;
        else if (attempt === 2) progress.failed += 1;
        else continue;
        break;
      } catch {
        if (attempt === 2) progress.failed += 1;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, humanGapSeconds(state) * 1000));
  }
}

/** Builds a blueprint with N API clients at once and prints progress every 30 seconds. */
async function crew(url: string, placements: Placement[], botCount: number): Promise<number> {
  const bots = await ensureApiBots(url, botCount);
  const plans = districts(placements, bots.length).map(humanOrder);
  plans.forEach((plan, index) => console.log(`  ${bots[index].name}: ${plan.length} blocks`));
  const progress = { placed: 0, taken: 0, failed: 0 };
  const started = Date.now();
  const timer = setInterval(() => {
    const minutes = (Date.now() - started) / 60_000;
    console.log(`${minutes.toFixed(1)} min: placed ${progress.placed}, taken ${progress.taken}, failed ${progress.failed} of ${placements.length}`);
  }, 30_000);
  await Promise.all(plans.map((plan, index) => crewMember(url, bots[index], plan, progress)));
  clearInterval(timer);
  console.log(`failed ${progress.failed}, taken ${progress.taken}`);
  return progress.placed;
}

/** Removes every cube and ghost placed by the registry's bots, optionally only within --radius meters of a point. */
async function clean(): Promise<void> {
  const tokens = readRegistry().map((bot) => bot.token);
  let filter = "";
  const parameters: unknown[] = [tokens];
  if (options.latitude !== undefined && options.longitude !== undefined) {
    const latitude = Number(options.latitude);
    const longitude = Number(options.longitude);
    const latitudeSpan = Number(options.radius) / METERS_PER_DEGREE;
    const longitudeSpan = latitudeSpan / Math.cos((latitude * Math.PI) / 180);
    filter = " and latitude between $2 and $3 and longitude between $4 and $5";
    parameters.push(latitude - latitudeSpan, latitude + latitudeSpan, longitude - longitudeSpan, longitude + longitudeSpan);
  }
  const removed = await query(
    `update cubes set removed_at = now(), removed_by = 'g:' || guest_token::text
     where removed_at is null and guest_token = any($1::uuid[])${filter} returning id`,
    parameters,
  );
  const ghosts = await query(
    `delete from ghosts where actor_key = any(select 'g:' || token from unnest($1::text[]) as token)${filter} returning id`,
    parameters,
  );
  console.log(`clean: removed ${removed.length} cubes and ${ghosts.length} ghosts placed by ${tokens.length} bots`);
}

/** Reads the options, places (or cleans) the art, and prints a summary. */
async function main(): Promise<void> {
  // without DATABASE_URL, lib/db would quietly use a local database; allow that only when asked for (PGLITE_DIR, for testing)
  const [mode, blueprintPath] = positionals;
  if (mode !== "crew" && !process.env.DATABASE_URL && !process.env.PGLITE_DIR) throw new Error("DATABASE_URL is not set; pass --env-file=<path to .env.local> to tsx");
  if (mode === "clean") return clean();
  if (!["instant", "live", "crew", "ghost"].includes(mode) || !blueprintPath || options.latitude === undefined || options.longitude === undefined) {
    throw new Error("usage: build-art.ts instant|live|crew|ghost <blueprint.json> --latitude L --longitude L [options], or build-art.ts clean");
  }
  const blocks: number[][] = JSON.parse(readFileSync(blueprintPath, "utf8")).blocks;
  const placements = buildOrder(placementsFor(blocks, Number(options.latitude), Number(options.longitude), Number(options.heading)));
  const box = boxOf(placements);
  console.log(`${placements.length} blocks over levels 0-${Math.max(...placements.map((placement) => placement.level))}`);
  console.log(`box: south ${box.south.toFixed(6)} west ${box.west.toFixed(6)} north ${box.north.toFixed(6)} east ${box.east.toFixed(6)}`);
  if (mode !== "crew") console.log(`live cubes already in the box: ${await liveCubesIn(box)}`);
  if (options["dry-run"]) return;

  const seconds = Number(options.seconds);
  const ageDays = Number(options["age-days"]);
  let placed = 0;
  if (mode === "instant") {
    const bots = await ensureBots(Number(options.bots), ageDays);
    const finished = Date.now() - ageDays * DAY_MILLISECONDS;
    // spread over the hour before `finished`, in build order, so it reads as an afternoon's work
    placed = await insertCubes(placements.map((placement, index) => ({
      placement, bot: bots[botIndexFor(placement, bots.length)], placedAt: new Date(finished - (1 - index / placements.length) * 3_600_000),
    })));
  } else if (mode === "live") {
    const bots = await ensureBots(Number(options.bots), 0);
    const items = placements.map((placement, index) => ({ placement, bot: bots[botIndexFor(placement, bots.length)], at: (index / placements.length) * seconds }));
    await playOut(items, bots, async (due) => {
      placed += await insertCubes(due.map(({ placement, bot }) => ({ placement, bot, placedAt: new Date() })));
    });
  } else if (mode === "crew") {
    if (!options.url) throw new Error("crew needs --url (the game's address, e.g. http://localhost:3000)");
    placed = await crew(options.url.replace(/\/$/, ""), placements, Number(options.bots));
  } else {
    const [bot] = await ensureBots(1, 0);
    const items = placements.map((placement, index) => ({ placement, at: (index / placements.length) * seconds }));
    await playOut(items, [bot], async (due) => {
      await insertGhosts(due.map(({ placement }) => placement), bot);
      placed += due.length;
    });
    await holdOnline([bot], Number(options.hold));
  }
  console.log(`${mode}: placed ${placed}, skipped ${placements.length - placed} (cell already taken)`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
