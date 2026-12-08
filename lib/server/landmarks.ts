/**
 * The always-on half-price landmark: one famous place a day, in a fixed rotation that switches at midnight New York
 * time. Cubes within its radius cost LANDMARK_COST_MULTIPLIER of the normal price (see pricing.ts).
 */
import type { GameEvent, LandmarkRules } from "../types";

const RADIUS_METERS = 250;
/** The New York calendar day the rotation starts on: LANDMARKS[0] that day, LANDMARKS[1] the next, and so on, wrapping. */
const ROTATION_START_DAY = Date.UTC(2026, 11, 8);
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The rotation, in order. `heading` is the compass direction a teleport faces on arrival. */
export const LANDMARKS: LandmarkRules[] = [
  { name: "Times Square", latitude: 40.758, longitude: -73.9855, heading: 30 },
  { name: "the Eiffel Tower", latitude: 48.8584, longitude: 2.2945, heading: 0 },
  { name: "Shibuya Crossing", latitude: 35.6595, longitude: 139.7005, heading: 0 },
  { name: "the Colosseum", latitude: 41.8902, longitude: 12.4922, heading: 0 },
  { name: "the Sydney Opera House", latitude: -33.8568, longitude: 151.2153, heading: 0 },
  { name: "Big Ben", latitude: 51.5007, longitude: -0.1246, heading: 0 },
  { name: "the Golden Gate Bridge", latitude: 37.8199, longitude: -122.4783, heading: 0 },
  { name: "the Pyramids of Giza", latitude: 29.9792, longitude: 31.1342, heading: 0 },
  { name: "the Taj Mahal", latitude: 27.1751, longitude: 78.0421, heading: 0 },
  { name: "the Burj Khalifa", latitude: 25.1972, longitude: 55.2744, heading: 0 },
  { name: "Christ the Redeemer", latitude: -22.9519, longitude: -43.2105, heading: 0 },
  { name: "the Statue of Liberty", latitude: 40.6892, longitude: -74.0445, heading: 0 },
  { name: "Marina Bay Sands", latitude: 1.2834, longitude: 103.8607, heading: 0 },
  { name: "the Sagrada Família", latitude: 41.4036, longitude: 2.1744, heading: 0 },
  { name: "the Brandenburg Gate", latitude: 52.5163, longitude: 13.3777, heading: 0 },
  { name: "the CN Tower", latitude: 43.6426, longitude: -79.3871, heading: 0 },
  { name: "Machu Picchu", latitude: -13.1631, longitude: -72.545, heading: 0 },
].map((landmark) => ({ ...landmark, radiusMeters: RADIUS_METERS }));

const NEW_YORK_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const NEW_YORK_OFFSET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" });

/** Returns how many minutes New York is behind UTC at an instant: 300 in winter (EST), 240 in summer (EDT). */
function newYorkMinutesBehind(at: number): number {
  const offset = NEW_YORK_OFFSET.formatToParts(at).find((part) => part.type === "timeZoneName")?.value ?? "GMT-5"; // "GMT-5"
  return -Number(offset.replace("GMT", "") || 0) * 60;
}

/** Returns the UTC instant of midnight in New York on the calendar day that starts `utcMidnight` (a Date.UTC day). */
function newYorkMidnight(utcMidnight: number): number {
  return utcMidnight + newYorkMinutesBehind(utcMidnight + 12 * 60 * 60 * 1000) * 60 * 1000; // offset read at noon, clear of the 2 am DST switch
}

/** Returns today's half-price landmark as a live event, running from midnight to midnight New York time. */
export function landmarkOfTheDay(now = Date.now()): GameEvent & { type: "landmark_of_the_week" } {
  const [year, month, day] = NEW_YORK_DATE.format(now).split("-").map(Number);
  const today = Date.UTC(year, month - 1, day);
  const index = Math.round((today - ROTATION_START_DAY) / DAY_MILLISECONDS);
  const rules = LANDMARKS[((index % LANDMARKS.length) + LANDMARKS.length) % LANDMARKS.length];
  const isoDay = new Date(today).toISOString().slice(0, 10);
  return {
    id: `landmark-${isoDay}`,
    type: "landmark_of_the_week",
    title: `Half price at ${rules.name}`,
    startsAt: new Date(newYorkMidnight(today)).toISOString(),
    endsAt: new Date(newYorkMidnight(today + DAY_MILLISECONDS)).toISOString(),
    rules,
  };
}
