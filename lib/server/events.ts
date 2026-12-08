/** Events: reading what is active or upcoming, the current placement cooldown, Territory Wars standings, and admin creation. */
import { SECONDS_PER_BASE_COST } from "../constants";
import { query } from "../db";
import type { EventsResponse, GameEvent, LeaderboardEntry, TerritoryWarsRules } from "../types";
import { ApiFailure, isRecord } from "./http";
import { landmarkOfTheDay } from "./landmarks";

type EventRow = { id: string; type: GameEvent["type"]; title: string; starts_at: Date; ends_at: Date; rules: GameEvent["rules"] };

/** Converts a database event row to the API shape. */
function toEvent(row: EventRow): GameEvent {
  return { id: row.id, type: row.type, title: row.title, startsAt: new Date(row.starts_at).toISOString(), endsAt: new Date(row.ends_at).toISOString(), rules: row.rules } as GameEvent;
}

/** Returns the seconds it takes to earn one base-cost cube right now: an active Rush Hour's value if there is one, else the default. */
export async function currentCooldownSeconds(): Promise<number> {
  const rows = await query<{ seconds: number | null }>(
    "select min((rules->>'cooldownSeconds')::double precision) as seconds from events where type = 'rush_hour' and starts_at <= now() and ends_at > now()",
  );
  return rows[0].seconds === null ? SECONDS_PER_BASE_COST : Number(rows[0].seconds);
}

/** Returns the top 10 creators by live cubes placed inside a Territory Wars box during its time window. */
async function leaderboardFor(event: GameEvent & { type: "territory_wars" }): Promise<LeaderboardEntry[]> {
  const { south, west, north, east } = event.rules as TerritoryWarsRules;
  const rows = await query<{ display_name: string; cubes: number }>(
    `select max(coalesce(u.display_name, g.display_name)) as display_name, count(*)::int as cubes
     from cubes c left join users u on u.id = c.user_id left join guests g on g.token = c.guest_token
     where c.removed_at is null and c.latitude between $1 and $3 and c.longitude between $2 and $4
       and c.placed_at >= $5 and c.placed_at < $6
     group by coalesce(c.user_id::text, c.guest_token::text) order by cubes desc limit 10`,
    [south, west, north, east, event.startsAt, event.endsAt],
  );
  return rows.map((row) => ({ displayName: row.display_name, cubes: Number(row.cubes) }));
}

/** Builds the GET /api/events response: today's landmark, events active now or starting within 7 days, current cooldown, standings. */
export async function listEvents(): Promise<EventsResponse> {
  const rows = await query<EventRow>("select * from events where ends_at > now() and starts_at < now() + interval '7 days' order by starts_at");
  const events = [landmarkOfTheDay(), ...rows.map(toEvent)];
  const started = events.filter((event) => event.type === "territory_wars" && Date.parse(event.startsAt) <= Date.now());
  const leaderboards = await Promise.all(
    started.map(async (event) => ({ eventId: event.id, entries: await leaderboardFor(event as GameEvent & { type: "territory_wars" }) })),
  );
  return { events, cooldownSeconds: await currentCooldownSeconds(), leaderboards };
}

/** Returns true when every listed key of a record is a finite number. */
function finiteNumbers(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => typeof record[key] === "number" && Number.isFinite(record[key]));
}

/** Validates and inserts an admin-supplied event; throws 400 "invalid" on a malformed body. */
export async function createEvent(body: unknown): Promise<GameEvent> {
  if (!isRecord(body) || !isRecord(body.rules)) throw new ApiFailure(400, "invalid", "type, title, startsAt, endsAt, rules required");
  const { type, title, startsAt, endsAt, rules } = body;
  const rulesValid =
    (type === "rush_hour" && finiteNumbers(rules, ["cooldownSeconds"])) ||
    (type === "territory_wars" && typeof rules.name === "string" && finiteNumbers(rules, ["south", "west", "north", "east"])) ||
    (type === "landmark_of_the_week" && typeof rules.name === "string" && finiteNumbers(rules, ["latitude", "longitude", "heading", "radiusMeters"]));
  const start = typeof startsAt === "string" ? Date.parse(startsAt) : NaN;
  const end = typeof endsAt === "string" ? Date.parse(endsAt) : NaN;
  if (!rulesValid || typeof title !== "string" || !title.trim() || !(start < end)) throw new ApiFailure(400, "invalid", "invalid event");
  const rows = await query<EventRow>(
    "insert into events (type, title, starts_at, ends_at, rules) values ($1, $2, $3, $4, $5::jsonb) returning *",
    [type, title.trim(), new Date(start).toISOString(), new Date(end).toISOString(), JSON.stringify(rules)],
  );
  return toEvent(rows[0]);
}
