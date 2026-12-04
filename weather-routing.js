// Routing over past winds: for each departure of the ensemble — every day around the planned one, in each year of
// the archive — the fastest way by sea in that year's hourly wind, with the boat's polar (polar.js); then the routes
// grouped into corridors, and fixed routes sailed in the same winds. Runs in sea-worker.js, after sea-route.js.

const ROUTING_CELL_NM = 4;
// Sampling a move along the coast mask, whose cells are about 0.6 NM: a thinner islet may be missed.
const ROUTING_SAMPLE_NM = 0.25;
// A harbour lies inside the coastline's resolution: its last miles may cross what the mask calls land.
const ROUTING_HARBOUR_NM = 1.5;
const ROUTING_SNAP_CELLS = 4;
// Pieces a fixed route is sailed in, each with the wind where and when it starts.
const ROUTING_PIECE_NM = 3;
const ROUTING_RESAMPLE = 24;
const ROUTING_STRONG_KN = 22;
// Close-hauled every heading within the beat angle makes the same way to windward, and under engine every heading
// the same speed: of routes that arrive together, the search keeps the shortest, at this cost a mile (7 s).
const ROUTING_TIE_HOURS_PER_NM = 0.002;
// A corridor's band holds this share of its routes, across its typical route, at this many points along it.
const BAND_SHARE = 0.8;
const BAND_SAMPLES = 40;
const BAND_LEAST_ROUTES = 5;
// The routes as drawn: the grid's last kinks within this many miles left out.
const ROUTING_DRAWN_NM = 1.5;
const POLAR_ANGLES = 181;
const ROUTING_MODES = { sail: 0, motor: 1, tack: 2, gybe: 3 };

const nmBetween = ([lat1, lon1], [lat2, lon2]) => {
  const x = (lon2 - lon1) * 60 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
  return Math.hypot(x, (lat2 - lat1) * 60);
};

const bearingOf = ([lat1, lon1], [lat2, lon2]) =>
  (Math.atan2((lon2 - lon1) * Math.cos((lat1 + lat2) / 2 * Math.PI / 180), lat2 - lat1) * 180 / Math.PI + 360) % 360;

function maskLevel(mask, lat, lon) {
  const row = Math.floor((mask.north - lat) / mask.dlat);
  const col = Math.floor((lon - mask.west) / mask.dlon);
  return row < 0 || col < 0 || row >= mask.height || col >= mask.width ? 0 : mask.data[row * mask.width + col];
}

// Whether a straight segment stays off the land, its last `free` miles at `to` excepted.
function atSea(mask, from, to, free = 0) {
  const length = nmBetween(from, to);
  const steps = Math.max(1, Math.ceil(length / ROUTING_SAMPLE_NM));
  for (let i = 0; i <= steps; i++) {
    if ((steps - i) / steps * length < free) break;
    const lat = from[0] + (to[0] - from[0]) * i / steps;
    const lon = from[1] + (to[1] - from[1]) * i / steps;
    if (maskLevel(mask, lat, lon) >= 192) return false;
  }
  return true;
}

// Nodes every ROUTING_CELL_NM over the bounds, those at sea, and for each the moves that stay at sea.
function routingGrid(mask, { south, west, north, east }) {
  const dlat = ROUTING_CELL_NM / 60;
  const dlon = dlat / Math.cos((south + north) / 2 * Math.PI / 180);
  const rows = Math.ceil((north - south) / dlat) + 1;
  const cols = Math.ceil((east - west) / dlon) + 1;
  const position = node => [north - Math.floor(node / cols) * dlat, west + (node % cols) * dlon];
  const water = new Uint8Array(rows * cols);
  for (let node = 0; node < water.length; node++) water[node] = maskLevel(mask, ...position(node)) < 192 ? 1 : 0;
  const moves = SEA_MOVES.map(({ dr, dc }) => ({ dr, dc }));
  const open = new Uint16Array(rows * cols);
  for (let node = 0; node < open.length; node++) {
    if (!water[node]) continue;
    const r = Math.floor(node / cols);
    const c = node % cols;
    moves.forEach(({ dr, dc }, m) => {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols || !water[nr * cols + nc]) return;
      if (atSea(mask, position(node), position(nr * cols + nc))) open[node] |= 1 << m;
    });
  }
  return { rows, cols, dlat, dlon, north, west, water, open, moves, position };
}

