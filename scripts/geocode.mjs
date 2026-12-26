// Run by hand, once, after places were added to data/orlando.json or data/orlando-locations.json.
//   node scripts/geocode.mjs          looks up addresses that have no coordinates yet -> scripts/data/place-coords.json
//   node scripts/geocode.mjs --all    looks all of them up again
//   node scripts/geocode.mjs --sql    prints SQL that puts the coordinates on the shared places (to read, then run by hand)
// It never connects to a database. Only street addresses are sent, to OpenStreetMap's Nominatim, at most one a second
// (https://operations.osmfoundation.org/policies/nominatim/). Coordinates (c) OpenStreetMap contributors, ODbL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.join(import.meta.dirname, '..'), FILE = path.join(root, 'scripts/data/place-coords.json');
const json = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const AREA = { south: 27.9, north: 29.1, west: -82.1, east: -80.9 }; // around Orlando: anything else is a wrong match
const DISNEY = new Set(['32830', '32836', '34747']); // the resorts' mail and map zip codes differ

// Every shared address: location null = the restaurant's own, otherwise the area name of a further one.
export const addresses = () => [
  ...json('data/orlando.json').map(p => ({ name: p.name, location: null, address: p.address })),
  ...json('data/orlando-locations.json').map(l => ({ name: l.restaurant, location: l.name, address: l.address })),
];

const SHORT = { n: 'north', s: 'south', e: 'east', w: 'west', st: 'street', ave: 'avenue', rd: 'road', dr: 'drive', blvd: 'boulevard', pkwy: 'parkway', ln: 'lane', pl: 'place', trl: 'trail', hwy: 'highway' };
const plain = s => String(s ?? '').toLowerCase().replace(/\bn\.e\./g, 'northeast').replace(/[.']/g, '').replace(/^dr (?=\w)/, 'doctor ').split(/[^a-z0-9-]+/).filter(Boolean).map(w => SHORT[w] || w);
// '3201 Corrine Dr., #100, Orlando, FL 32803' -> its parts, without the suite
export function parse(address) {
  const m = /^(\d+)\s+([^,]+)(?:,.*)?,\s*([^,]+),\s*FL(?:\s+(\d{5}))?$/.exec(address);
  return m && { number: m[1], road: plain(m[2]).join(' '), city: m[3], zip: m[4] || '' };
}
// Only a hit on the building itself counts. The middle of a long road can be miles off, which is worse than no pin.
export function accept(want, hit) {
  const a = hit.address || {}, lat = Number(hit.lat), lng = Number(hit.lon);
  if (!(lat > AREA.south && lat < AREA.north && lng > AREA.west && lng < AREA.east)) return null;
  const numbers = String(a.house_number || '').split(/[;,]/).map(s => s.trim());
  if (!numbers.includes(want.number)) return null;
  // The same street and number exist in the next town: the zip code or the town has to agree.
  const town = [a.city, a.town, a.village].map(x => plain(x).join(' ')), zip = a.postcode?.slice(0, 5);
  if (want.zip !== zip && !town.includes(plain(want.city).join(' ')) && !(DISNEY.has(want.zip) && DISNEY.has(zip))) return null;
  const road = plain(a.road), skip = new Set(Object.values(SHORT));
  const side = words => words.find(w => ['north', 'south', 'east', 'west'].includes(w));
  const wanted = want.road.split(' ');
  if (!wanted.filter(w => !skip.has(w)).every(w => road.includes(w))) return null;
  if (side(wanted) && side(road) && side(wanted) !== side(road)) return null;
  return { lat: +lat.toFixed(6), lng: +lng.toFixed(6) };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function lookUp(address) {
  const w = parse(address);
  if (!w) return null;
  const tries = [`${w.number} ${w.road}, ${w.city}, FL ${w.zip}`.trim(), `${w.number} ${w.road}, ${w.city}, FL`, ...(w.zip ? [`${w.number} ${w.road}, FL ${w.zip}`] : [])];
  for (const q of new Set(tries)) {
    await sleep(1200);
    const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: '5', countrycodes: 'us' });
    const r = await fetch(url, { headers: { 'User-Agent': 'restaurant-guide-geocode-script/1.0 (one-time, run by hand)', 'Accept-Language': 'en' } });
    if (!r.ok) throw new Error(`Nominatim answered ${r.status}. Stopped; what was found so far is saved.`);
    const hits = (await r.json()).map(hit => ({ hit, at: accept(w, hit) })).filter(x => x.at);
    if (hits.some(x => Math.hypot(x.at.lat - hits[0].at.lat, x.at.lng - hits[0].at.lng) > 0.005)) return null; // two different buildings fit
    if (hits.length) return { ...hits[0].at, road: hits[0].hit.address.road, zip: hits[0].hit.address.postcode };
  }
  return null;
}

const lit = v => `'${v.replaceAll("'", "''")}'`;
export function toSql(rows) {
  const values = list => list.map(r => `  (${[r.name, ...(r.location ? [r.location] : [])].map(lit).join(', ')}, ${r.lat}, ${r.lng})`).join(',\n');
  const own = rows.filter(r => !r.location), more = rows.filter(r => r.location), city = `join tab.cities c on lower(c.name) = 'orlando' and lower(c.region) = 'fl'`;
  return `-- Printed by scripts/geocode.mjs --sql. Coordinates (c) OpenStreetMap contributors. Needs 20261226c_coordinates.sql. Safe to run again.
begin;
update tab.restaurants r set lat = v.lat, lng = v.lng
from (values
${values(own)}
) as v (name, lat, lng)
${city}
where r.city_id = c.id and r.is_seed and lower(r.name) = lower(v.name);
${more.length ? `
update tab.restaurant_locations l set lat = v.lat, lng = v.lng
from (values
${values(more)}
) as v (restaurant, name, lat, lng)
${city}
join tab.restaurants r on r.city_id = c.id and r.is_seed and lower(r.name) = lower(v.restaurant)
where l.restaurant_id = r.id and l.is_seed and lower(l.name) = lower(v.name);
` : ''}commit;
`;
}

async function main() {
  const known = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
  if (process.argv.includes('--sql')) return process.stdout.write(toSql(known));
  const all = addresses(), keyOf = r => `${r.name}|${r.location ?? ''}`, found = new Map(process.argv.includes('--all') ? [] : known.map(r => [keyOf(r), r])), done = new Map(), failed = [];
  const save = () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const rows = all.map(a => found.get(keyOf(a))).filter(Boolean).map(({ name, location, lat, lng }) => JSON.stringify({ name, location, lat, lng }));
    fs.writeFileSync(FILE, `[\n  ${rows.join(',\n  ')}\n]\n`);
  };
  try {
    for (const a of all) {
      if (found.has(keyOf(a))) continue;
      if (!a.address) { failed.push(`${a.name}: no address in the list`); continue; }
      const door = parse(a.address), key = door ? `${door.number} ${door.road} ${door.city}` : a.address; // one building, several restaurants
      if (!done.has(key)) done.set(key, await lookUp(a.address));
      const at = done.get(key);
      if (at) { found.set(keyOf(a), { name: a.name, location: a.location, lat: at.lat, lng: at.lng }); console.log(`${a.name}${a.location ? ', ' + a.location : ''}: ${a.address} -> ${at.lat}, ${at.lng} (${at.road}, ${at.zip})`); }
      else failed.push(`${a.name}${a.location ? ', ' + a.location : ''}: ${a.address}`);
    }
  } finally { save(); }
  console.log(`\n${found.size} of ${all.length} addresses have coordinates.${failed.length ? `\nNot found:\n  ${failed.join('\n  ')}` : ''}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
