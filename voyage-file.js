// The voyage file, `*.voyage.json`: what the map edits and saves. What one types (the boat, the
// stops, the legs, their manual routes, the points of vigilance) is kept apart from what the map
// computes (paths, wind, ranges): each computed entry says what it was computed for, and one that no
// longer matches is dropped and computed again, never shown.
//
// A stop is where a leg ends and the next one starts: a fixed point, where the boat must go, or a
// zone, a polygon somewhere in which it will stop, with its candidate ports and anchorages and a
// reference that the routes and the timeline follow until one is chosen.

const VOYAGE_FORMAT = 'voyage/1';
const ROUTE_NAMES = { auto: 'auto', manual: 'manuel' };
const ROUTE_MODES = { sea: 'mer', straight: 'ligne droite' };
const DEFAULT_DEPARTURE_HOUR = 8;
const SPEED_BINS = 16;
const WIND_SHARES = ['close', 'reach', 'run', 'light', 'strong', 'gale'];
const WIND_DEFAULTS = {
  source: 'Open-Meteo, archives horaires',
  years: [2016, 2025],
  marginDays: 15,
  spacingNm: 30,
  thresholds: { lightKn: 6, closeHauledDeg: 60, runningDeg: 120, strongKn: 22, galeKn: 28 },
};
const UPWIND_CHOICES = ['bords', 'moteur'];
// Trial values for a Hallberg-Rassy 352 of the 1980s until the owner gives his: the yard's 240 L
// of diesel and 300 L of water, 4 to 5 L/h at 6.5 to 7 kn in brokers' listings, four aboard (the
// workbook's three crew places and the skipper), 4 L of water a person a day (a usual floor
// offshore), a draught of 1.68 m (boat-specs.com and brokers' listings), 50 cm kept under the keel
// (30 to 50 cm is usual). The food carried and the days waiting for weather are choices, not data. The routing over
// past winds sails at 85 % of the polar's speeds (polar.js): a trial value, a loaded cruiser against a rating.
const BOAT_DEFAULTS = {
  name: 'Hallberg-Rassy 352',
  sailKn: 5,
  pointingDeg: 45,
  upwind: 'bords',
  motorKn: 8,
  motorSpeedKn: 6,
  litresPerHour: 4,
  tankL: 240,
  reservePct: 20,
  waterL: 300,
  crew: 4,
  waterPerPersonL: 4,
  foodDays: null,
  waitDays: 2,
  draftM: 1.68,
  underKeelM: 0.5,
  polarPct: 85,
};
const WATCH_TYPES = ['Courant', 'Haut-fond', 'Météo locale', 'Trafic', 'Zone réglementée', 'Écluse ou pont',
  'Port', 'Abri', 'Mouillage', 'Formalités', 'Autre'];
const WATCH_LEVELS = ['Danger', 'Attention', 'Info'];
const WATCH_DEFAULTS = { type: 'Autre', level: 'Attention' };
// The points whose depth decides when the boat gets there or through, with the tide: a shoal, a shelter, an
// anchorage (where a leg sailed by day spends the night).
const DEPTH_TYPES = ['Haut-fond', 'Abri', 'Mouillage'];
const CANDIDATE_KINDS = ['port', 'marina', 'mouillage'];
const SERVICES = { fuel: 'gasoil', water: 'eau', food: 'vivres' };
// How a stop is entered and left; unknown is null. « selon la marée »: a sill, a lock, a bar, an estuary,
// a harbour that dries.
const ACCESS = ['à toute heure', 'selon la marée'];
// What limits a stop entered by the tide, over its sill or bar or in its channel: the depth in metres
// under the chart datum, below zero where it dries; unknown is null.
const depthValue = value => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

const formatPoints = points => points.map(([lat, lon]) => `${lat.toFixed(4)}, ${lon.toFixed(4)}`).join('; ');

// What a route's wind was computed for: the leg's dates, its two ends, the way it goes.
function routeFingerprint(leg, mode, passages) {
  return `${leg['Départ prévu']} → ${leg['Arrivée prévue']} · ` +
    `${formatPoints([leg['Position embarquement']])} → ${formatPoints([leg['Position débarquement']])} · ` +
    `${mode} · passages : ${formatPoints(passages) || 'aucun'}`;
}

