// The height of the tide at a tide gauge, predicted from its harmonic constants (TICON-3, written to
// tide-gauges.json by tools/tide_gauges.py): the sum of its constituents, each a cosine of its astronomical
// argument less its Greenwich phase lag, its amplitude and phase corrected for the 18.6-year cycle of the
// Moon's node (Schureman, « Manual of harmonic analysis and prediction of tides », 1958). The arguments and
// their phase offsets follow Foreman (Institute of Ocean Sciences, 1977), as t_tide does: tau counted from
// midnight UT, so K1's offset is -270° where Schureman, counting from noon, writes -90°.
// Heights are in metres about the gauge's mean sea level, over the years of its record. The chart datum of
// the United Kingdom, France, the Netherlands, Germany and Norway is the lowest astronomical tide
// (lowestTide); Spain's and Portugal's are within a few decimetres of it.

const TIDE_HOUR_MS = 3_600_000;
const J2000_MS = Date.UTC(2000, 0, 1, 12);
const CENTURY_HOURS = 36525 * 24;
const RAD = Math.PI / 180;

// The mean longitudes, in degrees and Julian centuries from J2000 (Meeus): the Moon, the Sun, the lunar
// perigee, the Moon's ascending node, the perihelion.
function meanLongitudes(ms) {
  const T = (ms - J2000_MS) / TIDE_HOUR_MS / CENTURY_HOURS;
  return {
    s: 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T,
    h: 280.46646 + 36000.76983 * T + 0.0003032 * T * T,
    p: 83.3532465 + 4069.0137287 * T - 0.01032 * T * T,
    N: 125.04452 - 1934.136261 * T + 0.0020708 * T * T,
    p1: 282.93735 + 1.71946 * T + 0.00046 * T * T,
  };
}

// Their rates, in degrees an hour.
const RATES = { s: 481267.88123421 / CENTURY_HOURS, h: 36000.76983 / CENTURY_HOURS, p: 4069.0137287 / CENTURY_HOURS,
  p1: 1.71946 / CENTURY_HOURS };

// Each constituent: its Doodson numbers on tau, s, h, p and the perihelion, its phase offset in degrees, and
// the nodal correction it follows. L2's own correction, by the lunar perigee, is Schureman's.
const TIDE_CONSTITUENTS = {
  SA: [0, 0, 1, 0, 0, 0, null],
  SSA: [0, 0, 2, 0, 0, 0, null],
  MM: [0, 1, 0, -1, 0, 0, 'Mm'],
  MSF: [0, 2, -2, 0, 0, 0, 'MSf'],
  MF: [0, 2, 0, 0, 0, 0, 'Mf'],
  MTM: [0, 3, 0, -1, 0, 0, 'Mf'],
  MSQ: [0, 4, -2, 0, 0, 0, 'Mf'],
  '2Q1': [1, -3, 0, 2, 0, -90, 'O1'],
  Q1: [1, -2, 0, 1, 0, -90, 'O1'],
  O1: [1, -1, 0, 0, 0, -90, 'O1'],
  P1: [1, 1, -2, 0, 0, -90, null],
  K1: [1, 1, 0, 0, 0, -270, 'K1'],
  J1: [1, 2, 0, -1, 0, -270, 'J1'],
  OO1: [1, 3, 0, 0, 0, -270, 'OO1'],
  EP2: [2, -3, 2, 1, 0, 0, 'M2'],
  '2N2': [2, -2, 0, 2, 0, 0, 'M2'],
  MI2: [2, -2, 2, 0, 0, 0, 'M2'],
  N2: [2, -1, 0, 1, 0, 0, 'M2'],
  NI2: [2, -1, 2, -1, 0, 0, 'M2'],
  M2: [2, 0, 0, 0, 0, 0, 'M2'],
  MA2: [2, 0, -1, 0, 0, 0, 'M2'],
  MB2: [2, 0, 1, 0, 0, 0, 'M2'],
  MKS: [2, 0, 2, 0, 0, 0, 'MKS2'],
  LM2: [2, 1, -2, 1, 0, -180, 'M2'],
  L2: [2, 1, 0, -1, 0, -180, 'L2'],
  T2: [2, 2, -3, 0, 1, 0, null],
  S2: [2, 2, -2, 0, 0, 0, null],
  R2: [2, 2, -1, 0, -1, -180, null],
  K2: [2, 2, 0, 0, 0, 0, 'K2'],
  M3: [3, 0, 0, 0, 0, -180, 'M3'],
  MN4: [4, -1, 0, 1, 0, 0, 'M4'],
  M4: [4, 0, 0, 0, 0, 0, 'M4'],
  MS4: [4, 2, -2, 0, 0, 0, 'M2'],
  N4: [4, -2, 0, 2, 0, 0, 'M4'],
  S4: [4, 4, -4, 0, 0, 0, null],
  M6: [6, 0, 0, 0, 0, 0, 'M6'],
  M8: [8, 0, 0, 0, 0, 0, 'M8'],
};

