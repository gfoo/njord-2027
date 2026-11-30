// The sea a boat reaches within so many miles of a point, by the shortest way through the coast
// mask (sea-mask.png, written by the export): land closed, the strip along the coast open, since
// harbours lie there. Drawn as an image laid on the map, row by row in its projection.

const REACH_FILL = [15, 139, 109];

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

// The reached sea tinted, its edge darker, on a canvas whose rows follow the map's projection.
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
  const inside = (r, c) => r >= 0 && c >= 0 && r < rows && c < cols && distance[r * cols + c] <= nm;
  for (let y = 0; y < rows; y++) {
    const lat = latitude(top + ((y + 0.5) / rows) * (bottom - top));
    const r = Math.min(rows - 1, Math.max(0, Math.round((north - lat) / dlat)));
    for (let c = 0; c < cols; c++) {
      if (!inside(r, c)) continue;
      const edge = !inside(r - 1, c) || !inside(r + 1, c) || !inside(r, c - 1) || !inside(r, c + 1);
      const at = 4 * (y * cols + c);
      [image.data[at], image.data[at + 1], image.data[at + 2]] = REACH_FILL;
      image.data[at + 3] = edge ? 230 : 46;
    }
  }
  context.putImageData(image, 0, 0);
  return { url: canvas.toDataURL(), bounds };
}
