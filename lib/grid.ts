/**
 * The global cube grid. The whole Earth is one grid: rows are equal slices of latitude,
 * grouped into bands of ROWS_PER_BAND rows (~1 km). Every row in a band is cut into columns
 * of the same width in degrees (sized for the band's middle latitude), so cells line up into
 * straight columns inside a band and are roughly CUBE_SIDE_METERS square on the ground. Server and client both use this,
 * so a cell key always means the same spot.
 */
import { CUBE_SIDE_METERS } from "./constants";

/** Meters per degree of latitude (and of longitude at the equator). Equirectangular approximation. */
export const METERS_PER_DEGREE = 111_320;

const LATITUDE_STEP_DEGREES = CUBE_SIDE_METERS / METERS_PER_DEGREE;

/** Rows that share one column width. Columns only shift at band edges (~1 km apart with 2 m cubes). */
export const ROWS_PER_BAND = 512;

export type Cell = { row: number; column: number };
export type LatLng = { latitude: number; longitude: number };

/** Returns the grid row that contains a latitude. */
export function rowForLatitude(latitude: number): number {
  return Math.floor((latitude + 90) / LATITUDE_STEP_DEGREES);
}

/** Returns the latitude at the middle of a grid row. */
export function rowCenterLatitude(row: number): number {
  return -90 + (row + 0.5) * LATITUDE_STEP_DEGREES;
}

/** Returns how many degrees of longitude one cell spans in a given row; the same for every row of a band. */
export function longitudeStepForRow(row: number): number {
  const bandMiddleRow = Math.floor(row / ROWS_PER_BAND) * ROWS_PER_BAND + ROWS_PER_BAND / 2;
  const cosine = Math.max(Math.cos((rowCenterLatitude(bandMiddleRow) * Math.PI) / 180), 1e-6);
  return CUBE_SIDE_METERS / (METERS_PER_DEGREE * cosine);
}

/** Returns the grid column that contains a longitude within a row. */
export function columnForLongitude(row: number, longitude: number): number {
  return Math.floor((longitude + 180) / longitudeStepForRow(row));
}

/** Returns the grid cell that contains a point. */
export function cellFor(latitude: number, longitude: number): Cell {
  const row = rowForLatitude(latitude);
  return { row, column: columnForLongitude(row, longitude) };
}

/** Returns the center point of a grid cell. */
export function cellCenter(row: number, column: number): LatLng {
  return {
    latitude: rowCenterLatitude(row),
    longitude: -180 + (column + 0.5) * longitudeStepForRow(row),
  };
}

/** Builds the unique key for one cube slot: grid cell plus stack level. */
export function cellKey(row: number, column: number, level: number): string {
  return `${row}:${column}:${level}`;
}

/**
 * Returns the keys of the up-to-6 face neighbours of a slot (east, west, north, south, above, below).
 * Used to check that a stacked cube touches something. ponytail: ignores the antimeridian wrap.
 */
export function neighborKeys(row: number, column: number, level: number): string[] {
  const { longitude } = cellCenter(row, column);
  const keys = [
    cellKey(row, column + 1, level),
    cellKey(row, column - 1, level),
    cellKey(row + 1, columnForLongitude(row + 1, longitude), level),
    cellKey(row - 1, columnForLongitude(row - 1, longitude), level),
    cellKey(row, column, level + 1),
  ];
  if (level > 0) keys.push(cellKey(row, column, level - 1));
  return keys;
}

/** Converts a point to meters east/north of an origin (flat-Earth approximation, fine within a few km). */
export function toLocalMeters(origin: LatLng, point: LatLng): { east: number; north: number } {
  const cosine = Math.cos((origin.latitude * Math.PI) / 180);
  return {
    east: (point.longitude - origin.longitude) * METERS_PER_DEGREE * cosine,
    north: (point.latitude - origin.latitude) * METERS_PER_DEGREE,
  };
}

/** Converts meters east/north of an origin back to a point. Inverse of toLocalMeters. */
export function fromLocalMeters(origin: LatLng, east: number, north: number): LatLng {
  const cosine = Math.cos((origin.latitude * Math.PI) / 180);
  return {
    latitude: origin.latitude + north / METERS_PER_DEGREE,
    longitude: origin.longitude + east / (METERS_PER_DEGREE * cosine),
  };
}
