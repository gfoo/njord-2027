// The boat's polar, for the routing over past winds only (weather-routing.js): the rest of the map sails at the
// mean speed of the boat's settings. The speeds are those of a rating certificate — a velocity prediction for a
// clean hull in flat water, crew and sails trimmed for racing — so the routing takes a share of them, the boat's
// « polarPct », which a loaded cruiser under main and furling genoa does not exceed.

const POLAR_MAX_KN = 40;

// ORC's « Non Spin » Club certificate 2026 of a Hallberg-Rassy 352 built in 1990 (ORC Ref 03420004HV2, read
// 2026-12-03): mainsail 32 m², genoa on a furler 37 m², no spinnaker. Its « Rated boat velocities in knots »: rows by
// true wind angle, columns by true wind speed.
const BOAT_POLAR = {
  source: 'certificat ORC « Non Spin » 2026 d\'un Hallberg-Rassy 352 de 1990 (réf. 03420004HV2) : grand-voile 32 m², ' +
    'génois sur enrouleur 37 m², sans spi',
  tws: [4, 6, 8, 10, 12, 14, 16, 20, 24],
  beatAngle: [48.0, 44.9, 42.7, 41.5, 41.4, 41.5, 41.6, 42.4, 44.1],
  beatVmg: [2.12, 3.02, 3.65, 4.08, 4.31, 4.42, 4.46, 4.45, 4.33],
  angles: [52, 60, 75, 90, 110, 120, 135, 150],
  speeds: [
    [3.38, 4.68, 5.51, 6.05, 6.35, 6.49, 6.55, 6.58, 6.54],
    [3.68, 4.97, 5.78, 6.29, 6.56, 6.71, 6.77, 6.82, 6.81],
    [3.91, 5.17, 5.99, 6.47, 6.75, 6.93, 7.04, 7.15, 7.20],
    [3.81, 5.09, 5.96, 6.49, 6.81, 7.03, 7.20, 7.46, 7.62],
    [3.24, 4.57, 5.56, 6.30, 6.74, 7.03, 7.27, 7.71, 8.06],
    [3.01, 4.35, 5.35, 6.13, 6.63, 6.96, 7.21, 7.71, 8.19],
    [2.59, 3.85, 4.87, 5.68, 6.32, 6.73, 7.02, 7.50, 8.01],
    [2.18, 3.28, 4.22, 4.96, 5.62, 6.18, 6.58, 7.12, 7.60],
  ],
  gybeAngle: [143.1, 144.4, 145.3, 170.3, 171.9, 173.0, 175.0, 177.1, 177.1],
  runVmg: [1.89, 2.84, 3.66, 4.44, 5.15, 5.77, 6.29, 6.95, 7.41],
};

// Through the polar's columns of wind, its row at `knots`: below the first column the speeds shrink with the
// wind, above the last they stay those of the last (a cruiser reefs rather than speeds up).
function polarRow(polar, knots) {
  const columns = polar.tws;
  const scale = knots < columns[0] ? knots / columns[0] : 1;
  const wind = Math.min(Math.max(knots, columns[0]), columns.at(-1));
  let k = 0;
  while (k < columns.length - 2 && columns[k + 1] < wind) k++;
  const t = (wind - columns[k]) / (columns[k + 1] - columns[k]);
  const at = list => list[k] + (list[k + 1] - list[k]) * t;
  return {
    beatAngle: at(polar.beatAngle),
    beatVmg: at(polar.beatVmg) * scale,
    gybeAngle: at(polar.gybeAngle),
    runVmg: at(polar.runVmg) * scale,
    speeds: polar.angles.map((angle, a) => [angle, at(polar.speeds[a]) * scale]),
  };
}

// The boat's speed through the water on a true wind angle, with its way of going: closer to the wind than its
// beat angle it tacks, deeper than its gybe angle it gybes, each at the speed that makes good its VMG along
// the heading.
function polarSpeed(row, angle) {
  const radians = degrees => degrees * Math.PI / 180;
  if (angle < row.beatAngle) return [row.beatVmg / Math.cos(radians(angle)), ROUTING_MODES.tack];
  if (angle > row.gybeAngle) return [row.runVmg / Math.cos(radians(180 - angle)), ROUTING_MODES.gybe];
  const points = [
    [row.beatAngle, row.beatVmg / Math.cos(radians(row.beatAngle))],
    ...row.speeds.filter(([at]) => at > row.beatAngle && at < row.gybeAngle),
    [row.gybeAngle, row.runVmg / Math.cos(radians(180 - row.gybeAngle))],
  ];
  let k = 0;
  while (k < points.length - 2 && points[k + 1][0] < angle) k++;
  const [[a0, s0], [a1, s1]] = [points[k], points[k + 1]];
  return [s0 + (s1 - s0) * (a1 === a0 ? 0 : (angle - a0) / (a1 - a0)), ROUTING_MODES.sail];
}

// Speed and way of going for every whole knot of wind and degree off it, with the boat's engine: below its
// threshold it motors, and close-hauled too when its settings say so.
function polarTable(polar, boat) {
  const share = (boat.polarPct ?? 85) / 100;
  const speed = new Float32Array((POLAR_MAX_KN + 1) * POLAR_ANGLES);
  const mode = new Uint8Array(speed.length);
  for (let knots = 0; knots <= POLAR_MAX_KN; knots++) {
    const row = polarRow(polar, knots);
    for (let angle = 0; angle < POLAR_ANGLES; angle++) {
      const i = knots * POLAR_ANGLES + angle;
      const motoring = knots < boat.motorKn || (boat.upwind === 'moteur' && angle < row.beatAngle);
      const [knotsSailed, way] = motoring ? [boat.motorSpeedKn, ROUTING_MODES.motor] : polarSpeed(row, angle);
      speed[i] = motoring ? knotsSailed : knotsSailed * share;
      mode[i] = way;
    }
  }
  return { speed, mode, maxKn: POLAR_MAX_KN, fastest: Math.max(...speed) };
}