// What a route's path was computed for: its ends and the way it goes, whatever the dates.
const pathFingerprint = (leg, mode, passages) =>
  `${formatPoints([leg['Position embarquement'], ...passages, leg['Position débarquement']])} · ${mode}`;

const stopReference = stop => stop.candidates.find(candidate => candidate.id === stop.reference) ?? null;
const stopPosition = stop => stopReference(stop)?.at ?? stop.at;
const stopName = stop => stopReference(stop)?.name ?? stop.names[0] ?? stop.id;
// A zone not drawn yet stands at its reference, like a fixed point.
const stopZone = stop => (!stop.fixed && stop.zone?.length >= 3 ? stop.zone : null);
// What a stop offers, from its chosen candidate when it is a zone: true, false or null for unknown.
const stopServices = stop => (stop.fixed ? stop.services : stopReference(stop)?.services) ?? { fuel: null, water: null, food: null };
const stopAccess = stop => (stop.fixed ? stop.access : stopReference(stop)?.access) ?? null;
const stopDepth = stop => (stop.fixed ? stop.depth : stopReference(stop)?.depth) ?? null;

const isPosition = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) &&
  Math.abs(value[0]) <= 90 && Math.abs(value[1]) <= 180;
const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));
const serviceValue = value => (value === true || value === false ? value : null);
const accessValue = value => (ACCESS.includes(value) ? value : null);

function normalServices(services) {
  return Object.fromEntries(Object.keys(SERVICES).map(key => [key, serviceValue(services?.[key])]));
}

function normalStop(raw, errors) {
  const where = `escale ${raw?.id ?? '?'}`;
  if (!raw || typeof raw.id !== 'string' || !raw.id) {
    errors.push('une escale sans identifiant');
    return null;
  }
  if (!isPosition(raw.at)) errors.push(`${where} : position illisible`);
  const zone = Array.isArray(raw.zone) ? raw.zone.filter(isPosition) : null;
  const candidates = (Array.isArray(raw.candidates) ? raw.candidates : []).filter(candidate => {
    if (candidate && typeof candidate.id === 'string' && isPosition(candidate.at)) return true;
    errors.push(`${where} : un candidat sans identifiant ou sans position`);
    return false;
  }).map(candidate => ({
    id: candidate.id,
    name: String(candidate.name ?? '').trim() || 'Sans nom',
    kind: CANDIDATE_KINDS.includes(candidate.kind) ? candidate.kind : 'port',
    at: candidate.at,
    services: normalServices(candidate.services),
    access: accessValue(candidate.access),
    depth: depthValue(candidate.depth),
    source: String(candidate.source ?? '').trim(),
    note: String(candidate.note ?? '').trim(),
  }));
  return {
    id: raw.id,
    names: (Array.isArray(raw.names) ? raw.names : []).map(String).filter(Boolean),
    at: raw.at,
    fixed: raw.fixed !== false,
    zone: zone?.length ? zone : null,
    candidates,
    reference: candidates.some(candidate => candidate.id === raw.reference) ? raw.reference : null,
    chooseBy: isDay(raw.chooseBy) ? raw.chooseBy : null,
    services: normalServices(raw.services),
    access: accessValue(raw.access),
    depth: depthValue(raw.depth),
    servicesSource: String(raw.servicesSource ?? '').trim(),
  };
}

// A leg's two ends are its stops' references: chosen in a zone, they move the leg.
function placeLegs(legs) {
  for (const leg of legs) {
    leg['Position embarquement'] = stopPosition(leg.from);
    leg['Position débarquement'] = stopPosition(leg.to);
  }
}