// The node a stop joins: the nearest at sea that a straight line reaches from it, its harbour miles excepted.
function routingSnap(grid, mask, at) {
  const row = Math.round((grid.north - at[0]) / grid.dlat);
  const col = Math.round((at[1] - grid.west) / grid.dlon);
  let best = -1;
  let bestNm = Infinity;
  for (const reach of [ROUTING_SNAP_CELLS, 2 * ROUTING_SNAP_CELLS]) {
    for (let r = Math.max(0, row - reach); r <= Math.min(grid.rows - 1, row + reach); r++) {
      for (let c = Math.max(0, col - reach); c <= Math.min(grid.cols - 1, col + reach); c++) {
        const node = r * grid.cols + c;
        if (!grid.water[node]) continue;
        const nm = nmBetween(at, grid.position(node));
        if (nm < bestNm && (reach > ROUTING_SNAP_CELLS || atSea(mask, grid.position(node), at, ROUTING_HARBOUR_NM))) {
          [best, bestNm] = [node, nm];
        }
      }
    }
    if (best >= 0) return best;
  }
  throw new Error('escale trop loin de la mer pour le routage');
}

// A year's wind over the lattice, hour by hour from the window's start, as u and v (knots towards east and north).
function windAt(field, lat, lon, hour) {
  const { north, west, step, rows, cols, hours, u, v } = field;
  const y = Math.min(Math.max((north - lat) / step, 0), rows - 1);
  const x = Math.min(Math.max((lon - west) / step, 0), cols - 1);
  const h = Math.min(Math.max(hour, 0), hours - 1);
  const i0 = Math.min(Math.floor(y), rows - 2);
  const j0 = Math.min(Math.floor(x), cols - 2);
  const h0 = Math.min(Math.floor(h), hours - 2);
  const [fy, fx, fh] = [y - i0, x - j0, h - h0];
  let wu = 0;
  let wv = 0;
  for (const [di, dj, w] of [[0, 0, (1 - fy) * (1 - fx)], [0, 1, (1 - fy) * fx], [1, 0, fy * (1 - fx)], [1, 1, fy * fx]]) {
    if (!w) continue;
    const base = ((i0 + di) * cols + j0 + dj) * hours + h0;
    wu += w * (u[base] * (1 - fh) + u[base + 1] * fh);
    wv += w * (v[base] * (1 - fh) + v[base + 1] * fh);
  }
  return [wu, wv];
}

// The boat's speed and way of going on a heading in a wind (u, v), from the polar's table (polar.js, polarTable).
function headingSpeed(table, [u, v], heading) {
  const knots = Math.hypot(u, v);
  const from = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
  const angle = Math.abs((from - heading + 540) % 360 - 180);
  const i = Math.min(Math.round(knots), table.maxKn) * POLAR_ANGLES + Math.round(angle);
  return { speed: table.speed[i], mode: table.mode[i], knots, angle, u, v };
}

// The hour the boat may sail on at, past a night stopped: nights are [sunset, sunrise] in window hours.
function underWay(nights, hour) {
  if (!nights) return hour;
  for (const [sunset, sunrise] of nights) {
    if (hour < sunset) return hour;
    if (hour < sunrise) return sunrise;
  }
  return hour;
}

