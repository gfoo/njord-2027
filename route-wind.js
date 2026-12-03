// The wind along a route over a leg's dates in past years, from the viewer's browser, for every
// route of the voyage. The settings (years, margin, spacing, thresholds) are those of the voyage
// file; the points and windows are those the former export used, so that its answers still serve.
// Each point's hours are kept in the browser (store.js, `hours|…`), two bytes an hour.

// Open-Meteo refuses a browser more than a few requests at once (« Too many concurrent requests »).
const ROUTE_WIND_WORKERS = 3;
const ROUTE_WIND_RETRIES = 5;
// The page's rose bands (weather.js, SPEED_BANDS), so that the rose around the boat reads like the others.
const ROUTE_WIND_BANDS_KN = [11, 17, 28];
const EARTH_RADIUS_NM = 3440.065;
// The order of a point's shares of the time (`pointShares`): close-hauled, reaching with the wind from port,
// reaching with the wind from starboard, running, light air.
const POINTS_OF_SAIL = ['close', 'reachPort', 'reachStarboard', 'run', 'light'];

// A wind computed before its points of sail along the route, or before reaching was told port from starboard, has
// none of the map's: it is computed again.
const hasPointShares = stats => stats?.pointShares?.[0]?.length === POINTS_OF_SAIL.length;

const toRadians = degrees => degrees * Math.PI / 180;