// The voyage as the map draws it, or an Error naming what is unreadable.
function readVoyage(data, name) {
  if (!data || typeof data !== 'object' || !String(data.format ?? '').startsWith('voyage/')) {
    throw new Error("ce n'est pas un fichier de voyage");
  }
  const errors = [];
  const stops = (Array.isArray(data.stops) ? data.stops : []).map(raw => normalStop(raw, errors)).filter(Boolean);
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  if (byId.size !== stops.length) errors.push('deux escales ont le même identifiant');
  const legs = (Array.isArray(data.legs) ? data.legs : []).map(raw => {
    const number = String(raw?.number ?? '').trim();
    const where = `étape ${number || '?'}`;
    for (const key of ['start', 'end']) if (!isDay(raw?.[key])) errors.push(`${where} : date « ${raw?.[key] ?? ''} » illisible`);
    const from = byId.get(raw?.from);
    const to = byId.get(raw?.to);
    if (!from || !to) errors.push(`${where} : escale de départ ou d'arrivée inconnue`);
    const manual = raw?.manual?.passages?.length ? manualOf(raw.manual.passages.filter(isPosition),
      Object.values(ROUTE_MODES).includes(raw.manual.mode) ? raw.manual.mode : ROUTE_MODES.sea,
      Array.isArray(raw.manual.routingVia) ? raw.manual.routingVia : []) : null;
    return {
      'Étape': number,
      'Zone / itinéraire': String(raw?.title ?? ''),
      'Embarquement hypothétique': String(raw?.fromName ?? from?.names[0] ?? ''),
      'Débarquement hypothétique': String(raw?.toName ?? to?.names[0] ?? ''),
      'Départ prévu': raw?.start,
      'Arrivée prévue': raw?.end,
      'Distance estimée (NM)': raw?.workbookDistance ?? '',
      from,
      to,
      mode: Object.values(ROUTE_MODES).includes(raw?.mode) ? raw.mode : ROUTE_MODES.sea,
      manual,
      byDay: raw?.byDay === true,
      note: String(raw?.note ?? ''),
    };
  });
  if (!legs.length) errors.push('aucune étape');
  if (new Set(legs.map(leg => leg['Étape'])).size !== legs.length) errors.push('deux étapes ont le même numéro');
  const points = (Array.isArray(data.points) ? data.points : []).filter(point => {
    if (legs.some(leg => leg['Étape'] === point?.leg) && isPosition(point.at)) return true;
    errors.push(`un point de vigilance sans étape connue ou sans position (${point?.title ?? ''})`);
    return false;
  }).map(point => ({
    leg: point.leg,
    at: point.at,
    type: WATCH_TYPES.includes(point.type) ? point.type : WATCH_DEFAULTS.type,
    level: WATCH_LEVELS.includes(point.level) ? point.level : WATCH_DEFAULTS.level,
    title: String(point.title ?? ''),
    note: String(point.note ?? ''),
    source: String(point.source ?? ''),
    recheck: point.recheck === true,
    depth: DEPTH_TYPES.includes(point.type) ? depthValue(point.depth) : null,
  }));
  if (errors.length) throw new Error(errors.join(' ; '));
  placeLegs(legs);

  const boat = { ...BOAT_DEFAULTS };
  for (const [key, value] of Object.entries(data.boat ?? {})) {
    if (!(key in BOAT_DEFAULTS)) continue;
    if (key === 'name') boat.name = String(value ?? '');
    else if (key === 'upwind') boat.upwind = UPWIND_CHOICES.includes(value) ? value : BOAT_DEFAULTS.upwind;
    else boat[key] = value == null || value === '' ? null : Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : BOAT_DEFAULTS[key];
  }
  // The engine's model and the tide's windows need every one of their numbers.
  for (const key of ['sailKn', 'pointingDeg', 'motorKn', 'motorSpeedKn', 'litresPerHour', 'tankL', 'reservePct', 'draftM', 'underKeelM', 'polarPct']) {
    boat[key] ??= BOAT_DEFAULTS[key];
  }

  const computed = new Map((data.computed?.routes ?? []).map(entry => [`${entry.leg}|${entry.route}`, entry]));
  const routes = legs.flatMap(leg => {
    const list = [{ leg, name: ROUTE_NAMES.auto, mode: leg.mode, passages: [] }];
    if (leg.manual) list.push({ leg, name: ROUTE_NAMES.manual, mode: leg.manual.mode, passages: leg.manual.passages });
    return list.map(route => {
      const entry = computed.get(`${leg['Étape']}|${route.name}`);
      const pathOk = entry?.pathFor === pathFingerprint(leg, route.mode, route.passages) && entry.path?.length >= 2;
      const windOk = entry?.windFor === routeFingerprint(leg, route.mode, route.passages) && entry.wind;
      return { ...route, path: pathOk ? entry.path : null, nm: pathOk ? entry.nm : null, pathFor: pathOk ? entry.pathFor : null,
        stats: windOk ? entry.wind : null, windFor: windOk ? entry.windFor : null };
    });
  });
  const wind = { ...WIND_DEFAULTS, ...data.wind, thresholds: { ...WIND_DEFAULTS.thresholds, ...data.wind?.thresholds } };
  return {
    name,
    title: String(data.title ?? 'Voyage'),
    source: data.source ?? {},
    stops,
    legs,
    routes,
    watch: points,
    speed: boat.sailKn,
    pointing: boat.pointingDeg,
    departure: Number.isInteger(data.departureHourUtc) ? data.departureHourUtc : DEFAULT_DEPARTURE_HOUR,
    boat,
    dayLegs: legs.filter(leg => leg.byDay).map(leg => leg['Étape']),
    wind,
    ranges: Array.isArray(data.computed?.ranges) ? data.computed.ranges : [],
    candidateRoutes: Array.isArray(data.computed?.candidateRoutes) ? data.computed.candidateRoutes : [],
  };
}