// The polar drawn as sailed by the routing (its share of the certificate's speeds): one curve a wind strength, from
// the beat angle to the gybe angle, the wind from the top; a dot where each makes its best VMG. Too close together to
// be labelled on the drawing, the curves have a legend; their table follows.
const POLAR_DRAWN_KN = [6, 8, 10, 12, 16, 20, 24];
const POLAR_INKS = ['#9ecae1', '#6baed6', '#4292c6', '#2171b5', '#08519c', '#08407f', '#08306b'];

function polarHtml(polar, boat) {
  const share = (boat.polarPct ?? 85) / 100;
  const rows = POLAR_DRAWN_KN.map(knots => polarRow(polar, knots));
  const top = Math.max(...rows.flatMap(row => row.speeds.map(([, speed]) => speed))) * share;
  const rings = Array.from({ length: Math.ceil(top / 2) }, (_, i) => 2 * (i + 1));
  const radius = 130;
  const [cx, cy] = [24, 150];
  const scale = radius / rings.at(-1);
  const at = (angle, speed) => {
    const rad = angle * Math.PI / 180;
    return [cx + speed * scale * Math.sin(rad), cy - speed * scale * Math.cos(rad)];
  };
  const xy = ([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`;
  const grid = rings.map(knots => `<path d="M${xy(at(0, knots))} A${knots * scale},${knots * scale} 0 0 1 ${xy(at(180, knots))}" class="polar-ring"/>` +
    `<text x="${(cx - 4).toFixed(1)}" y="${(cy - knots * scale + 4).toFixed(1)}" class="polar-tick" text-anchor="end">${knots}</text>`).join('') +
    [45, 90, 135].map(angle => {
      const [end, label] = [at(angle, rings.at(-1)), at(angle, rings.at(-1) * 1.06)];
      return `<line x1="${cx}" y1="${cy}" x2="${end[0].toFixed(1)}" y2="${end[1].toFixed(1)}" class="polar-ray"/>` +
        `<text x="${label[0].toFixed(1)}" y="${label[1].toFixed(1)}" class="polar-tick">${angle}°</text>`;
    }).join('');
  const curves = rows.map((row, k) => {
    const knots = POLAR_DRAWN_KN[k];
    const points = [];
    for (let angle = Math.ceil(row.beatAngle); angle <= Math.floor(row.gybeAngle); angle += 2) points.push(at(angle, polarSpeed(row, angle)[0] * share));
    const beat = at(row.beatAngle, polarSpeed(row, row.beatAngle)[0] * share);
    const gybe = at(row.gybeAngle, polarSpeed(row, row.gybeAngle)[0] * share);
    return `<g class="polar-curve" style="--ink: ${POLAR_INKS[k]}"><title>${knots} nd de vent : remonte à ${Math.round(row.beatAngle)}° du vent, ` +
      `${(polarSpeed(row, 90)[0] * share).toFixed(1).replace('.', ',')} nd au travers, descend à ${Math.round(row.gybeAngle)}°</title>` +
      `<polyline points="${points.map(xy).join(' ')}"/><circle cx="${beat[0].toFixed(1)}" cy="${beat[1].toFixed(1)}" r="3"/>` +
      `<circle cx="${gybe[0].toFixed(1)}" cy="${gybe[1].toFixed(1)}" r="3"/></g>`;
  }).join('');
  const columns = polar.tws.map(knots => polarRow(polar, knots));
  const table = `<table class="polar-table"><caption>Vitesse du bateau (nd), à ${Math.round(share * 100)} % du certificat</caption>` +
    `<thead><tr><th>Vent</th>${polar.tws.map(knots => `<th>${knots} nd</th>`).join('')}</tr></thead><tbody>` +
    `<tr><th>Remontée</th>${columns.map(row => `<td>${Math.round(row.beatAngle)}° · ${(row.beatVmg * share).toFixed(1).replace('.', ',')}</td>`).join('')}</tr>` +
    polar.angles.map(angle => `<tr><th>${angle}°</th>${columns.map(row => `<td>${(polarSpeed(row, angle)[0] * share).toFixed(1).replace('.', ',')}</td>`).join('')}</tr>`).join('') +
    `<tr><th>Vent arrière</th>${columns.map(row => `<td>${Math.round(row.gybeAngle)}° · ${(row.runVmg * share).toFixed(1).replace('.', ',')}</td>`).join('')}</tr>` +
    `</tbody></table>`;
  return {
    figure: `<div class="polar-figure"><svg class="polar" viewBox="0 0 190 300" role="img" aria-label="Polaire du bateau">` +
      `<text x="${cx}" y="10" class="polar-wind" text-anchor="middle">vent ↓</text>${grid}${curves}` +
      `<text x="${cx + 4}" y="${cy + 4}" class="polar-tick">nd</text></svg>` +
      `<div class="polar-legend">${POLAR_DRAWN_KN.map((knots, k) => `<span><i style="background: ${POLAR_INKS[k]}"></i>${knots}</span>`).join('')} ` +
      `nd de vent</div></div>`,
    numbers: `<details class="polar-numbers"><summary>Les chiffres</summary>${table}` +
      `<p class="small">Remontée et vent arrière : l'angle et la VMG.</p></details>`,
  };
}
