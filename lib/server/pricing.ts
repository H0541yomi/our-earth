/**
 * Block pricing: what one cube costs at a spot. Base cost is BASE_PLACE_COST scaled by the country's population and by
 * nearby big cities (Midtown Manhattan ~1,290, Banff ~80), then multiplied by how busy the spot's ~1 km tile has been:
 * simple moving averages of blocks per day (last 7 days) and blocks per hour (last 6 hours). Capped at MAX_CREDITS so
 * a full bank can always buy one cube. Near today's landmark (or another running landmark event) the capped price is
 * multiplied by LANDMARK_COST_MULTIPLIER, and every price by PLACE_COST_MULTIPLIER.
 */
import { BASE_PLACE_COST, LANDMARK_COST_MULTIPLIER, MAX_CREDITS, PLACE_COST_MULTIPLIER } from "../constants";
import type { LandmarkRules } from "../types";
import { landmarkOfTheDay } from "./landmarks";
import { query } from "../db";
import { METERS_PER_DEGREE } from "../grid";
import cities from "./cities.json";

/** [latitude, longitude, city population in thousands, country population in thousands]; built by scripts/build-cities.ts. */
const CITIES = cities as [number, number, number, number][];

/** Country factor = (population / this)^0.25, clamped: ~1.36 for the US, ~0.8 for Canada, ~1.9 for India. */
const COUNTRY_REFERENCE_THOUSANDS = 100_000;
const COUNTRY_FACTOR_MIN = 0.5;
const COUNTRY_FACTOR_MAX = 2;
/** A city adds up to CITY_WEIGHT * sqrt(millions) to the multiplier at its center, fading over sqrt(millions) * this many km. */
const CITY_WEIGHT = 3;
const CITY_RADIUS_KILOMETERS_PER_SQRT_MILLION = 8;

/** Activity is counted per tile of this many degrees (~1.1 km north-south). */
export const ACTIVITY_TILE_DEGREES = 0.01;
export const DAILY_WINDOW_DAYS = 7;
export const HOURLY_WINDOW_HOURS = 6;
/** Each of these rates adds +1x to the cost: 1,000 blocks/day averaged over a week, or 120 blocks/hour averaged over 6 hours. */
const BLOCKS_PER_DAY_FOR_DOUBLE = 1000;
const BLOCKS_PER_HOUR_FOR_DOUBLE = 120;

/** Returns the ground distance in km between two points. ponytail: flat-Earth approximation, fine at city scale. */
function distanceKilometers(latitude: number, longitude: number, otherLatitude: number, otherLongitude: number): number {
  const longitudeDelta = ((otherLongitude - longitude + 540) % 360) - 180; // shortest way round the antimeridian
  const east = longitudeDelta * Math.cos((((latitude + otherLatitude) / 2) * Math.PI) / 180);
  return (Math.hypot(east, otherLatitude - latitude) * METERS_PER_DEGREE) / 1000;
}

/**
 * Returns the location part of the price: BASE_PLACE_COST x country factor x (1 + strongest nearby city boost).
 * The country is the nearest 100k+ city's. ponytail: linear scan of ~6k cities per call and no borders, so a spot near
 * a border can borrow the neighbour's population; add a grid index or country polygons if either matters.
 */
export function baseCost(latitude: number, longitude: number): number {
  let nearestKilometers = Infinity;
  let countryThousands = 0;
  let cityBoost = 0;
  for (const [cityLatitude, cityLongitude, cityThousands, cityCountryThousands] of CITIES) {
    const kilometers = distanceKilometers(latitude, longitude, cityLatitude, cityLongitude);
    if (kilometers < nearestKilometers) {
      nearestKilometers = kilometers;
      countryThousands = cityCountryThousands;
    }
    const sqrtMillions = Math.sqrt(cityThousands / 1000);
    const radius = CITY_RADIUS_KILOMETERS_PER_SQRT_MILLION * sqrtMillions;
    cityBoost = Math.max(cityBoost, CITY_WEIGHT * sqrtMillions * Math.exp(-((kilometers / radius) ** 2)));
  }
  const countryFactor = Math.min(COUNTRY_FACTOR_MAX, Math.max(COUNTRY_FACTOR_MIN, (countryThousands / COUNTRY_REFERENCE_THOUSANDS) ** 0.25));
  return BASE_PLACE_COST * countryFactor * (1 + cityBoost);
}

/** Returns the activity part of the price from the two moving averages: 1 + perDay/1000 + perHour/120. */
export function activityMultiplier(blocksPerDay: number, blocksPerHour: number): number {
  return 1 + blocksPerDay / BLOCKS_PER_DAY_FOR_DOUBLE + blocksPerHour / BLOCKS_PER_HOUR_FOR_DOUBLE;
}

/** Counts placements (including since-removed ones) in a point's activity tile and returns the two moving averages. */
async function tileActivity(latitude: number, longitude: number): Promise<{ blocksPerDay: number; blocksPerHour: number }> {
  const south = Math.floor(latitude / ACTIVITY_TILE_DEGREES) * ACTIVITY_TILE_DEGREES;
  const west = Math.floor(longitude / ACTIVITY_TILE_DEGREES) * ACTIVITY_TILE_DEGREES;
  const rows = await query<{ week: number; recent: number }>(
    `select count(*)::int as week,
       count(*) filter (where placed_at > now() - make_interval(hours => ${HOURLY_WINDOW_HOURS}))::int as recent
     from cubes where latitude >= $1 and latitude < $2 and longitude >= $3 and longitude < $4
       and placed_at > now() - make_interval(days => ${DAILY_WINDOW_DAYS})`,
    [south, south + ACTIVITY_TILE_DEGREES, west, west + ACTIVITY_TILE_DEGREES],
  );
  return { blocksPerDay: Number(rows[0].week) / DAILY_WINDOW_DAYS, blocksPerHour: Number(rows[0].recent) / HOURLY_WINDOW_HOURS };
}

/** Returns LANDMARK_COST_MULTIPLIER when a point is inside today's landmark or a running landmark event's radius, else 1. */
async function landmarkMultiplier(latitude: number, longitude: number): Promise<number> {
  const rows = await query<{ rules: LandmarkRules }>(
    "select rules from events where type = 'landmark_of_the_week' and starts_at <= now() and ends_at > now()",
  );
  const inside = [{ rules: landmarkOfTheDay().rules }, ...rows].some(({ rules }) => distanceKilometers(latitude, longitude, rules.latitude, rules.longitude) * 1000 <= (rules.radiusMeters ?? 0));
  return inside ? LANDMARK_COST_MULTIPLIER : 1;
}

/** Returns the whole-credit price of one cube at a point right now (never above MAX_CREDITS, at least 1). */
export async function placementCost(latitude: number, longitude: number): Promise<number> {
  const [{ blocksPerDay, blocksPerHour }, landmark] = await Promise.all([tileActivity(latitude, longitude), landmarkMultiplier(latitude, longitude)]);
  const price = Math.min(MAX_CREDITS, baseCost(latitude, longitude) * activityMultiplier(blocksPerDay, blocksPerHour));
  return Math.max(1, Math.round(price * landmark * PLACE_COST_MULTIPLIER));
}