// Shares kept to a millionth: finer says nothing more, and would double the file.
const roundShares = value => (Array.isArray(value) ? value.map(roundShares)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roundShares(item)]))
    : typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value);

// The file to save, from the state of the map. routes: { leg, name, mode, passages, path, nm, stats }
// as drawn; ranges and candidateRoutes: computed entries still valid.
function voyageData({ title, source, stops, legs, manual, dayLegs, points, boat, departure, wind, routes, ranges, candidateRoutes }) {
  const round = value => Math.round(value * 1e4) / 1e4;
  const path = list => list.map(([lat, lon]) => [round(lat), round(lon)]);
  return {
    format: VOYAGE_FORMAT,
    title,
    source,
    savedAt: new Date().toISOString().slice(0, 19) + 'Z',
    boat,
    departureHourUtc: departure,
    stops: stops.map(stop => ({
      id: stop.id,
      names: stop.names,
      at: stop.at,
      fixed: stop.fixed,
      ...(stop.fixed ? { services: stop.services, access: stop.access, depth: stop.depth, servicesSource: stop.servicesSource } : {}),
      ...(!stop.fixed ? { zone: stop.zone, candidates: stop.candidates, reference: stop.reference, chooseBy: stop.chooseBy } : {}),
    })),
    legs: legs.map(leg => ({
      number: leg['Étape'],
      title: leg['Zone / itinéraire'],
      ...(leg.note?.trim() ? { note: leg.note.trim() } : {}),
      from: leg.from.id,
      to: leg.to.id,
      fromName: leg['Embarquement hypothétique'],
      toName: leg['Débarquement hypothétique'],
      start: leg['Départ prévu'],
      end: leg['Arrivée prévue'],
      workbookDistance: leg['Distance estimée (NM)'],
      mode: leg.mode,
      byDay: dayLegs.has(leg['Étape']),
      manual: manual.get(leg['Étape']) ?? null,
    })),
    points,
    wind,
    computed: {
      routes: routes.filter(route => route.path).map(route => ({
        leg: route.leg['Étape'],
        route: route.name,
        pathFor: pathFingerprint(route.leg, route.mode, route.passages),
        path: path(route.path),
        nm: Math.round(route.nm * 10) / 10,
        ...(route.stats ? { windFor: routeFingerprint(route.leg, route.mode, route.passages), wind: roundShares(route.stats) } : {}),
      })),
      ranges,
      candidateRoutes,
    },
  };
}

// JSON indented down to the objects, each list of numbers on one line: the file stays readable.
function voyageText(value, indent = 0) {
  const pad = '  '.repeat(indent);
  const inner = '  '.repeat(indent + 1);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (!entries.length) return '{}';
    return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${voyageText(item, indent + 1)}`).join(',\n')}\n${pad}}`;
  }
  if (Array.isArray(value) && value.some(item => item && typeof item === 'object' && !Array.isArray(item))) {
    return `[\n${value.map(item => `${inner}${voyageText(item, indent + 1)}`).join(',\n')}\n${pad}]`;
  }
  return JSON.stringify(value);
}

// The stops of legs given as [departure name, departure position, arrival name, arrival position]:
// where a leg arrives where the next one leaves, one stop with every name the workbook gives it.
function chainStops(ends, previous = []) {
  const stops = [];
  const legEnds = ends.map(([fromName, fromAt, toName, toAt], i) => {
    const last = stops.at(-1);
    let from = last && i > 0 && formatPoints([last.at]) === formatPoints([fromAt]) ? last : null;
    if (!from) {
      from = { at: fromAt, names: [] };
      stops.push(from);
    }
    if (fromName && !from.names.includes(fromName)) from.names.push(fromName);
    const to = { at: toAt, names: toName ? [toName] : [] };
    stops.push(to);
    return [from, to];
  });
  // A stop keeps what was made of it (zone, candidates, choice) when its place in the chain is the same.
  stops.forEach((stop, i) => {
    const kept = previous[i];
    Object.assign(stop, normalStop({
      ...(kept ?? {}),
      id: kept?.id ?? `escale-${String(i).padStart(2, '0')}`,
      names: stop.names,
      at: stop.at,
      fixed: kept ? kept.fixed : true,
    }, []));
  });
  return legEnds;
}

