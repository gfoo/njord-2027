// How long a leg is by sea when either of its ends is a zone: the shortest, the longest and the
// mean over the zone, on the coast mask and with sea-route.js's costs (a mile along the coast costs
// ten), so that the figures compare with the leg's auto route. The cells of a zone are those at sea
// or in the coastal strip, where harbours and anchorages lie.
//
// From a point to a zone, one search gives every cell of the zone. From a zone to a zone, the
// shortest comes from a search started from the whole smaller zone; the longest and the mean from
// searches started at a few points spread over it. A grid path is longer than the taut path a boat
// would sail; the extremes are pulled taut, and the mean scaled as they are.

const RANGE_MARGIN = 1.5;
// Points across the smaller zone, per side: 3 × 3 searches at most.
const RANGE_SAMPLES = 3;
const RANGE_EARTH_NM = 3440.065;

function rangeNm([lat1, lon1], [lat2, lon2]) {
  const rad = Math.PI / 180;
  const h = Math.sin((lat2 - lat1) * rad / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * RANGE_EARTH_NM * Math.asin(Math.sqrt(h));
}

const rangePathNm = path => path.slice(1).reduce((sum, to, i) => sum + rangeNm(path[i], to), 0);

function pointInPolygon([lat, lon], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lonI] = polygon[i];
    const [latJ, lonJ] = polygon[j];
    if ((latI > lat) !== (latJ > lat) && lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI) + lonI) inside = !inside;
  }
  return inside;
}

function zoneNodes(win, polygon) {
  const lats = polygon.map(([lat]) => lat);
  const lons = polygon.map(([, lon]) => lon);
  const [top, left] = win.cell([Math.max(...lats), Math.min(...lons)]);
  const [bottom, right] = win.cell([Math.min(...lats), Math.max(...lons)]);
  const nodes = [];
  for (let r = Math.max(0, top); r <= Math.min(win.rows - 1, bottom); r++) {
    for (let c = Math.max(0, left); c <= Math.min(win.cols - 1, right); c++) {
      if (win.weight[r * win.cols + c] !== Infinity && pointInPolygon(win.position([r, c]), polygon)) nodes.push(r * win.cols + c);
    }
  }
  return nodes;
}

// Dijkstra from every source until each target is reached, or the first one when first is true;
// with the length sailed along the way, apart from the cost that chose it.
function seaSpread(win, sources, targets, first = false) {
  const { rows, cols, weight, dy, dx } = win;
  const size = rows * cols;
  const cost = new Float64Array(size).fill(Infinity);
  const length = new Float64Array(size);
  const previous = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const wanted = new Uint8Array(size);
  let remaining = 0;
  for (const node of targets) {
    if (!wanted[node]) remaining++;
    wanted[node] = 1;
  }
  const heap = new SeaHeap();
  for (const node of sources) {
    cost[node] = 0;
    heap.push(node, 0);
  }
  let reached = -1;
  while (heap.size && remaining) {
    const node = heap.pop();
    if (closed[node]) continue;
    closed[node] = 1;
    if (wanted[node]) {
      remaining--;
      if (reached < 0) reached = node;
      if (first) break;
    }
    const r = Math.floor(node / cols);
    const c = node % cols;
    for (const { dr, dc, crossed } of SEA_MOVES) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
      const next = nr * cols + nc;
      if (closed[next]) continue;
      let sum = 0;
      for (const [cr, cc] of crossed) sum += weight[(r + cr) * cols + c + cc];
      if (sum === Infinity) continue;
      const step = Math.hypot(dr * dy, dc * dx[r]);
      const total = cost[node] + step * sum / crossed.length;
      if (total < cost[next]) {
        cost[next] = total;
        length[next] = length[node] + step;
        previous[next] = node;
        heap.push(next, total);
      }
    }
  }
  return { cost, length, previous, reached };
}

// From the search's source to a node, pulled taut.
function spreadPath(win, spread, node) {
  const nodes = [node];
  while (spread.previous[nodes.at(-1)] >= 0) nodes.push(spread.previous[nodes.at(-1)]);
  nodes.reverse();
  const cells = nodes.map(one => [Math.floor(one / win.cols), one % win.cols]);
  return seaStraighten(win, cells, nodes.map(one => spread.cost[one])).map(win.position);
}