// Schureman's nodal factors f and angles u (degrees), from the Moon's node N and perigee p.
function nodalCorrections({ N, p }) {
  const half = (N % 360) * RAD / 2;
  const a = Math.atan2(1.01883 * Math.sin(half), Math.cos(half));
  const b = Math.atan2(0.64412 * Math.sin(half), Math.cos(half));
  const nu = a - b;
  const xi = (N % 360) * RAD - a - b;
  const I = Math.acos(0.9137 - 0.03569 * Math.cos(N * RAD));
  const sinI = Math.sin(I);
  const sin2I = Math.sin(2 * I);
  const deg = radians => radians / RAD;
  const M2 = { f: Math.cos(I / 2) ** 4 / 0.9154, u: deg(2 * xi - 2 * nu) };
  const nuK1 = Math.atan2(sin2I * Math.sin(nu), sin2I * Math.cos(nu) + 0.3347);
  const twoNuK2 = Math.atan2(sinI ** 2 * Math.sin(2 * nu), sinI ** 2 * Math.cos(2 * nu) + 0.0727);
  const K2 = { f: Math.sqrt(19.0444 * sinI ** 4 + 2.7702 * sinI ** 2 * Math.cos(2 * nu) + 0.0981), u: -deg(twoNuK2) };
  const tanHalfI2 = Math.tan(I / 2) ** 2;
  const P2 = 2 * (p * RAD - xi);
  const R = Math.atan2(Math.sin(P2), 1 / (6 * tanHalfI2) - Math.cos(P2));
  return {
    M2,
    M3: { f: M2.f ** 1.5, u: 1.5 * M2.u },
    M4: { f: M2.f ** 2, u: 2 * M2.u },
    M6: { f: M2.f ** 3, u: 3 * M2.u },
    M8: { f: M2.f ** 4, u: 4 * M2.u },
    MSf: { f: M2.f, u: -M2.u },
    L2: { f: M2.f * Math.sqrt(1 - 12 * tanHalfI2 * Math.cos(P2) + 36 * tanHalfI2 ** 2), u: M2.u - deg(R) },
    K2,
    MKS2: { f: M2.f * K2.f, u: M2.u + K2.u },
    O1: { f: sinI * Math.cos(I / 2) ** 2 / 0.38, u: deg(2 * xi - nu) },
    K1: { f: Math.sqrt(0.8965 * sin2I ** 2 + 0.6001 * sin2I * Math.cos(nu) + 0.1006), u: -deg(nuK1) },
    J1: { f: sin2I / 0.7214, u: -deg(nu) },
    OO1: { f: sinI * Math.sin(I / 2) ** 2 / 0.0164, u: deg(-2 * xi - nu) },
    Mm: { f: (2 / 3 - sinI ** 2) / 0.5021, u: 0 },
    Mf: { f: sinI ** 2 / 0.1578, u: deg(-2 * xi) },
  };
}

// A gauge of tide-gauges.json, ready to predict: its constituents' amplitudes in metres, phases, arguments.
function tideGauge(row, names) {
  const [lat, lon, firstYear, lastYear, amplitudes, phases] = row;
  const waves = names.map((name, k) => ({ name, amplitude: amplitudes[k] / 100, phase: phases[k],
    doodson: TIDE_CONSTITUENTS[name] }))
    .filter(wave => wave.amplitude > 0);
  for (const wave of waves) {
    const [tau, s, h, p, p1] = wave.doodson;
    wave.speed = tau * (15 + RATES.h - RATES.s) + s * RATES.s + h * RATES.h + p * RATES.p + p1 * RATES.p1;
  }
  return { at: [lat, lon], years: [firstYear, lastYear], waves };
}

// The heights every step from start, in metres; the nodal corrections, which drift a few hundredths of a
// degree a day, taken afresh each day.
function tideHeights(gauge, start, count, stepMs) {
  const heights = new Float64Array(count);
  const perDay = Math.max(1, Math.floor(24 * TIDE_HOUR_MS / stepMs));
  for (let first = 0; first < count; first += perDay) {
    const at = start + first * stepMs;
    const longitudes = meanLongitudes(at);
    const nodal = nodalCorrections(longitudes);
    const tau = (((at % (24 * TIDE_HOUR_MS)) + 24 * TIDE_HOUR_MS) % (24 * TIDE_HOUR_MS)) / TIDE_HOUR_MS * 15 + longitudes.h - longitudes.s;
    const terms = gauge.waves.map(({ amplitude, phase, doodson: [nTau, nS, nH, nP, nP1, offset, key], speed }) => {
      const { f, u } = key ? nodal[key] : { f: 1, u: 0 };
      const argument = nTau * tau + nS * longitudes.s + nH * longitudes.h + nP * longitudes.p + nP1 * longitudes.p1 + offset;
      return { amplitude: f * amplitude, phase: (argument + u - phase) * RAD, step: speed * RAD * stepMs / TIDE_HOUR_MS };
    });
    for (let k = first; k < Math.min(count, first + perDay); k++) {
      let height = 0;
      for (const term of terms) height += term.amplitude * Math.cos(term.phase + term.step * (k - first));
      heights[k] = height;
    }
  }
  return heights;
}

// High and low waters between two dates: the turning points of the heights every few minutes, each placed
// on the parabola through its neighbours.
function tideExtremes(gauge, start, end, stepMinutes = 6) {
  const stepMs = stepMinutes * 60_000;
  const count = Math.ceil((end - start) / stepMs) + 1;
  const heights = tideHeights(gauge, start - stepMs, count + 2, stepMs);
  const extremes = [];
  for (let k = 1; k <= count; k++) {
    const [before, here, after] = [heights[k - 1], heights[k], heights[k + 1]];
    const high = here > before && here >= after;
    if (!high && !(here < before && here <= after)) continue;
    const curve = before - 2 * here + after;
    const shift = curve ? (before - after) / (2 * curve) : 0;
    extremes.push({ at: start + (k - 1 + shift) * stepMs, height: here - (before - after) * shift / 4, high });
  }
  return extremes;
}

// The lowest astronomical tide: the lowest of the low waters over a whole nodal cycle, 19 years from 2020,
// sought every half hour (the parabola then misses a low water's height by a millimetre).
function lowestTide(gauge) {
  return tideExtremes(gauge, Date.UTC(2020, 0, 1), Date.UTC(2039, 0, 1), 30)
    .reduce((lowest, one) => (one.high ? lowest : Math.min(lowest, one.height)), Infinity);
}