// An old routes file (.xlsx, readRoutesFile) as a voyage file, nothing of it lost.
function voyageFromRoutesFile(parsed) {
  const ends = parsed.legs.map(leg => [leg['Embarquement hypothétique'], leg['Position embarquement'],
    leg['Débarquement hypothétique'], leg['Position débarquement']]);
  const legEnds = chainStops(ends);
  const stops = [...new Set(legEnds.flat())];
  const routeOf = (leg, name) => parsed.routes.find(route => route.leg === leg && route.name === name);
  const legs = parsed.legs.map((leg, i) => ({ ...leg, from: legEnds[i][0], to: legEnds[i][1], mode: routeOf(leg, ROUTE_NAMES.auto)?.mode ?? ROUTE_MODES.sea }));
  const manual = new Map(parsed.legs.flatMap(leg => {
    const route = routeOf(leg, ROUTE_NAMES.manual);
    return route?.passages.length ? [[leg['Étape'], { mode: route.mode, passages: route.passages }]] : [];
  }));
  const routes = parsed.routes.filter(route => route.path).map(route => ({ ...route, leg: legs[parsed.legs.indexOf(route.leg)],
    nm: route.nm ?? route.path.slice(1).reduce((sum, to, i) => sum + greatCircleNm(route.path[i], to), 0),
    stats: route.stats && (({ rows, fingerprint, ...stats }) => stats)(route.stats) }));
  return voyageData({
    title: parsed.title,
    source: { workbook: parsed.workbook, routesFile: parsed.name, importedOn: new Date().toISOString().slice(0, 10) },
    stops,
    legs,
    manual,
    dayLegs: new Set(parsed.dayLegs),
    points: parsed.watch,
    boat: { ...BOAT_DEFAULTS, ...parsed.boat, sailKn: parsed.speed, pointingDeg: parsed.pointing },
    departure: parsed.departure,
    wind: parsed.wind,
    routes,
    ranges: [],
    candidateRoutes: [],
  });
}

// « Planning équipiers » of the owner's workbook: its public columns only, never the crew.
const WORKBOOK_SHEET = 'Planning équipiers';
const WORKBOOK_COLUMNS = ['Étape', 'Départ prévu', 'Arrivée prévue', 'Zone / itinéraire', 'Embarquement hypothétique',
  'Débarquement hypothétique', 'Distance estimée (NM)', 'Position embarquement', 'Position débarquement'];

function workbookDay(value) {
  if (typeof value === 'number') return new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000).toISOString().slice(0, 10);
  const text = String(value ?? '').trim();
  if (isDay(text.slice(0, 10))) return text.slice(0, 10);
  throw new Error(`« ${text} » n'est pas une date`);
}

function workbookPosition(value) {
  const match = String(value ?? '').match(/^\s*(-?\d+(?:[.,]\d+)?)\s*[,;]\s*(-?\d+(?:[.,]\d+)?)\s*$/);
  const at = match && [Number(match[1].replace(',', '.')), Number(match[2].replace(',', '.'))];
  if (!at || !isPosition(at)) throw new Error(`« ${value ?? ''} » n'est pas « latitude, longitude »`);
  return at;
}