// The fastest way from one stop to the other, leaving at window hour `departs`: A* over arrival times, which the
// hour the wind blows makes the cost of each move, ties going to the shortest. Null when the window's wind ends before
// the arrival.
function fastestRoute(grid, mask, field, table, { from, to, departs, nights, ends }) {
  const start = routingSnap(grid, mask, from);
  const goal = routingSnap(grid, mask, to);
  const n = grid.rows * grid.cols;
  const arrives = new Float64Array(n).fill(Infinity);
  const cost = new Float64Array(n).fill(Infinity);
  const previous = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const goalAt = grid.position(goal);
  const dy = grid.dlat * 60;
  const startAt = grid.position(start);
  const first = sailPath([from, startAt], field, table, { departs, nights, ends });
  if (!first) return null;
  arrives[start] = departs + first.hours;
  cost[start] = arrives[start] + ROUTING_TIE_HOURS_PER_NM * nmBetween(from, startAt);
  const fastest = 1 / table.fastest + ROUTING_TIE_HOURS_PER_NM;
  const heap = new SeaHeap();
  heap.push(start, cost[start]);
  while (heap.size) {
    const node = heap.pop();
    if (node === goal) break;
    if (closed[node]) continue;
    closed[node] = 1;
    const r = Math.floor(node / grid.cols);
    const c = node % grid.cols;
    const at = grid.position(node);
    const dx = grid.dlon * 60 * Math.cos(at[0] * Math.PI / 180);
    const leaves = underWay(nights, arrives[node]);
    if (leaves >= ends) continue;
    for (let m = 0; m < grid.moves.length; m++) {
      if (!(grid.open[node] >> m & 1)) continue;
      const { dr, dc } = grid.moves[m];
      const next = (r + dr) * grid.cols + c + dc;
      if (closed[next]) continue;
      const length = Math.hypot(dr * dy, dc * dx);
      const heading = (Math.atan2(dc * dx, -dr * dy) * 180 / Math.PI + 360) % 360;
      const middle = [at[0] - dr * grid.dlat / 2, at[1] + dc * grid.dlon / 2];
      const { speed } = headingSpeed(table, windAt(field, ...middle, leaves), heading);
      const time = leaves + length / speed;
      const total = time + cost[node] - arrives[node] + ROUTING_TIE_HOURS_PER_NM * length;
      if (total < cost[next]) {
        arrives[next] = time;
        cost[next] = total;
        previous[next] = node;
        heap.push(next, total + nmBetween(grid.position(next), goalAt) * fastest);
      }
    }
  }
  if (arrives[goal] === Infinity || arrives[goal] >= ends) return null;
  const nodes = [goal];
  while (nodes.at(-1) !== start) nodes.push(previous[nodes.at(-1)]);
  nodes.reverse();
  const last = sailPath([goalAt, to], field, table, { departs: arrives[goal], nights, ends });
  if (!last) return null;
  const points = [from, ...nodes.map(grid.position), to];
  const times = [departs, ...nodes.map(node => arrives[node]), arrives[goal] + last.hours];
  return straightenRoute(points, times, mask, field, table, { nights, ends });
}

// The fastest way through imposed passages, in their order: from each to the next, leaving when the boat reached it.
// Arriving later never lets the boat arrive sooner, so the fastest to each passage is the fastest through it.
function fastestVia(grid, mask, field, table, options, via) {
  const stops = [options.from, ...via, options.to];
  let { departs } = options;
  let path = [stops[0]];
  for (let k = 1; k < stops.length; k++) {
    const piece = fastestRoute(grid, mask, field, table, { ...options, from: stops[k - 1], to: stops[k], departs });
    const sailed = piece && sailPath(piece, field, table, { ...options, departs });
    if (!sailed) return null;
    departs += sailed.hours;
    path = path.concat(piece.slice(1));
  }
  return path;
}

// The grid's steps pulled taut: from each kept point, the farthest point of the route that a straight line reaches at
// sea no later than the route did; reach is taken to shrink with distance, for a binary search.
function straightenRoute(points, times, mask, field, table, options) {
  const last = points.length - 1;
  const free = k => (k === 0 || k === last ? ROUTING_HARBOUR_NM : 0);
  const reaches = (i, j) => {
    if (j === i + 1) return true;
    if (!atSea(mask, points[i], points[j], free(j)) || !atSea(mask, points[j], points[i], free(i))) return false;
    const sailed = sailPath([points[i], points[j]], field, table, { ...options, departs: times[i] });
    return Boolean(sailed) && times[i] + sailed.hours <= times[j] + 0.01;
  };
  const kept = [0];
  while (kept.at(-1) < last) {
    const i = kept.at(-1);
    let step = 1;
    while (i + step < last && reaches(i, i + step)) step *= 2;
    let low = i + Math.max(step >> 1, 1);
    let high = Math.min(i + step, last);
    if (reaches(i, high)) low = high;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (reaches(i, middle)) low = middle;
      else high = middle;
    }
    kept.push(low);
  }
  return kept.map(k => points[k]);
}

