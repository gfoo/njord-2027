// The sea a boat reaches within so many miles of a point, by the shortest way through the coast
// mask (coast-mask.js): land closed, the strip along the coast open, since
// harbours lie there. Drawn as an image laid on the map, row by row in its projection.

// The parts of the day drawn, each a ring of its own colour, from lime to indigo towards the boat: the whole, a half,
// a quarter. Three shades of one green did not show on the sea (the user, 2026-12-02); these three part well, also
// to a colour-blind eye (dataviz validator, on #aad3df and #f2efe9). No edge: the colours part the rings (a dark one
// was found too heavy, 2026-12-02). Each ring's hours are written on its limit, in a dark shade of its colour (3.8:1
// to 7.6:1 against the sea).
const REACH_PARTS = [
  { part: 1, colour: '#a0da39', ink: '#4d6b10' },
  { part: 0.5, colour: '#1f9e89', ink: '#0f5e52' },
  { part: 0.25, colour: '#3e4a89', ink: '#2a3263' },
];
const REACH_FILL_ALPHA = 90;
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

// The reached sea tinted, each part its colour, on a canvas whose rows follow the map's projection; with, for
// each part, the northernmost cell of its limit, where its hours are written.
function reachOverlay({ win, distance, nm }) {
  const { rows, cols, weight } = win;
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
  const fills = [null, ...REACH_PARTS.map(({ colour }) => rgbOf(colour))];
  const labels = REACH_PARTS.map(() => null);
  const level = (r, c) => (r >= 0 && c >= 0 && r < rows && c < cols ? levels[r * cols + c] : 0);
  // A ring's limit, where its hours are written at its north, is where the sea goes on beyond it, not the coast.
  const limits = (r, c, here) => level(r, c) < here &&
    !(r >= 0 && c >= 0 && r < rows && c < cols && weight[r * cols + c] === Infinity);
  const sides = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (let y = 0; y < rows; y++) {
    const lat = latitude(top + ((y + 0.5) / rows) * (bottom - top));
    const r = Math.min(rows - 1, Math.max(0, Math.round((north - lat) / dlat)));
    for (let c = 0; c < cols; c++) {
      const here = level(r, c);
      if (!here) continue;
      const at = 4 * (y * cols + c);
      [image.data[at], image.data[at + 1], image.data[at + 2]] = fills[here];
      image.data[at + 3] = REACH_FILL_ALPHA;
      if (!labels[here - 1] && sides.some(([dr, dc]) => limits(r + dr, c + dc, here))) labels[here - 1] = [lat, west + c * dlon];
    }
  }
  context.putImageData(image, 0, 0);
  return { url: canvas.toDataURL(), bounds, labels };
}