// The legs, dates and ports of the workbook into a voyage, or a new one: what was made of it (zones,
// candidates, routes, points, settings) is kept for every leg the workbook still has.
function voyageFromWorkbook(book, fileName, current) {
  const rows = readSheet(book, WORKBOOK_SHEET);
  if (!rows) throw new Error(`onglet « ${WORKBOOK_SHEET} » absent`);
  const headerIndex = rows.findIndex(row => row[0]?.value === 'Étape');
  if (headerIndex < 0) throw new Error(`ligne d'en-tête « Étape » introuvable dans « ${WORKBOOK_SHEET} »`);
  const column = Object.fromEntries(rows[headerIndex].map((cell, i) => [cell.value, i]));
  const missing = WORKBOOK_COLUMNS.filter(name => !(name in column));
  if (missing.length) throw new Error(`colonnes absentes : ${missing.join(', ')}`);
  const errors = [];
  const read = rows.slice(headerIndex + 1).filter(row => row[column['Étape']]?.value != null && row[column['Étape']].value !== '')
    .map(row => {
      const value = name => row[column[name]]?.value ?? null;
      const number = typeof value('Étape') === 'number' ? String(value('Étape')).padStart(2, '0') : String(value('Étape')).trim();
      const leg = { 'Étape': number };
      for (const name of ['Zone / itinéraire', 'Embarquement hypothétique', 'Débarquement hypothétique', 'Distance estimée (NM)']) {
        leg[name] = String(value(name) ?? '').trim();
      }
      for (const name of ['Départ prévu', 'Arrivée prévue']) {
        try { leg[name] = workbookDay(value(name)); } catch (error) { errors.push(`étape ${number}, ${name} : ${error.message}`); }
      }
      for (const name of ['Position embarquement', 'Position débarquement']) {
        try { leg[name] = workbookPosition(value(name)); } catch (error) { errors.push(`étape ${number}, ${name} : ${error.message}`); }
      }
      return leg;
    });
  if (errors.length) throw new Error(errors.join(' ; '));
  if (!read.length) throw new Error('aucune étape');

  const previous = current ? current.legs : [];
  const previousStops = current ? chainOrder(current) : [];
  const legEnds = chainStops(read.map(leg => [leg['Embarquement hypothétique'], leg['Position embarquement'],
    leg['Débarquement hypothétique'], leg['Position débarquement']]), previousStops);
  const stops = [...new Set(legEnds.flat())];
  const legs = read.map((leg, i) => {
    const before = previous.find(other => other['Étape'] === leg['Étape']);
    const canal = /canal/i.test(leg['Zone / itinéraire']);
    return { ...leg, from: legEnds[i][0], to: legEnds[i][1], mode: before?.mode ?? (canal ? ROUTE_MODES.straight : ROUTE_MODES.sea),
      note: before?.note ?? '' };
  });
  const title = String(rows[0]?.[0]?.value ?? '').trim() || current?.title || 'Voyage';
  const kept = number => legs.some(leg => leg['Étape'] === number);
  return {
    data: voyageData({
      title,
      source: { ...(current?.source ?? {}), workbook: fileName, importedOn: new Date().toISOString().slice(0, 10) },
      stops,
      legs,
      manual: new Map(current ? [...current.manual].filter(([number]) => kept(number)) : []),
      dayLegs: new Set(current ? [...current.dayLegs].filter(kept) : []),
      points: current ? current.points.filter(point => kept(point.leg)) : [],
      boat: current?.boat ?? { ...BOAT_DEFAULTS },
      departure: current?.departure ?? DEFAULT_DEPARTURE_HOUR,
      wind: current?.wind ?? WIND_DEFAULTS,
      routes: current ? current.routes.filter(route => kept(route.leg['Étape'])).map(route => ({
        ...route, leg: legs.find(leg => leg['Étape'] === route.leg['Étape']) })) : [],
      ranges: [],
      candidateRoutes: current?.candidateRoutes ?? [],
    }),
    dropped: previous.map(leg => leg['Étape']).filter(number => !kept(number)),
  };
}

// The stops of a voyage in the order of its legs, so that an import finds each in its place.
function chainOrder(current) {
  const seen = [];
  for (const leg of current.legs) for (const stop of [leg.from, leg.to]) if (!seen.includes(stop)) seen.push(stop);
  return seen;
}

// Editing the chain of stops. Each edit takes the file's data (voyageData) and gives it back with
// its legs numbered again from 01; what belongs to a leg (points, manual route, by day, computed
// route) follows it, and `numbers` says what each unchanged leg's old number became.
const STOP_NAMES = { first: 'Départ', last: 'Arrivée', other: 'Nouvelle escale' };
// Between a leg and the one added after it, the days in port a proposal leaves.
const PROPOSED_STAY_DAYS = 2;