// A route sailed through the wind of one departure: its hours, at sea and under engine, its points of sail and its
// mean wind. Null when the window's wind ends before the arrival.
function sailPath(path, field, table, { departs, nights, ends }) {
  let hour = departs;
  const tally = { close: 0, reach: 0, run: 0, motor: 0, strong: 0, waiting: 0 };
  let u = 0;
  let v = 0;
  let knots = 0;
  for (let k = 1; k < path.length; k++) {
    const [a, b] = [path[k - 1], path[k]];
    const length = nmBetween(a, b);
    if (!length) continue;
    const heading = bearingOf(a, b);
    const pieces = Math.ceil(length / ROUTING_PIECE_NM);
    for (let p = 0; p < pieces; p++) {
      const leaves = underWay(nights, hour);
      tally.waiting += leaves - hour;
      if (leaves >= ends) return null;
      const t = (p + 0.5) / pieces;
      const wind = headingSpeed(table, windAt(field, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, leaves), heading);
      const hours = length / pieces / wind.speed;
      const kind = wind.mode === ROUTING_MODES.motor ? 'motor' : wind.angle < 60 ? 'close' : wind.angle < 120 ? 'reach' : 'run';
      tally[kind] += hours;
      if (wind.knots >= ROUTING_STRONG_KN) tally.strong += hours;
      u += wind.u * hours;
      v += wind.v * hours;
      knots += wind.knots * hours;
      hour = leaves + hours;
    }
  }
  if (hour >= ends) return null;
  const sailing = hour - departs - tally.waiting;
  return {
    hours: hour - departs,
    motorHours: tally.motor,
    strongHours: tally.strong,
    shares: Object.fromEntries(['close', 'reach', 'run', 'motor'].map(key => [key, sailing ? tally[key] / sailing : 0])),
    // Where the wind came from on average, and its mean strength, while under way.
    wind: sailing ? { from: Math.round((Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360), knots: knots / sailing } : null,
  };
}

// Points along a path at equal spacing, so that two routes compare point by point.
function resamplePath(path, count = ROUTING_RESAMPLE) {
  const lengths = [0];
  for (let k = 1; k < path.length; k++) lengths.push(lengths[k - 1] + nmBetween(path[k - 1], path[k]));
  const total = lengths.at(-1);
  let k = 1;
  return Array.from({ length: count }, (_, i) => {
    const target = total * i / (count - 1);
    while (k < path.length - 1 && lengths[k] < target) k++;
    const span = lengths[k] - lengths[k - 1];
    const t = span ? (target - lengths[k - 1]) / span : 0;
    return [0, 1].map(axis => path[k - 1][axis] + (path[k][axis] - path[k - 1][axis]) * t);
  });
}

const pathGap = (a, b) => a.reduce((sum, point, i) => sum + nmBetween(point, b[i]), 0) / a.length;

// Routes grouped while the mean distance between two groups stays under `gapNm` (average linkage); each group's
// medoid is the route nearest the others.
function routeCorridors(paths, gapNm) {
  const samples = paths.map(path => resamplePath(path));
  const n = paths.length;
  const gap = Array.from({ length: n }, (_, i) => Float64Array.from({ length: n }, (_, j) => i === j ? 0 : pathGap(samples[i], samples[j])));
  const distance = gap.map(row => Float64Array.from(row));
  let groups = paths.map((_, i) => [i]);
  for (;;) {
    let best = [-1, -1, Infinity];
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (distance[i][j] < best[2]) best = [i, j, distance[i][j]];
      }
    }
    const [i, j, nearest] = best;
    if (i < 0 || nearest > gapNm) break;
    const [ni, nj] = [groups[i].length, groups[j].length];
    for (let k = 0; k < groups.length; k++) {
      distance[i][k] = distance[k][i] = (ni * distance[i][k] + nj * distance[j][k]) / (ni + nj);
    }
    distance[i][i] = 0;
    groups[i] = groups[i].concat(groups[j]);
    groups.splice(j, 1);
    distance.splice(j, 1);
    distance.forEach(row => row.splice ? row.splice(j, 1) : null);
    for (let k = 0; k < distance.length; k++) distance[k] = Float64Array.from([...distance[k].slice(0, j), ...distance[k].slice(j + 1)]);
  }
  return groups
    .map(members => ({
      members,
      medoid: members.reduce((best, i) => {
        const sum = members.reduce((total, j) => total + gap[i][j], 0);
        return sum < best.sum ? { i, sum } : best;
      }, { i: members[0], sum: Infinity }).i,
    }))
    .sort((a, b) => b.members.length - a.members.length);
}

