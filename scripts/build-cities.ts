/**
 * Builds lib/server/cities.json, the city list block pricing reads. It exists so the pricing data can be regenerated
 * from GeoNames (CC BY 4.0): it keeps every city of 100k+ people and writes [latitude, longitude, city population
 * in thousands, country population in thousands] rows.
 * Run: pnpm exec tsx scripts/build-cities.ts <path to cities15000.txt> <path to countryInfo.txt>
 * (both from https://download.geonames.org/export/dump/).
 */
import { readFileSync, writeFileSync } from "node:fs";

const MIN_CITY_POPULATION = 100_000;
const [citiesPath, countriesPath] = process.argv.slice(2);
if (!citiesPath || !countriesPath) throw new Error("usage: build-cities.ts <cities15000.txt> <countryInfo.txt>");

const countryPopulation = new Map<string, number>();
for (const line of readFileSync(countriesPath, "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const columns = line.split("\t");
  countryPopulation.set(columns[0], Number(columns[7]));
}

const rows: [number, number, number, number][] = [];
for (const line of readFileSync(citiesPath, "utf8").split("\n")) {
  const columns = line.split("\t");
  const population = Number(columns[14]);
  if (!(population >= MIN_CITY_POPULATION)) continue;
  const thousands = (people: number) => Math.round(people / 1000);
  rows.push([Number(Number(columns[4]).toFixed(3)), Number(Number(columns[5]).toFixed(3)), thousands(population), thousands(countryPopulation.get(columns[8]) ?? 0)]);
}

writeFileSync(new URL("../lib/server/cities.json", import.meta.url), JSON.stringify(rows));
console.log(`wrote ${rows.length} cities`);
