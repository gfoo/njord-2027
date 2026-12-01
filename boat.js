// The boat's passage along a route, from the wind of past years and the settings of the routes file:
// the miles in light air, and close-hauled when the boat motors there, under engine; the rest under
// sail at the mean speed, tacking stretching the miles sailed closer to the wind than it points.
// A leg sailed by day only stops from sunset to sunrise.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// The wind's shares with light air below the engine's threshold. A file written before the wind by
// knot existed keeps the threshold its wind was computed with: thresholdKn says which.
function windBelow(stats, motorKn, computedKn) {
  const by = stats.bySpeed;
  if (!by) {
    return {
      thresholdKn: computedKn,
      shares: stats.shares,
      offBow: stats.offBow,
      closeByYear: Object.fromEntries(Object.entries(stats.byYear).map(([year, shares]) => [year, shares.close])),
    };
  }
  const threshold = Math.max(0, Math.min(SPEED_BINS - 1, Math.round(motorKn)));
  const sum = (list, from, to) => list.slice(from, to).reduce((a, b) => a + b, 0);
  const above = list => sum(list, threshold, SPEED_BINS);
  return {
    thresholdKn: threshold,
    shares: {
      ...stats.shares,
      light: sum(by.close, 0, threshold) + sum(by.reach, 0, threshold) + sum(by.run, 0, threshold),
      close: above(by.close),
      reach: above(by.reach),
      run: above(by.run),
    },
    offBow: by.offBow.map(above),
    closeByYear: Object.fromEntries(Object.entries(by.closeByYear).map(([year, list]) => [year, above(list)])),
  };
}

// one: { nm, stats, mode }. Null for a route sailed by sea whose wind is not computed yet.
// A route in a straight line goes through a canal, where a sailing boat motors.
function passage(one, { sailKn, pointingDeg, boat, computedKn }) {
  if (one.mode === ROUTE_MODES.straight) {
    const hours = one.nm / boat.motorSpeedKn;
    return { hours, sailHours: 0, motorHours: hours, litres: hours * boat.litresPerHour, waterNm: one.nm, motorNm: one.nm, wind: null };
  }
  if (!one.stats) return null;
  const wind = windBelow(one.stats, boat.motorKn, computedKn);
  const radians = degrees => degrees * Math.PI / 180;
  let upwind = 0;
  let stretch = 0;
  wind.offBow.forEach((share, degree) => {
    const off = degree + 0.5;
    if (off >= pointingDeg) return;
    upwind += share;
    // Tacking, the boat makes good cos(pointing) / cos(angle) of its speed: the miles it sails grow as much.
    stretch += share * (Math.cos(radians(off)) / Math.cos(radians(pointingDeg)) - 1);
  });
  const motoring = boat.upwind === 'moteur';
  const motorShare = wind.shares.light + (motoring ? upwind : 0);
  const motorNm = one.nm * motorShare;
  const sailNm = one.nm * (1 - motorShare + (motoring ? 0 : stretch));
  const motorHours = motorNm / boat.motorSpeedKn;
  const sailHours = sailNm / sailKn;
  return {
    hours: motorHours + sailHours,
    sailHours,
    motorHours,
    litres: motorHours * boat.litresPerHour,
    waterNm: sailNm + motorNm,
    motorNm,
    wind,
  };
}

// What the tank gives before its reserve.
const usableLitres = boat => boat.tankL * (1 - boat.reservePct / 100);

// Sunrise and sunset of the UTC day of ms at a place, or null where the sun does not rise or set.
function sunOf(ms, at) {
  const noon = new Date(ms);
  noon.setUTCHours(12, 0, 0, 0);
  const { sunrise, sunset } = SunCalc.getTimes(noon, at.lat, at.lng);
  return Number.isNaN(sunrise.getTime()) || Number.isNaN(sunset.getTime()) ? null : [sunrise.getTime(), sunset.getTime()];
}