// Where a route lies from a reference route, point by point at equal fractions of their lengths: the mean offset
// (its miles and the bearing it points to) and the widest.
function sideOffset(path, reference) {
  const [a, b] = [resamplePath(path), resamplePath(reference)];
  let east = 0;
  let north = 0;
  let widest = 0;
  a.forEach((point, k) => {
    east += (point[1] - b[k][1]) * 60 * Math.cos(point[0] * Math.PI / 180);
    north += point[0] - b[k][0];
    widest = Math.max(widest, nmBetween(point, b[k]));
  });
  east /= a.length;
  north = north * 60 / a.length;
  return { meanNm: Math.hypot(east, north), bearing: (Math.atan2(east, north) * 180 / Math.PI + 360) % 360, widestNm: widest };
}

// The line { m + t·n } crosses the segment p → q at t, or nowhere (null). Flat coordinates in miles.
function crossing(m, n, p, q) {
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  const d = [q[0] - p[0], q[1] - p[1]];
  const pm = [p[0] - m[0], p[1] - m[1]];
  const denominator = cross(n, d);
  if (Math.abs(denominator) < 1e-9) return null;
  const s = cross(pm, n) / denominator;
  return s < 0 || s > 1 ? null : cross(pm, d) / denominator;
}

// Where most routes of a corridor pass: at points along its typical route, across it, the offsets where its routes
// cross between their 10th and 90th percentiles, smoothed; a polygon. Null for too few routes to tell.
function corridorBand(typical, paths) {
  if (paths.length < BAND_LEAST_ROUTES) return null;
  const lat0 = typical.reduce((sum, [lat]) => sum + lat, 0) / typical.length;
  const kx = 60 * Math.cos(lat0 * Math.PI / 180);
  const flat = ([lat, lon]) => [lon * kx, lat * 60];
  const spine = resamplePath(typical, BAND_SAMPLES).map(flat);
  const lines = paths.map(path => path.map(flat));
  const normals = spine.map((_, k) => {
    const [a, b] = [spine[Math.max(0, k - 1)], spine[Math.min(spine.length - 1, k + 1)]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
  });
  const low = (1 - BAND_SHARE) / 2;
  const edges = spine.map((m, k) => {
    const offsets = lines.map(line => {
      let nearest = null;
      for (let i = 1; i < line.length; i++) {
        const t = crossing(m, normals[k], line[i - 1], line[i]);
        if (t !== null && (nearest === null || Math.abs(t) < Math.abs(nearest))) nearest = t;
      }
      return nearest;
    }).filter(t => t !== null).sort((a, b) => a - b);
    if (!offsets.length) return [0, 0];
    const at = share => offsets[Math.round(share * (offsets.length - 1))];
    return [Math.min(0, at(low)), Math.max(0, at(1 - low))];
  });
  const smoothed = edges.map((_, k) => [0, 1].map(side => {
    const around = edges.slice(Math.max(0, k - 1), k + 2);
    return around.reduce((sum, edge) => sum + edge[side], 0) / around.length;
  }));
  const point = (k, t) => {
    const [x, y] = [spine[k][0] + normals[k][0] * t, spine[k][1] + normals[k][1] * t];
    return [Number((y / 60).toFixed(4)), Number((x / kx).toFixed(4))];
  };
  return [...spine.map((_, k) => point(k, smoothed[k][1])), ...spine.map((_, k) => point(k, smoothed[k][0])).reverse()];
}

// The routing of a leg: job.departures [{ year, date, departs, nights }], job.fields { year: field }, job.fixed
// [{ name, path }], job.reference the route corridors are placed from, job.via the passages imposed ([lat, lon], in
// order; none, no such routes). Each departure's fastest route and its sailing, and through the passages; the corridors;
// every route sailed in every departure.
function legRouting(mask, job, onProgress) {
  const grid = routingGrid(mask, job.bounds);
  const table = job.table;
  const ends = year => job.fields[year].hours - 1;
  const runs = [];
  job.departures.forEach((departure, index) => {
    const field = job.fields[departure.year];
    const options = { from: job.from, to: job.to, departs: departure.departs, nights: departure.nights, ends: ends(departure.year) };
    const path = fastestRoute(grid, mask, field, table, options);
    const sailed = path && sailPath(path, field, table, options);
    if (sailed) {
      const viaPath = job.via.length ? fastestVia(grid, mask, field, table, options, job.via) : null;
      const viaSailed = viaPath && sailPath(viaPath, field, table, options);
      runs.push({ ...departure, path, sailed, via: viaSailed ? { path: viaPath, sailed: viaSailed } : null });
    }
    onProgress?.(index + 1, job.departures.length);
  });
  if (!runs.length) throw new Error('aucun départ ne trouve sa route dans le vent des archives');
  const corridors = routeCorridors(runs.map(run => run.path), job.gapNm).map(corridor => ({
    ...corridor,
    side: sideOffset(runs[corridor.medoid].path, job.reference),
    band: corridorBand(runs[corridor.medoid].path, corridor.members.map(i => runs[i].path)),
  }));
  // Through the imposed passages, the routes' largest corridor: its typical route, the band where most of it passes.
  const viaIndices = runs.flatMap((run, i) => (run.via ? [i] : []));
  const viaMain = viaIndices.length ? routeCorridors(viaIndices.map(i => runs[i].via.path), job.gapNm)[0] : null;
  const via = viaMain && {
    members: viaMain.members.map(m => viaIndices[m]),
    medoid: viaIndices[viaMain.medoid],
    band: corridorBand(runs[viaIndices[viaMain.medoid]].via.path, viaMain.members.map(m => runs[viaIndices[m]].via.path)),
  };
  const fixed = [
    ...job.fixed,
    ...corridors.map((corridor, c) => ({ name: `corridor-${c}`, path: runs[corridor.medoid].path })),
    ...(via ? [{ name: 'via', path: runs[via.medoid].via.path }] : []),
  ].map(({ name, path }) => ({
    name,
    sailed: runs.map(run => sailPath(path, job.fields[run.year], table,
      { departs: run.departs, nights: run.nights, ends: ends(run.year) })),
  }));
  return {
    runs: runs.map(({ year, date, path, sailed, via: through }) => ({ year, date, path: simplifyPath(path, ROUTING_DRAWN_NM), sailed,
      via: through && { path: simplifyPath(through.path, ROUTING_DRAWN_NM), sailed: through.sailed } })),
    corridors: corridors.map(({ members, medoid, side, band }) => ({ members, medoid, side, band })),
    via,
    fixed,
    grid: { cellNm: ROUTING_CELL_NM, nodes: grid.water.reduce((a, b) => a + b, 0) },
  };
}

// Douglas–Peucker in miles: the grid's steps drawn as the few legs they stand for.
function simplifyPath(path, toleranceNm) {
  if (path.length < 3) return path;
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  const stack = [[0, path.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [a, b] = [path[i], path[j]];
    const ab = nmBetween(a, b);
    let worst = -1;
    let worstNm = toleranceNm;
    for (let k = i + 1; k < j; k++) {
      const ak = nmBetween(a, path[k]);
      const off = ab ? Math.abs(ak * Math.sin((bearingOf(a, path[k]) - bearingOf(a, b)) * Math.PI / 180)) : ak;
      if (off > worstNm) [worst, worstNm] = [k, off];
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return path.filter((_, k) => keep[k]).map(([lat, lon]) => [Number(lat.toFixed(4)), Number(lon.toFixed(4))]);
}

// A lattice point the archive was not asked for (inland) takes, hour by hour, the mean of its asked neighbours, or
// failing any the nearest asked point.
function fillLattice(field, asked) {
  const { rows, cols, hours, u, v } = field;
  const sources = [];
  for (let i = 0; i < rows * cols; i++) {
    if (asked[i]) continue;
    const [r, c] = [Math.floor(i / cols), i % cols];
    let around = [];
    for (let reach = 1; !around.length && reach < Math.max(rows, cols); reach++) {
      for (let dr = -reach; dr <= reach; dr++) {
        for (let dc = -reach; dc <= reach; dc++) {
          const [nr, nc] = [r + dr, c + dc];
          if (Math.max(Math.abs(dr), Math.abs(dc)) === reach && nr >= 0 && nc >= 0 && nr < rows && nc < cols && asked[nr * cols + nc]) {
            around.push(nr * cols + nc);
          }
        }
      }
    }
    sources.push([i, around]);
  }
  for (const [i, around] of sources) {
    for (let h = 0; h < hours; h++) {
      let [su, sv] = [0, 0];
      for (const j of around) {
        su += u[j * hours + h];
        sv += v[j * hours + h];
      }
      u[i * hours + h] = su / around.length;
      v[i * hours + h] = sv / around.length;
    }
  }
}