// A few nodes spread over a zone: the nearest to each point of a grid over its cells.
function spreadNodes(win, nodes, perSide) {
  const cells = nodes.map(node => [Math.floor(node / win.cols), node % win.cols]);
  const rows = cells.map(([r]) => r);
  const cols = cells.map(([, c]) => c);
  const [top, bottom, left, right] = [Math.min(...rows), Math.max(...rows), Math.min(...cols), Math.max(...cols)];
  const picked = new Set();
  for (let i = 0; i < perSide; i++) {
    for (let j = 0; j < perSide; j++) {
      const r = top + (bottom - top) * (i + 0.5) / perSide;
      const c = left + (right - left) * (j + 0.5) / perSide;
      let best = 0;
      cells.forEach(([cr, cc], k) => {
        if ((cr - r) ** 2 + (cc - c) ** 2 < (cells[best][0] - r) ** 2 + (cells[best][1] - c) ** 2) best = k;
      });
      picked.add(nodes[best]);
    }
  }
  return [...picked];
}

// from, to: { at } for a point, { zone } for a polygon. Miles and the two extreme paths, from → to.
function seaRange(mask, from, to) {
  const corners = [from, to].flatMap(end => end.zone ?? [end.at]);
  const lats = corners.map(([lat]) => lat);
  const lons = corners.map(([, lon]) => lon);
  const win = seaWindow(mask, [Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)], RANGE_MARGIN);
  const nodesOf = end => (end.zone ? zoneNodes(win, end.zone) : [seaSnap(win, end.at)].filter(node => node >= 0));
  let [sources, targets] = [nodesOf(from), nodesOf(to)];
  if (!sources.length || !targets.length) throw new Error('une zone sans mer');
  // Distances by sea are the same both ways: the search starts from the smaller end.
  const swapped = sources.length > targets.length;
  const [start, finish] = swapped ? [to, from] : [from, to];
  if (swapped) [sources, targets] = [targets, sources];
  const ends = path => [...(start.zone ? [] : [start.at]), ...path, ...(finish.zone ? [] : [finish.at])];

  const single = sources.length === 1;
  const nearest = seaSpread(win, sources, targets, !single);
  if (nearest.reached < 0) throw new Error('aucun chemin par la mer');
  let [sum, count, longest, farthest, farthestSpread] = [0, 0, -1, -1, null];
  for (const source of single ? sources : spreadNodes(win, sources, RANGE_SAMPLES)) {
    const spread = single ? nearest : seaSpread(win, [source], targets);
    for (const node of targets) {
      if (spread.cost[node] === Infinity) continue;
      sum += spread.length[node];
      count++;
      if (spread.length[node] > longest) [longest, farthest, farthestSpread] = [spread.length[node], node, spread];
    }
  }
  let minPath = ends(spreadPath(win, nearest, nearest.reached));
  let maxPath = ends(spreadPath(win, farthestSpread, farthest));
  if (swapped) [minPath, maxPath] = [minPath.reverse(), maxPath.reverse()];
  const [min, max] = [rangePathNm(minPath), Math.max(rangePathNm(maxPath), rangePathNm(minPath))];
  const shortest = nearest.length[nearest.reached];
  const scale = ((shortest ? min / shortest : 1) + (longest ? max / longest : 1)) / 2;
  return { min, max, mean: Math.min(Math.max((sum / count) * scale, min), max), minPath, maxPath };
}

// The same in straight lines, for a canal: points spread over each zone, on land or not.
function straightRange(from, to) {
  const spread = end => {
    if (!end.zone) return [end.at];
    const lats = end.zone.map(([lat]) => lat);
    const lons = end.zone.map(([, lon]) => lon);
    const points = [...end.zone];
    for (let i = 0; i <= 8; i++) {
      for (let j = 0; j <= 8; j++) {
        const at = [Math.min(...lats) + (Math.max(...lats) - Math.min(...lats)) * i / 8,
          Math.min(...lons) + (Math.max(...lons) - Math.min(...lons)) * j / 8];
        if (pointInPolygon(at, end.zone)) points.push(at);
      }
    }
    return points;
  };
  const pairs = spread(from).flatMap(a => spread(to).map(b => [a, b, rangeNm(a, b)]));
  const shortest = pairs.reduce((best, pair) => (pair[2] < best[2] ? pair : best));
  const longest = pairs.reduce((best, pair) => (pair[2] > best[2] ? pair : best));
  return {
    min: shortest[2],
    max: longest[2],
    mean: pairs.reduce((sum, pair) => sum + pair[2], 0) / pairs.length,
    minPath: shortest.slice(0, 2),
    maxPath: longest.slice(0, 2),
  };
}