// When a leg arrives, and the nights it stops: by day only, the boat is under way from sunrise to
// sunset, the sun reckoned where it is each morning (placeAt(fraction of the hours done)); jour et
// nuit, it sails on. Without SunCalc, or where the sun does not set, it sails on too.
function legSchedule(departs, hours, byDay, placeAt) {
  if (!byDay || !(hours > 0) || typeof SunCalc === 'undefined') return { departs, arrives: departs + hours * HOUR_MS, stops: [] };
  const total = hours * HOUR_MS;
  const stops = [];
  const stop = (from, to) => {
    if (stops.length && stops.at(-1)[1] === from) stops.at(-1)[1] = to;
    else stops.push([from, to]);
  };
  let t = departs;
  let left = total;
  // A guard against a sun that never lets it go: a leg of weeks is beyond any planned one.
  for (let day = 0; left > 0 && day < 400; day++) {
    const sun = sunOf(t, placeAt((total - left) / total));
    if (!sun) {
      t += left;
      left = 0;
    } else if (t < sun[0]) {
      stop(t, sun[0]);
      t = sun[0];
    } else if (t >= sun[1]) {
      const midnight = (Math.floor(t / DAY_MS) + 1) * DAY_MS;
      stop(t, midnight);
      t = midnight;
    } else {
      const run = Math.min(left, sun[1] - t);
      t += run;
      left -= run;
    }
  }
  return { departs, arrives: t, stops };
}

// The hours under way at ms, the nights left out.
function hoursUnderWay(schedule, ms) {
  const stopped = schedule.stops.reduce((sum, [from, to]) => sum + Math.max(0, Math.min(ms, to) - from), 0);
  return Math.max(0, Math.min(ms, schedule.arrives) - schedule.departs - stopped) / HOUR_MS;
}

// When the boat has been under way so many hours.
function timeUnderWay(schedule, hours) {
  let t = schedule.departs + hours * HOUR_MS;
  for (const [from, to] of schedule.stops) {
    if (t > from) t += to - from;
  }
  return Math.min(t, schedule.arrives);
}

const stopAt = (schedule, ms) => schedule.stops.find(([from, to]) => ms >= from && ms < to) ?? null;

// The calendar days a leg spans, its first and last included.
const daysSpanned = ({ departs, arrives }) => Math.floor(arrives / DAY_MS) - Math.floor(departs / DAY_MS) + 1;

// The passage in each year of the wind's archive: the shares by knot of that year, the angles off
// the bow scaled as its close-hauled hours are. Null when the wind has no years by knot.
function passagesByYear(one, settings) {
  const by = one.stats?.bySpeed;
  if (!by?.years) return null;
  return Object.entries(by.years).map(([year, shares]) => {
    const scaled = by.offBow.map(knots => knots.map((value, k) => (by.close[k] ? value * shares.close[k] / by.close[k] : 0)));
    const stats = { ...one.stats, bySpeed: { ...by, close: shares.close, reach: shares.reach, run: shares.run, offBow: scaled } };
    return { year, ...passage({ ...one, stats }, settings) };
  });
}

// The worst of the archive's years: the slowest for the time at sea, the one most under engine for
// the diesel. A route in a straight line (a canal) has no years: its one passage. Null without wind.
function worstPassage(one, settings) {
  const years = passagesByYear(one, settings);
  if (!years) {
    const only = passage(one, settings);
    return only && { hours: only.hours, litres: only.litres, hoursYear: null, litresYear: null, byYear: false };
  }
  const slowest = years.reduce((a, b) => (b.hours > a.hours ? b : a));
  const thirstiest = years.reduce((a, b) => (b.litres > a.litres ? b : a));
  return { hours: slowest.hours, litres: thirstiest.litres, hoursYear: slowest.year, litresYear: thirstiest.year, byYear: true };
}

// What the voyage needs between two stops where diesel, water or food can be had, leg by leg, at the
// worst: legs as { days, litres, refill: { fuel, water, food } } where refill says what the arrival
// stop gives (true, false or null for unknown, which counts as nothing). The voyage leaves full.
function autonomyRun(legs, boat) {
  const since = { fuel: 0, water: 0, food: 0 };
  return legs.map(({ days, litres, refill }) => {
    // A leg whose litres are unknown leaves the diesel unknown until the next refill.
    since.fuel = since.fuel == null || litres == null ? null : since.fuel + litres;
    since.water += days * (boat.crew ?? 0) * (boat.waterPerPersonL ?? 0);
    since.food += days;
    const need = { ...since };
    for (const key of Object.keys(since)) if (refill[key] === true) since[key] = 0;
    return {
      need,
      short: {
        fuel: need.fuel != null && need.fuel > usableLitres(boat),
        water: boat.waterL != null && boat.crew != null && boat.waterPerPersonL != null && need.water > boat.waterL,
        food: boat.foodDays != null && need.food > boat.foodDays,
      },
    };
  });
}