const dayMs = day => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, days) => new Date(dayMs(day) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((dayMs(to) - dayMs(from)) / 86_400_000);
const dataStopAt = stop => stop.candidates?.find(candidate => candidate.id === stop.reference)?.at ?? stop.at;
const dataStopName = stop => stop.candidates?.find(candidate => candidate.id === stop.reference)?.name ?? stop.names[0] ?? stop.id;

function newStop(stops, at, name) {
  let n = stops.length;
  while (stops.some(stop => stop.id === `escale-${String(n).padStart(2, '0')}`)) n++;
  return { id: `escale-${String(n).padStart(2, '0')}`, names: [name], at: at.map(value => Math.round(value * 1e4) / 1e4), fixed: true,
    services: { fuel: null, water: null, food: null }, access: null, depth: null, servicesSource: '' };
}

// The days a leg of so many miles is given, both dates counted: a day for each day at the mean speed.
const proposedDays = (nm, sailKn) => Math.max(0, Math.ceil(nm / (sailKn * 24)) - 1);

// How far a point lies from a segment, in nautical miles, on a flat chart: enough to tell which half
// of a leg it belongs to.
function segmentNm(point, a, b) {
  const k = Math.cos(((a[0] + b[0]) / 2) * Math.PI / 180);
  const [px, py, ax, ay, bx, by] = [point[1] * k, point[0], a[1] * k, a[0], b[1] * k, b[0]];
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy) * 60;
}

// The passages the routing must go through are some of the route's own, by position; one no longer among them is dropped.
function manualOf(passages, mode, via = []) {
  if (!passages.length) return null;
  const routingVia = via.filter(at => isPosition(at) && passages.some(passage => passage[0] === at[0] && passage[1] === at[1]));
  return { mode, passages, ...(routingVia.length ? { routingVia } : {}) };
}

// legs: [{ leg, was, points }], the leg as the file writes it, the number it had when it is the same
// leg, its points of vigilance.
function rebuilt(data, stops, legs) {
  const numbers = new Map();
  const numbered = legs.map(({ leg, was }, i) => {
    const number = String(i + 1).padStart(2, '0');
    if (was) numbers.set(was, number);
    return { ...leg, number };
  });
  return {
    data: {
      ...data,
      stops,
      legs: numbered,
      points: legs.flatMap(({ points }, i) => points.map(point => ({ ...point, leg: numbered[i].number }))),
      computed: {
        ...data.computed,
        routes: (data.computed?.routes ?? []).filter(entry => numbers.has(entry.leg)).map(entry => ({ ...entry, leg: numbers.get(entry.leg) })),
      },
    },
    numbers,
  };
}

const unchanged = data => data.legs.map(leg => ({ leg, was: leg.number, points: data.points.filter(point => point.leg === leg.number) }));
const stopById = (data, id) => data.stops.find(stop => stop.id === id);

// A stop placed in a leg cuts it in two. Its dates are shared by the distances; its passages and
// points go to the half they lie nearer, its note to the first.
function insertStop(data, number, at) {
  const index = data.legs.findIndex(leg => leg.number === number);
  const leg = data.legs[index];
  const [from, to] = [stopById(data, leg.from), stopById(data, leg.to)];
  const stop = newStop(data.stops, at, STOP_NAMES.other);
  const [a, b] = [dataStopAt(from), dataStopAt(to)];
  const first = greatCircleNm(a, stop.at);
  const share = first / (first + greatCircleNm(stop.at, b) || 1);
  const cut = addDays(leg.start, Math.round(daysBetween(leg.start, leg.end) * share));
  const nearFirst = at => segmentNm(at, a, stop.at) <= segmentNm(at, stop.at, b);
  const passages = leg.manual?.passages ?? [];
  const via = leg.manual?.routingVia ?? [];
  const points = data.points.filter(point => point.leg === number);
  const common = { workbookDistance: '', byDay: leg.byDay, mode: leg.mode };
  const halves = [
    { leg: { ...leg, ...common, title: `${dataStopName(from)} → ${stop.names[0]}`, to: stop.id, toName: '', end: cut,
      manual: manualOf(passages.filter(nearFirst), leg.manual?.mode, via) }, was: null, points: points.filter(point => nearFirst(point.at)) },
    { leg: { ...leg, ...common, title: `${stop.names[0]} → ${dataStopName(to)}`, from: stop.id, fromName: '', start: cut, note: '',
      manual: manualOf(passages.filter(at => !nearFirst(at)), leg.manual?.mode, via) }, was: null, points: points.filter(point => !nearFirst(point.at)) },
  ];
  const legs = unchanged(data);
  legs.splice(index, 1, ...halves);
  const stops = [...data.stops];
  stops.splice(stops.indexOf(to), 0, stop);
  return rebuilt(data, stops, legs);
}

