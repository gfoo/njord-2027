// The sea a boat reaches within so many miles of a point, by the shortest way through the coast
// mask (coast-mask.js): land closed, the strip along the coast open, since
// harbours lie there. Drawn as an image laid on the map, row by row in its projection.

// The parts of the day drawn, each a ring of its own green, darker towards the boat: the whole, a half, a quarter.
// One hue in three steps, the order read in their lightness; each clears 2:1 against the sea and the land of the
// base maps (dataviz validator, ordinal ramp, on #aad3df and #f2efe9).
const REACH_PARTS = [{ part: 1, colour: '#1b8f70' }, { part: 0.5, colour: '#0d6b54' }, { part: 0.25, colour: '#073d31' }];
const REACH_FILL_ALPHA = 55;
const REACH_EDGE_ALPHA = 230;
const rgbOf = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));

function seaReach(mask, from, nm) {
  const margin = nm / 60 / Math.cos(from[0] * Math.PI / 180) + 0.05;
  const win = seaWindow(mask, from, from, margin);
  const { rows, cols, weight, dy, dx } = win;
  const start = seaSnap(win, from);
  const distance = new Float32Array(rows * cols).fill(Infinity);
  if (start < 0) return { win, distance, nm };
  const closed = new Uint8Array(rows * cols);
  const heap = new SeaHeap();
  distance[start] = 0;
  heap.push(start, 0);
  while (heap.size) {
    const node = heap.pop();
    if (closed[node]) continue;
    closed[node] = 1;
    if (distance[node] > nm) break;
    const r = Math.floor(node / cols);
    const c = node % cols;
    for (const { dr, dc, crossed } of SEA_MOVES) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols || closed[nr * cols + nc]) continue;
      if (crossed.some(([cr, cc]) => weight[(r + cr) * cols + c + cc] === Infinity)) continue;
      const total = distance[node] + Math.hypot(dr * dy, dc * dx[r]);
      const next = nr * cols + nc;
      if (total < distance[next]) {
        distance[next] = total;
        heap.push(next, total);
      }
    }
  }
  return { win, distance, nm };
}

// The reached sea tinted, each part's edge darker, on a canvas whose rows follow the map's projection.
function reachOverlay({ win, distance, nm }) {
  const { rows, cols } = win;
  const [north] = win.position([0, 0]);
  const [south] = win.position([rows - 1, 0]);
  const [, west] = win.position([0, 0]);
  const [, east] = win.position([0, cols - 1]);
  const dlat = (north - south) / (rows - 1);
  const dlon = (east - west) / (cols - 1);
  const bounds = [[south - dlat / 2, west - dlon / 2], [north + dlat / 2, east + dlon / 2]];
  const mercator = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI / 180) / 2));
  const latitude = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;
  const [top, bottom] = [mercator(bounds[1][0]), mercator(bounds[0][0])];
  const canvas = Object.assign(document.createElement('canvas'), { width: cols, height: rows });
  const context = canvas.getContext('2d');
  const image = context.createImageData(cols, rows);
  // How many parts of the day reach each cell: 0 outside, 3 within a quarter.
  const levels = Uint8Array.from(distance, value => REACH_PARTS.filter(({ part }) => value <= nm * part).length);
  const colours = [null, ...REACH_PARTS.map(({ colour }) => rgbOf(colour))];
  const level = (r, c) => (r >= 0 && c >= 0 && r < rows && c < cols ? levels[r * cols + c] : 0);
  for (let y = 0; y < rows; y++) {
    const lat = latitude(top + ((y + 0.5) / rows) * (bottom - top));
    const r = Math.min(rows - 1, Math.max(0, Math.round((north - lat) / dlat)));
    for (let c = 0; c < cols; c++) {
      const here = level(r, c);
      if (!here) continue;
      const edge = [level(r - 1, c), level(r + 1, c), level(r, c - 1), level(r, c + 1)].some(other => other < here);
      const at = 4 * (y * cols + c);
      [image.data[at], image.data[at + 1], image.data[at + 2]] = colours[here];
      image.data[at + 3] = edge ? REACH_EDGE_ALPHA : REACH_FILL_ALPHA;
    }
  }
  context.putImageData(image, 0, 0);
  return { url: canvas.toDataURL(), bounds };
}