function greatCircleNm([lat1, lon1], [lat2, lon2]) {
  const h = Math.sin(toRadians(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(toRadians(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.sqrt(h));
}

function initialBearing([lat1, lon1], [lat2, lon2]) {
  const y = Math.sin(toRadians(lon2 - lon1)) * Math.cos(toRadians(lat2));
  const x = Math.cos(toRadians(lat1)) * Math.sin(toRadians(lat2)) -
    Math.sin(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.cos(toRadians(lon2 - lon1));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// The middle of every spacing of route, with the course there, the miles it stands for and its
// distance from the start, rounded to 0.1° like the archives' grid unless told otherwise.
function routeSamples(path, spacingNm, decimals = 1) {
  const stretches = path.slice(1).map((to, i) => ({ from: path[i], to, length: greatCircleNm(path[i], to) }));
  const total = stretches.reduce((sum, { length }) => sum + length, 0);
  const count = Math.max(1, Math.round(total / spacingNm));
  const step = total / count;
  return Array.from({ length: count }, (_, i) => {
    let target = (i + 0.5) * step;
    let k = 0;
    while (k < stretches.length - 1 && target > stretches[k].length) target -= stretches[k++].length;
    const stretch = stretches[k];
    const t = stretch.length ? Math.min(target / stretch.length, 1) : 0;
    const scale = 10 ** decimals;
    const at = [0, 1].map(k => Math.round((stretch.from[k] + (stretch.to[k] - stretch.from[k]) * t) * scale) / scale);
    return { at, course: initialBearing(stretch.from, stretch.to), weight: step, along: (i + 0.5) * step };
  });
}

function shiftedDate(isoDate, year, days) {
  const date = new Date(`${year}${isoDate.slice(4)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Speed in quarter knots and direction in half degrees, one byte each; 255 marks a missing hour.
function packHours(speeds, directions) {
  const bytes = new Uint8Array(speeds.length * 2);
  speeds.forEach((speed, i) => {
    const direction = directions[i];
    const missing = speed == null || direction == null;
    bytes[2 * i] = missing ? 255 : Math.min(254, Math.round(speed * 4));
    bytes[2 * i + 1] = missing ? 255 : Math.round(direction / 2) % 180;
  });
  return btoa(String.fromCharCode(...bytes));
}

function unpackHours(text) {
  const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
  const hours = [];
  for (let i = 0; i < bytes.length; i += 2) {
    if (bytes[i] !== 255) hours.push([bytes[i] / 4, bytes[i + 1] * 2]);
  }
  return hours;
}

async function windowHours(at, start, end, pacing) {
  const key = `hours|${at[0].toFixed(1)},${at[1].toFixed(1)}|${start}|${end}`;
  const kept = await storeGet(key);
  if (typeof kept === 'string') return unpackHours(kept);
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  const params = new URLSearchParams({
    latitude: at[0].toFixed(1),
    longitude: at[1].toFixed(1),
    start_date: start,
    end_date: end,
    hourly: 'wind_speed_10m,wind_direction_10m',
    wind_speed_unit: 'kn',
    timezone: 'UTC',
  });
  let hourly;
  for (let attempt = 1; !hourly; attempt++) {
    try {
      ({ hourly } = await fetchJson(`${ARCHIVE_URL}?${params}`, Math.ceil(days / 14), pacing));
    } catch (error) {
      // Too many requests at once is a moment's crowding, not the quota: wait and ask again.
      if (!(error.status === 429 && /concurrent/i.test(error.reason)) || attempt === ROUTE_WIND_RETRIES) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
  const packed = packHours(hourly.wind_speed_10m, hourly.wind_direction_10m);
  await storeSet(key, packed);
  return unpackHours(packed);
}

// onProgress(done, total, pause) follows the requests; pacing.cancelled stops them.
async function routeWindStats(path, leg, settings, { onProgress, cancelled } = {}) {
  const { years: [first, last], marginDays, spacingNm, thresholds: t } = settings;
  const points = routeSamples(path, spacingNm);
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const jobs = years.flatMap(year => points.map((point, pointIndex) => ({
    year,
    point,
    pointIndex,
    start: shiftedDate(leg['Départ prévu'], year, -marginDays),
    end: shiftedDate(leg['Arrivée prévue'], year, marginDays),
  })));
  let done = 0;
  const pacing = { cancelled, onWait: pause => onProgress?.(done, jobs.length, pause) };
  onProgress?.(0, jobs.length);
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const { point, start, end } = jobs[index];
      results[index] = await windowHours(point.at, start, end, pacing);
      onProgress?.(++done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: ROUTE_WIND_WORKERS }, worker));

  const empty = () => ({ light: 0, close: 0, reach: 0, run: 0, strong: 0, gale: 0, all: 0 });
  const totals = empty();
  const byYear = Object.fromEntries(years.map(year => [year, empty()]));
  const aroundBoat = Array.from({ length: 16 }, () => ROUTE_WIND_BANDS_KN.map(() => 0).concat(0));
  // The share of the time the wind blows from each degree off the bow, with enough wind to sail.
  const offBow = new Array(90).fill(0);
  // The same by whole knot of wind, and the points of sail by knot, as the former export counted them.
  const bins = () => new Array(SPEED_BINS).fill(0);
  const bySpeed = { close: bins(), reach: bins(), run: bins(), offBow: Array.from({ length: 90 }, bins) };
  // Each year by knot, for the worst of them: the boat's time and diesel change from one year to the next.
  const yearly = Object.fromEntries(years.map(year => [year, { close: bins(), reach: bins(), run: bins() }]));
  // Each point on its own, so that the map can tell where along the route the boat is close-hauled.
  const alongRoute = points.map(() => ({ ...empty(), reachPort: 0, reachStarboard: 0 }));
  jobs.forEach(({ year, point, pointIndex }, index) => {
    const hours = results[index];
    const share = point.weight / hours.length;
    for (const [speed, direction] of hours) {
      const angle = Math.abs((direction - point.course + 540) % 360 - 180);
      const sail = angle < t.closeHauledDeg ? 'close' : angle < t.runningDeg ? 'reach' : 'run';
      const kind = speed < t.lightKn ? 'light' : sail;
      const knots = Math.min(SPEED_BINS - 1, Math.floor(speed));
      bySpeed[sail][knots] += share;
      yearly[year][sail][knots] += share;
      if (angle < 90) bySpeed.offBow[Math.floor(angle)][knots] += share;
      for (const counts of [totals, byYear[year], alongRoute[pointIndex]]) {
        counts[kind] += share;
        counts.all += share;
        if (speed >= t.strongKn) counts.strong += share;
        if (speed >= t.galeKn) counts.gale += share;
      }
      // Clockwise from the bow, the wind blows from starboard.
      const offCourse = ((direction - point.course) % 360 + 360) % 360;
      if (kind === 'reach') alongRoute[pointIndex][offCourse < 180 ? 'reachStarboard' : 'reachPort'] += share;
      const sector = Math.round(offCourse / 22.5) % 16;
      aroundBoat[sector][ROUTE_WIND_BANDS_KN.filter(limit => speed >= limit).length] += share;
      if (speed >= t.lightKn && angle < 90) offBow[Math.floor(angle)] += share;
    }
  });
  const shares = counts => Object.fromEntries(['light', 'close', 'reach', 'run', 'strong', 'gale']
    .map(key => [key, counts[key] / counts.all]));
  return {
    points: points.map(({ at, course }) => [...at, Math.round(course)]),
    shares: shares(totals),
    pointShares: alongRoute.map(counts => POINTS_OF_SAIL.map(key => counts[key] / counts.all)),
    aroundBoat: aroundBoat.map(sector => sector.map(value => value / totals.all)),
    offBow: offBow.map(value => value / totals.all),
    byYear: Object.fromEntries(years.map(year => [year, shares(byYear[year])])),
    bySpeed: {
      close: bySpeed.close.map(value => value / totals.all),
      reach: bySpeed.reach.map(value => value / totals.all),
      run: bySpeed.run.map(value => value / totals.all),
      offBow: bySpeed.offBow.map(knots => knots.map(value => value / totals.all)),
      closeByYear: Object.fromEntries(years.map(year => [year, yearly[year].close.map(value => value / byYear[year].all)])),
      years: Object.fromEntries(years.map(year => [year, Object.fromEntries(['close', 'reach', 'run'].map(sail =>
        [sail, yearly[year][sail].map(value => value / byYear[year].all)]))])),
    },
  };
}

// The wind over a lattice of points around a leg, for the routing over past winds (weather-routing.js): each year's
// window, hour by hour, as u and v (knots towards east and north). Several points a request; each point's hours
// kept in the browser like a route's (`lattice|…`). The points the lattice does not ask (inland) are filled from
// their neighbours.
const LATTICE_BATCH = 10;

function unpackAligned(text) {
  const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
  const count = bytes.length / 2;
  const speed = new Float32Array(count).fill(NaN);
  const direction = new Float32Array(count).fill(NaN);
  for (let i = 0; i < count; i++) {
    if (bytes[2 * i] === 255) continue;
    speed[i] = bytes[2 * i] / 4;
    direction[i] = bytes[2 * i + 1] * 2;
  }
  // A missing hour takes the nearest hour the archive gave.
  for (let i = 0, last = -1; i < count; i++) {
    if (!Number.isNaN(speed[i])) {
      last = i;
      continue;
    }
    let next = i + 1;
    while (next < count && Number.isNaN(speed[next])) next++;
    const source = last < 0 ? next : next >= count ? last : i - last <= next - i ? last : next;
    if (source >= 0 && source < count) [speed[i], direction[i]] = [speed[source], direction[source]];
  }
  return { speed, direction };
}

// The archive's windows and each asked point's key in the browser's storage, year by year.
function latticePlan(lattice, leg, { years: [first, last], marginDays }) {
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const place = i => [lattice.north - Math.floor(i / lattice.cols) * lattice.step, lattice.west + (i % lattice.cols) * lattice.step];
  const points = [...lattice.asked.keys()].filter(i => lattice.asked[i]);
  const windows = Object.fromEntries(years.map(year => [year, {
    start: shiftedDate(leg['Départ prévu'], year, -marginDays),
    end: shiftedDate(leg['Arrivée prévue'], year, marginDays),
  }]));
  const days = (Date.parse(windows[first].end) - Date.parse(windows[first].start)) / 86_400_000 + 1;
  const keyOf = (i, { start, end }) => `lattice|${place(i).map(x => x.toFixed(2)).join(',')}|${start}|${end}`;
  return { years, place, points, windows, days, keyOf };
}

// How many of the lattice's points, year by year, the browser does not keep yet, and what asking them costs in
// Open-Meteo's calls.
async function latticeMissing(lattice, leg, settings) {
  const { years, points, windows, days, keyOf } = latticePlan(lattice, leg, settings);
  let missing = 0;
  for (const year of years) {
    for (const i of points) if (typeof await storeGet(keyOf(i, windows[year])) !== 'string') missing++;
  }
  return { missing, calls: missing * Math.ceil(days / 14) };
}

async function latticeWind(lattice, leg, settings, { onProgress, cancelled } = {}) {
  const { rows, cols, asked } = lattice;
  const { years, place, points, windows, days, keyOf } = latticePlan(lattice, leg, settings);
  const packed = {};
  const missing = [];
  for (const year of years) {
    for (const i of points) {
      const key = keyOf(i, windows[year]);
      const kept = await storeGet(key);
      if (typeof kept === 'string') packed[key] = kept;
      else missing.push({ year, i, key });
    }
  }
  const batches = [];
  for (const year of years) {
    const ofYear = missing.filter(job => job.year === year);
    for (let k = 0; k < ofYear.length; k += LATTICE_BATCH) batches.push(ofYear.slice(k, k + LATTICE_BATCH));
  }
  let done = 0;
  const pacing = { cancelled, onWait: pause => onProgress?.(done, batches.length, pause) };
  onProgress?.(0, batches.length);
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const { start, end } = windows[batch[0].year];
      const params = new URLSearchParams({
        latitude: batch.map(({ i }) => place(i)[0].toFixed(2)).join(','),
        longitude: batch.map(({ i }) => place(i)[1].toFixed(2)).join(','),
        start_date: start,
        end_date: end,
        hourly: 'wind_speed_10m,wind_direction_10m',
        wind_speed_unit: 'kn',
        timezone: 'UTC',
      });
      let answer;
      for (let attempt = 1; !answer; attempt++) {
        try {
          answer = await fetchJson(`${ARCHIVE_URL}?${params}`, batch.length * Math.ceil(days / 14), pacing);
        } catch (error) {
          if (!(error.status === 429 && /concurrent/i.test(error.reason)) || attempt === ROUTE_WIND_RETRIES) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
      }
      const located = Array.isArray(answer) ? answer : [answer];
      for (const [k, { key }] of batch.entries()) {
        const { hourly } = located[k];
        packed[key] = packHours(hourly.wind_speed_10m, hourly.wind_direction_10m);
        await storeSet(key, packed[key]);
      }
      onProgress?.(++done, batches.length);
    }
  };
  await Promise.all(Array.from({ length: ROUTE_WIND_WORKERS }, worker));
  const hours = days * 24;
  return Object.fromEntries(years.map(year => {
    const u = new Float32Array(rows * cols * hours);
    const v = new Float32Array(rows * cols * hours);
    for (const i of points) {
      const { speed, direction } = unpackAligned(packed[keyOf(i, windows[year])]);
      for (let h = 0; h < hours; h++) {
        const towards = (direction[h] + 180) * Math.PI / 180;
        u[i * hours + h] = speed[h] * Math.sin(towards);
        v[i * hours + h] = speed[h] * Math.cos(towards);
      }
    }
    const field = { north: lattice.north, west: lattice.west, step: lattice.step, rows, cols, hours, u, v };
    fillLattice(field, asked);
    return [year, field];
  }));
}