// A stop after the last one: a new leg, its dates proposed from the mean speed and two days in port.
function appendStop(data, at) {
  const last = data.legs.at(-1);
  const from = stopById(data, last.to);
  const stop = newStop(data.stops, at, STOP_NAMES.other);
  const start = addDays(last.end, PROPOSED_STAY_DAYS);
  const leg = { title: `${dataStopName(from)} → ${stop.names[0]}`, from: from.id, to: stop.id, fromName: '', toName: '', start,
    end: addDays(start, proposedDays(greatCircleNm(dataStopAt(from), stop.at), data.boat?.sailKn ?? BOAT_DEFAULTS.sailKn)),
    workbookDistance: '', mode: ROUTE_MODES.sea, byDay: false, manual: null };
  return rebuilt(data, [...data.stops, stop], [...unchanged(data), { leg, was: null, points: [] }]);
}

// Whether a stop can go: between two legs, which become one, or at either end of the voyage, whose
// leg goes with it. Never the voyage's last leg.
function stopRemoval(data, id) {
  if (data.legs.length < 2) return null;
  const into = data.legs.findIndex(leg => leg.to === id);
  const outOf = data.legs.findIndex(leg => leg.from === id);
  if (into >= 0 && outOf === into + 1) return { merge: into };
  if (into < 0 && outOf === 0) return { drop: 0 };
  if (outOf < 0 && into === data.legs.length - 1) return { drop: into };
  return null;
}

function removeStop(data, id) {
  const removal = stopRemoval(data, id);
  if (!removal) throw new Error('cette escale ne peut pas être retirée');
  const legs = unchanged(data);
  let dropped = null;
  if ('drop' in removal) {
    [dropped] = legs.splice(removal.drop, 1);
  } else {
    const [a, b] = legs.slice(removal.merge, removal.merge + 2);
    const mode = a.leg.mode === b.leg.mode ? a.leg.mode : ROUTE_MODES.sea;
    const passages = [...(a.leg.manual?.passages ?? []), ...(b.leg.manual?.passages ?? [])];
    const via = [...(a.leg.manual?.routingVia ?? []), ...(b.leg.manual?.routingVia ?? [])];
    legs.splice(removal.merge, 2, {
      leg: { ...a.leg, title: `${dataStopName(stopById(data, a.leg.from))} → ${dataStopName(stopById(data, b.leg.to))}`, to: b.leg.to,
        toName: b.leg.toName, end: b.leg.end, workbookDistance: '', mode, byDay: a.leg.byDay && b.leg.byDay,
        manual: manualOf(passages, a.leg.manual?.mode ?? b.leg.manual?.mode, via),
        note: [a.leg.note, b.leg.note].filter(Boolean).join('\n\n') },
      was: null,
      points: [...a.points, ...b.points],
    });
  }
  const used = new Set(legs.flatMap(({ leg }) => [leg.from, leg.to]));
  return { ...rebuilt(data, data.stops.filter(stop => used.has(stop.id)), legs), dropped: dropped && { number: dropped.was, points: dropped.points.length } };
}

// A voyage begun in the map: its title, its first day, its departure and its arrival; the trial boat.
function newVoyageData(title, start, fromAt, toAt) {
  const from = newStop([], fromAt, STOP_NAMES.first);
  const to = newStop([from], toAt, STOP_NAMES.last);
  return {
    format: VOYAGE_FORMAT,
    title,
    source: { createdOn: new Date().toISOString().slice(0, 10) },
    boat: { ...BOAT_DEFAULTS },
    departureHourUtc: DEFAULT_DEPARTURE_HOUR,
    stops: [from, to],
    legs: [{ number: '01', title: `${from.names[0]} → ${to.names[0]}`, from: from.id, to: to.id, fromName: '', toName: '', start,
      end: addDays(start, proposedDays(greatCircleNm(from.at, to.at), BOAT_DEFAULTS.sailKn)), workbookDistance: '',
      mode: ROUTE_MODES.sea, byDay: false, manual: null }],
    points: [],
    wind: WIND_DEFAULTS,
    computed: { routes: [], ranges: [], candidateRoutes: [] },
  };
}
