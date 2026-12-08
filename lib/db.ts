import { Pool } from "@neondatabase/serverless";
import { PGlite } from "@electric-sql/pglite";
import { mkdirSync } from "node:fs";

type Row = Record<string, unknown>;

type Database = {
  query: (text: string, parameters?: unknown[]) => Promise<{ rows: Row[] }>;
  exec: (text: string) => Promise<void>;
};

const SCHEMA = `
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  password_hash text not null,
  display_name text not null,
  is_banned boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists guests (
  token uuid primary key,
  display_name text not null,
  claimed_by uuid references users (id),
  is_banned boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists cubes (
  id bigserial primary key,
  cell_key text not null,
  "row" bigint not null,
  column_index bigint not null,
  level smallint not null,
  latitude double precision not null,
  longitude double precision not null,
  color_index smallint not null,
  user_id uuid references users (id),
  guest_token uuid references guests (token),
  placed_at timestamptz not null default now(),
  removed_at timestamptz
);
create unique index if not exists cubes_live_cell on cubes (cell_key) where removed_at is null;
create index if not exists cubes_live_position on cubes (latitude, longitude) where removed_at is null;
create index if not exists cubes_removed_at on cubes (removed_at) where removed_at is not null;
-- cooldowns is now only the chat rate limit (placement uses credit_banks).
create table if not exists cooldowns (
  actor_key text primary key,
  next_allowed_at timestamptz not null
);
alter table cubes add column if not exists removed_by text;
-- paid_credits: what placing the cube cost, refunded by an undo (null on cubes placed before undo existed).
alter table cubes add column if not exists paid_credits double precision;
-- name_chosen: the player set their own name. Every name they did not choose (old "SwiftOtter42" style ones) becomes
-- Guest + 6 digits; this only touches rows that still need it, so it is a no-op after the first run.
alter table guests add column if not exists name_chosen boolean not null default false;
-- last_seen_at: last request from this player (refreshed at most every 30 s); "online" for likes means seen in the last 2 minutes.
alter table guests add column if not exists last_seen_at timestamptz;
-- network: a salted hash of the network the player was last seen on (see networkOf), never the raw IP.
alter table guests add column if not exists network text;
-- one like per player per cube
create table if not exists cube_likes (
  cube_id bigint not null references cubes (id),
  actor_key text not null,
  created_at timestamptz not null default now(),
  primary key (cube_id, actor_key)
);
update guests set display_name = 'Guest' || (100000 + floor(random() * 900000))::int
  where not name_chosen and display_name !~ '^Guest[0-9]{6}$';
create table if not exists credit_banks (
  actor_key text primary key,
  credits double precision not null,
  updated_at timestamptz not null
);
-- every placement (live or removed) by position and time, for the activity part of block pricing.
create index if not exists cubes_position_placed on cubes (latitude, longitude, placed_at);
-- shared ghost blocks: free blueprint blocks that expire after GHOST_LIFETIME_SECONDS (old rows are swept on insert).
create table if not exists ghosts (
  id bigserial primary key,
  actor_key text not null,
  "row" bigint not null,
  column_index bigint not null,
  level smallint not null,
  latitude double precision not null,
  longitude double precision not null,
  color_index smallint not null,
  created_at timestamptz not null default now()
);
create index if not exists ghosts_created_at on ghosts (created_at);
create index if not exists ghosts_actor_created on ghosts (actor_key, created_at);
create table if not exists chat_messages (
  id bigserial primary key,
  actor_key text not null,
  display_name text not null,
  is_guest boolean not null,
  body text not null,
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  type text not null,
  title text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  rules jsonb not null
);
create table if not exists reports (
  id bigserial primary key,
  actor_key text not null,
  target_type text not null,
  target_id bigint not null,
  reason text not null,
  created_at timestamptz not null default now(),
  status text not null default 'open'
);
`;

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * Fills an empty events table with the launch events: Times Square territory war,
 * and eight weekly Saturday Rush Hours. ponytail: count-then-insert can double-seed if two cold instances race.
 */
async function seedEvents(database: Database): Promise<void> {
  const existing = await database.query("select count(*)::int as count from events");
  if (Number(existing.rows[0].count) > 0) return;
  const now = Date.now();
  const weekEnd = new Date(now + 7 * DAY_MILLISECONDS).toISOString();
  const nowText = new Date(now).toISOString();
  const insert = (type: string, title: string, startsAt: string, endsAt: string, rules: object) =>
    database.query(
      "insert into events (type, title, starts_at, ends_at, rules) values ($1, $2, $3, $4, $5::jsonb)",
      [type, title, startsAt, endsAt, JSON.stringify(rules)],
    );
  const latitude = 40.758;
  const longitude = -73.9855;
  await insert("territory_wars", "Battle for Times Square", nowText, weekEnd, {
    name: "Times Square", south: latitude - 0.002, west: longitude - 0.002, north: latitude + 0.002, east: longitude + 0.002,
  });
  const today = new Date(now);
  const saturday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 20);
  let start = saturday + ((6 - today.getUTCDay() + 7) % 7) * DAY_MILLISECONDS;
  if (start + 60 * 60 * 1000 <= now) start += 7 * DAY_MILLISECONDS;
  for (let week = 0; week < 8; week += 1) {
    const startsAt = start + week * 7 * DAY_MILLISECONDS;
    await insert("rush_hour", "Rush Hour", new Date(startsAt).toISOString(), new Date(startsAt + 60 * 60 * 1000).toISOString(), {
      cooldownSeconds: 5,
    });
  }
}

/** Opens the database: Neon Postgres when DATABASE_URL is set, otherwise an on-disk PGlite database so local dev needs no setup. */
async function openDatabase(): Promise<Database> {
  let database: Database;
  if (process.env.DATABASE_URL) {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(SCHEMA);
    database = {
      query: async (text, parameters) => ({ rows: (await pool.query(text, parameters)).rows }),
      exec: async (text) => {
        await pool.query(text);
      },
    };
  } else {
    const directory = process.env.PGLITE_DIR ?? ".data/pglite";
    mkdirSync(directory, { recursive: true });
    const local = new PGlite(directory);
    await local.exec(SCHEMA);
    database = {
      query: async (text, parameters) => ({ rows: (await local.query(text, parameters)).rows as Row[] }),
      exec: async (text) => {
        await local.exec(text);
      },
    };
  }
  await seedEvents(database);
  return database;
}

const globalForDatabase = globalThis as unknown as { ourEarthDatabase?: Promise<Database> };

/** Runs one SQL statement and returns its rows; opens the database and creates tables on first use. */
export async function query<Result = Row>(text: string, parameters: unknown[] = []): Promise<Result[]> {
  globalForDatabase.ourEarthDatabase ??= openDatabase().catch((error) => {
    globalForDatabase.ourEarthDatabase = undefined; // do not cache a failed open
    throw error;
  });
  const database = await globalForDatabase.ourEarthDatabase;
  return (await database.query(text, parameters)).rows as Result[];
}
