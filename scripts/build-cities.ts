/**
 * Builds the two GeoNames-derived data files (GeoNames, CC BY 4.0), so they can be regenerated:
 * - lib/server/cities.json, which block pricing reads: every city of 100k+ people as [latitude, longitude,
 *   city population in thousands, country population in thousands].
 * - lib/server/places.json, which place search reads: every town of 5k+ people as [name, region, country, latitude,
 *   longitude], biggest first.
 * Run: pnpm exec tsx scripts/build-cities.ts <cities5000.txt> <countryInfo.txt> <admin1CodesASCII.txt>
 * (all from https://download.geonames.org/export/dump/).
 */
import { readFileSync, writeFileSync } from "node:fs";

const MIN_PRICING_CITY_POPULATION = 100_000;
const [citiesPath, countriesPath, regionsPath] = process.argv.slice(2);
if (!citiesPath || !countriesPath || !regionsPath) throw new Error("usage: build-cities.ts <cities5000.txt> <countryInfo.txt> <admin1CodesASCII.txt>");

/** Returns the tab-separated rows of a GeoNames file, skipping blank and comment lines. */
function rowsOf(path: string): string[][] {
  return readFileSync(path, "utf8").split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split("\t"));
}

const countries = new Map(rowsOf(countriesPath).map((columns) => [columns[0], { name: columns[4], population: Number(columns[7]) }]));
const regions = new Map(rowsOf(regionsPath).map((columns) => [columns[0], columns[1]]));

const pricing: [number, number, number, number][] = [];
const places: { row: [string, string, string, number, number]; population: number }[] = [];
for (const columns of rowsOf(citiesPath)) {
  const population = Number(columns[14]);
  const latitude = Number(Number(columns[4]).toFixed(4));
  const longitude = Number(Number(columns[5]).toFixed(4));
  const country = countries.get(columns[8]);
  places.push({ row: [columns[1], regions.get(`${columns[8]}.${columns[10]}`) ?? "", country?.name ?? "", latitude, longitude], population });
  if (!(population >= MIN_PRICING_CITY_POPULATION)) continue;
  const thousands = (people: number) => Math.round(people / 1000);
  pricing.push([Number(Number(columns[4]).toFixed(3)), Number(Number(columns[5]).toFixed(3)), thousands(population), thousands(country?.population ?? 0)]);
}
places.sort((first, second) => second.population - first.population);

writeFileSync(new URL("../lib/server/cities.json", import.meta.url), JSON.stringify(pricing));
writeFileSync(new URL("../lib/server/places.json", import.meta.url), JSON.stringify(places.map((place) => place.row)));
console.log(`wrote ${pricing.length} pricing cities and ${places.length} searchable places`);
