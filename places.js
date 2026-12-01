// Around a stop: the ports, marinas and anchorages OpenStreetMap knows, with what lies near them
// (diesel, water, a food shop), and the airports with scheduled flights, where a crew can arrive.
// OpenStreetMap is written by its contributors, unevenly: what it lacks may well exist, so a service
// found is « oui » and one not found stays unknown, never « non ».

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
// How far from a harbour a shop or a fuel berth still serves it, on foot or by dinghy.
const SERVICES_AROUND_M = 800;
// Around a fixed stop: its harbour and the marinas beside it.
const PORT_AROUND_M = 2000;
const OSM_MAX_PLACES = 80;
const AIRPORTS_URL = 'airports.json';

function overpassQuery(area) {
  return `[out:json][timeout:90];
(
  nwr["leisure"="marina"](${area});
  nwr["harbour"](${area});
  nwr["seamark:type"~"^(harbour|anchorage|anchor_berth)$"](${area});
)->.places;
.places out center tags;
(
  nwr(around.places:${SERVICES_AROUND_M})["shop"~"^(supermarket|convenience)$"];
  nwr(around.places:${SERVICES_AROUND_M})["amenity"="fuel"]["boat"="yes"];
  nwr(around.places:${SERVICES_AROUND_M})["waterway"="fuel"];
  nwr(around.places:${SERVICES_AROUND_M})["seamark:small_craft_facility:category"~"fuel_station"];
  nwr(around.places:${SERVICES_AROUND_M})["amenity"~"^(drinking_water|water_point)$"];
);
out center tags;`;
}

const osmAt = element => (element.center ? [element.center.lat, element.center.lon] : [element.lat, element.lon]);
const osmLink = element => `https://www.openstreetmap.org/${element.type}/${element.id}`;

function osmKind(tags) {
  if (tags.leisure === 'marina') return 'marina';
  if (/^(anchorage|anchor_berth)$/.test(tags['seamark:type'] ?? '')) return 'mouillage';
  if ('harbour' in tags || tags['seamark:type'] === 'harbour') return 'port';
  return null;
}

function osmService(tags) {
  const facility = tags['seamark:small_craft_facility:category'] ?? '';
  if ((tags.amenity === 'fuel' && tags.boat === 'yes') || tags.waterway === 'fuel' || facility.includes('fuel_station')) return 'fuel';
  if (/^(drinking_water|water_point)$/.test(tags.amenity ?? '')) return 'water';
  if (/^(supermarket|convenience)$/.test(tags.shop ?? '')) return 'food';
  return null;
}

// What a harbour's own tags say it offers.
function ownServices(tags) {
  const facility = tags['seamark:small_craft_facility:category'] ?? '';
  return {
    fuel: facility.includes('fuel_station') || tags['fuel:diesel'] === 'yes' || tags.fuel === 'yes',
    water: facility.includes('water_tap') || tags.drinking_water === 'yes' || tags.water_point === 'yes',
    food: false,
  };
}

const osmMetres = (a, b) => greatCircleNm(a, b) * 1852;

// The places of an Overpass answer, each with its services: true when found, null otherwise.
function osmPlaces(elements) {
  const services = elements.map(element => ({ kind: osmService(element.tags ?? {}), at: osmAt(element), link: osmLink(element) }))
    .filter(service => service.kind);
  const places = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    const kind = osmKind(tags);
    if (!kind) continue;
    const at = osmAt(element);
    const name = tags.name ?? tags['seamark:name'] ?? '';
    // A harbour drawn twice, as an area and as a seamark, is one place.
    if (places.some(place => osmMetres(place.at, at) < 300 && (place.name === name || !name))) continue;
    const own = ownServices(tags);
    const near = kind => services.filter(service => service.kind === kind && osmMetres(service.at, at) <= SERVICES_AROUND_M);
    const found = Object.fromEntries(Object.keys(SERVICES).map(key => [key, own[key] || near(key).length > 0 ? true : null]));
    places.push({ name, kind, at: at.map(value => Math.round(value * 1e4) / 1e4), services: found, source: osmLink(element),
      evidence: Object.keys(SERVICES).flatMap(key => near(key).slice(0, 1).map(service => service.link)) });
  }
  // Named marinas and harbours first: they are the likely stops; anchorages after.
  const rank = place => (place.name ? 0 : 2) + (place.kind === 'mouillage' ? 1 : 0);
  return places.sort((a, b) => rank(a) - rank(b)).slice(0, OSM_MAX_PLACES);
}

// stop: a zone's polygon, or a fixed point and the harbours around it.
async function searchOsm({ zone, at }) {
  const area = zone
    ? `poly:"${zone.map(([lat, lon]) => `${lat.toFixed(4)} ${lon.toFixed(4)}`).join(' ')}"`
    : `around:${PORT_AROUND_M},${at[0].toFixed(4)},${at[1].toFixed(4)}`;
  const response = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(overpassQuery(area))}`,
  });
  if (!response.ok) {
    throw new Error(response.status === 429 || response.status === 504
      ? `OpenStreetMap (Overpass) est occupé, HTTP ${response.status} : réessayer dans une minute`
      : `OpenStreetMap (Overpass) : HTTP ${response.status}`);
  }
  return osmPlaces((await response.json()).elements ?? []);
}

let airportList = null;

async function airports() {
  airportList ??= fetch(AIRPORTS_URL).then(response => {
    if (!response.ok) throw new Error(`${AIRPORTS_URL} : HTTP ${response.status}`);
    return response.json();
  }).then(({ airports: list }) => list.map(([lat, lon, iata, name, city, size]) => ({ at: [lat, lon], iata, name, city, size })));
  return airportList;
}

// The nearest airports with scheduled flights, as the crow flies, in kilometres.
const nearestAirports = (list, at, count = 3) => list
  .map(airport => ({ ...airport, km: greatCircleNm(at, airport.at) * 1.852 }))
  .sort((a, b) => a.km - b.km)
  .slice(0, count);
