// The coast mask around a voyage, assembled from the tiles tools/sea_mask.py writes once for the
// seas the map covers (sea-mask/index.json): one byte a cell, 0 open sea, 128 closer to the coast
// than a computed route keeps, 255 land. A tile all sea or all land has no image. Beyond the tiles,
// the sea is taken as open.

const COAST_MASK_INDEX = 'sea-mask/index.json';
const COAST_SEA = 0;
const COAST_LAND = 255;

let coastIndex = null;

async function coastMaskIndex() {
  coastIndex ??= fetch(COAST_MASK_INDEX).then(response => {
    if (!response.ok) throw new Error(`${COAST_MASK_INDEX} : HTTP ${response.status}`);
    return response.json();
  });
  return coastIndex;
}

function tileImage(name) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`tuile ${name} introuvable`));
    image.src = `sea-mask/${name}`;
  });
}

// The cells between these latitudes and longitudes, clipped to the tiles' grid.
async function loadCoastRegion({ south, west, north, east }) {
  const index = await coastMaskIndex();
  const top = Math.max(0, Math.floor((index.north - north) / index.dlat));
  const bottom = Math.min(index.rows, Math.ceil((index.north - south) / index.dlat));
  const left = Math.max(0, Math.floor((west - index.west) / index.dlon));
  const right = Math.min(index.cols, Math.ceil((east - index.west) / index.dlon));
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const data = new Uint8Array(width * height);
  const canvas = Object.assign(document.createElement('canvas'), { width: index.tile, height: index.tile });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let row = Math.floor(top / index.tile); row * index.tile < bottom; row++) {
    for (let col = Math.floor(left / index.tile); col * index.tile < right; col++) {
      const name = index.tiles[row]?.[col] ?? 'sea';
      jobs.push({ row, col, name, image: name === 'sea' || name === 'land' ? null : tileImage(name) });
    }
  }
  for (const { row, col, name, image } of jobs) {
    const [tileTop, tileLeft] = [row * index.tile, col * index.tile];
    let pixels = null;
    if (image) {
      const loaded = await image;
      context.clearRect(0, 0, index.tile, index.tile);
      context.drawImage(loaded, 0, 0);
      pixels = context.getImageData(0, 0, loaded.width, loaded.height);
    }
    for (let r = Math.max(top, tileTop); r < Math.min(bottom, tileTop + index.tile); r++) {
      for (let c = Math.max(left, tileLeft); c < Math.min(right, tileLeft + index.tile); c++) {
        data[(r - top) * width + c - left] = pixels
          ? pixels.data[4 * ((r - tileTop) * pixels.width + c - tileLeft)]
          : name === 'land' ? COAST_LAND : COAST_SEA;
      }
    }
  }
  return {
    north: index.north - top * index.dlat,
    west: index.west + left * index.dlon,
    dlat: index.dlat,
    dlon: index.dlon,
    width,
    height,
    data,
    coastline: index.coastline,
    coastDistanceNm: index.coastDistanceNm,
  };
}

// Whether a mask covers a point with room around it.
const coastCovers = (mask, [lat, lon], margin) =>
  lat + margin <= mask.north && lat - margin >= mask.north - mask.height * mask.dlat &&
  lon - margin >= mask.west && lon + margin <= mask.west + mask.width * mask.dlon;
