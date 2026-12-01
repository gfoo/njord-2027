// An old routes file, NJORD_2027_parcours_vXX.xlsx, as the export used to write it: read to be
// turned into a voyage file (voyage-file.js, voyageFromRoutesFile), nothing of it lost. The voyage
// file's constants (routes, points, boat) come from voyage-file.js.

const ROUTES_FILE_NAME = /^NJORD_2027_parcours_v(\d{2})\.xlsx$/;
const SETTING_ROWS = { speed: 'Vitesse moyenne (nd)', pointing: 'Angle de remontée au vent (°)', departure: 'Heure de départ (UTC)' };
const ENGINE_ROWS = [
  ['motorKn', 'Moteur sous (nd de vent)'],
  ['upwind', 'Au près'],
  ['motorSpeedKn', 'Vitesse au moteur (nd)'],
  ['litresPerHour', 'Consommation au moteur (L/h)'],
  ['tankL', 'Réservoir de gasoil (L)'],
  ['reservePct', 'Réserve de gasoil (%)'],
];
const DAY_LEGS_ROW = 'Étapes naviguées de jour';
const BY_SPEED_COLUMNS = ['Par force (nd)', 'Près par année et par force'];
const WATCH_SHEET = 'Points';

// One of the values a column allows, whatever its case; anything else is refused, listing them.
function watchChoice(value, column, choices, fallback) {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  const found = choices.find(choice => choice.toLowerCase() === text.toLowerCase());
  if (!found) throw new Error(`${column} « ${text} » inconnu, attendu : ${choices.join(', ')}`);
  return found;
}

// « lat, lon; lat, lon », as the map writes it; anything else is refused, naming the text.
function parsePoints(text) {
  return String(text ?? '').split(';').filter(part => part.trim()).map(part => {
    const match = part.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (!match) throw new Error(`« ${part.trim()} » n'est pas « latitude, longitude »`);
    const [lat, lon] = [Number(match[1]), Number(match[2])];
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error(`« ${part.trim()} » est hors du globe`);
    return [lat, lon];
  });
}


// Excel turns « 09 » typed in a new row into the number 9.
const legNumber = value => (typeof value === 'number' ? String(value).padStart(2, '0') : String(value ?? '').trim());

function isoDay(value) {
  if (typeof value === 'number') return isoFromExcel(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '').trim())) return String(value).trim();
  throw new Error(`« ${value ?? ''} » n'est pas une date`);
}

// The shares by whole knot of wind, as tools/routes_file.py lists them: close-hauled, reaching and
// running by knot, then each degree off the bow (0 to 89) by knot. A file written before has none.
function bySpeedFrom(numbers, closeByYear) {
  if (numbers.length !== SPEED_BINS * 93 || numbers.some(Number.isNaN)) return null;
  const run = k => numbers.slice(k * SPEED_BINS, (k + 1) * SPEED_BINS);
  return {
    close: run(0),
    reach: run(1),
    run: run(2),
    offBow: Array.from({ length: 90 }, (_, degree) => run(3 + degree)),
    // Rebuilt from years and numbers only, like « Par année ».
    closeByYear: Object.fromEntries(Object.entries(JSON.parse(closeByYear || '{}'))
      .filter(([year, list]) => /^\d{4}$/.test(year) && Array.isArray(list) && list.length === SPEED_BINS)
      .map(([year, list]) => [year, list.map(Number)])),
  };
}

function windStatsFrom(detail, shares) {
  const numbers = text => String(text ?? '').split(';').filter(part => part.trim()).map(Number);
  const rose = numbers(detail['Rose vue du bateau']);
  const bands = rose.length / 16;
  return {
    bySpeed: bySpeedFrom(numbers(detail[BY_SPEED_COLUMNS[0]]), detail[BY_SPEED_COLUMNS[1]]),
    fingerprint: detail['Calculé pour'],
    points: String(detail['Points (lat, lon, cap)'] ?? '').split(';').filter(part => part.trim())
      .map(point => point.split(',').map(Number)),
    shares: Object.fromEntries(Object.entries({ close: 'Près', reach: 'Travers', run: 'Portant', light: 'Petit temps',
      strong: 'Force 6 et plus', gale: 'Force 7 et plus' }).map(([key, column]) => [key, Number(shares[column])])),
    aroundBoat: Array.from({ length: 16 }, (_, sector) => rose.slice(sector * bands, (sector + 1) * bands)),
    offBow: numbers(detail['Angle au vent']),
    // Rebuilt from years and numbers only: a file opened from anywhere reaches the page's HTML.
    byYear: Object.fromEntries(Object.entries(JSON.parse(detail['Par année']))
      .filter(([year]) => /^\d{4}$/.test(year))
      .map(([year, yearShares]) => [year, Object.fromEntries(WIND_SHARES.map(key => [key, Number(yearShares?.[key])]))])),
  };
}

// The file as the map draws it, or an Error naming what is unreadable. The workbook object is
// kept to write the next version from.
async function readRoutesFile(buffer) {
  const book = await openXlsx(buffer);
  const missing = ['Étapes', 'Parcours', 'Réglages'].filter(name => !book.sheets.has(name));
  if (missing.length) {
    throw new Error(`ce n'est pas un fichier de parcours NJORD (onglet${missing.length > 1 ? 's' : ''} absent${missing.length > 1 ? 's' : ''} : ${missing.join(', ')})`);
  }
  const records = name => sheetRecords(readSheet(book, name));
  const errors = [];

  const settings = Object.fromEntries(records('Réglages').map(({ values }) => [values['Réglage'], values['Valeur']]));
  const number = label => {
    const value = Number(settings[label]);
    if (settings[label] == null || !Number.isFinite(value)) errors.push(`Réglages, « ${label} » : « ${settings[label] ?? ''} » n'est pas un nombre`);
    return value;
  };
  const years = String(settings['Vent : années'] ?? '').split(/[–-]/).map(Number);
  if (years.length !== 2 || !years.every(Number.isInteger)) errors.push(`Réglages, « Vent : années » : « ${settings['Vent : années'] ?? ''} »`);

  const legs = records('Étapes').map(({ values }) => {
    const leg = { ...values, 'Étape': legNumber(values['Étape']) };
    for (const name of ['Départ prévu', 'Arrivée prévue']) {
      try {
        leg[name] = isoDay(values[name]);
      } catch (error) {
        errors.push(`Étapes, étape ${leg['Étape']}, ${name} : ${error.message}`);
      }
    }
    for (const name of ['Position embarquement', 'Position débarquement']) {
      try {
        [leg[name]] = parsePoints(values[name]);
        if (!leg[name]) throw new Error('vide');
      } catch (error) {
        errors.push(`Étapes, étape ${leg['Étape']}, ${name} : ${error.message}`);
      }
    }
    return leg;
  });
  const legByNumber = new Map(legs.map(leg => [leg['Étape'], leg]));

  const routes = [];
  for (const { values } of records('Parcours')) {
    const leg = legByNumber.get(legNumber(values['Étape']));
    const name = String(values['Parcours'] ?? '').trim();
    const mode = String(values['Mode'] ?? '').trim() || ROUTE_MODES.sea;
    const where = `Parcours, étape ${legNumber(values['Étape'])}, parcours ${name}`;
    if (!leg) continue;
    if (!Object.values(ROUTE_NAMES).includes(name)) {
      errors.push(`${where} : attendu « ${ROUTE_NAMES.auto} » ou « ${ROUTE_NAMES.manual} »`);
      continue;
    }
    if (!Object.values(ROUTE_MODES).includes(mode)) {
      errors.push(`${where} : mode « ${mode} », attendu « ${ROUTE_MODES.sea} » ou « ${ROUTE_MODES.straight} »`);
      continue;
    }
    try {
      const passages = name === ROUTE_NAMES.manual ? parsePoints(values['Passages']) : [];
      const drawn = parsePoints(values['Tracé']);
      routes.push({ leg, name, mode, passages, path: drawn.length ? drawn : null, nm: Number(values['Distance (NM)']) || null, stats: null });
    } catch (error) {
      errors.push(`${where} : ${error.message}`);
    }
  }
  // A file written before the points existed has no sheet for them: it has none.
  const watch = [];
  for (const { values } of records(WATCH_SHEET)) {
    const leg = legByNumber.get(legNumber(values['Étape']));
    if (!leg) continue;
    try {
      const [at, ...more] = parsePoints(values['Position']);
      if (!at || more.length) throw new Error(`« ${values['Position'] ?? ''} » n'est pas une position`);
      watch.push({
        leg: leg['Étape'],
        at,
        type: watchChoice(values['Type'], 'type', WATCH_TYPES, WATCH_DEFAULTS.type),
        level: watchChoice(values['Niveau'], 'niveau', WATCH_LEVELS, WATCH_DEFAULTS.level),
        title: String(values['Titre'] ?? '').trim(),
        note: String(values['Note'] ?? '').trim(),
        source: String(values['Source'] ?? '').trim(),
        recheck: String(values['À revérifier'] ?? '').trim().toLowerCase() === 'oui',
      });
    } catch (error) {
      errors.push(`${WATCH_SHEET}, étape ${leg['Étape']} : ${error.message}`);
    }
  }
  if (errors.length) throw new Error(errors.join(' ; '));

  // A wind computed for other dates, ends or passages than the route's own is left out: it would
  // mislead. Its rows are kept, so that a version written again carries them unchanged.
  const shares = new Map(records('Vent').map(({ values, cells }) => [`${legNumber(values['Étape'])}|${values['Parcours']}`, { values, cells }]));
  for (const { values, cells } of records('Vent détail')) {
    const key = `${legNumber(values['Étape'])}|${values['Parcours']}`;
    const route = routes.find(one => `${one.leg['Étape']}|${one.name}` === key);
    if (!route || !shares.has(key) || values['Calculé pour'] !== routeFingerprint(route.leg, route.mode, route.passages)) continue;
    route.stats = windStatsFrom(values, shares.get(key).values);
  }

  const boat = { ...BOAT_DEFAULTS };
  for (const [key, label] of ENGINE_ROWS) {
    const value = settings[label];
    if (value == null || value === '') continue;
    if (key === 'upwind') {
      try {
        boat.upwind = watchChoice(value, label, UPWIND_CHOICES, BOAT_DEFAULTS.upwind);
      } catch (error) {
        errors.push(`Réglages, ${error.message}`);
      }
    } else if (Number.isFinite(Number(value)) && Number(value) >= 0) {
      boat[key] = Number(value);
    } else {
      errors.push(`Réglages, « ${label} » : « ${value} » n'est pas un nombre`);
    }
  }
  if (errors.length) throw new Error(errors.join(' ; '));
  const dayLegs = String(settings[DAY_LEGS_ROW] ?? '').split(/[,;]/).map(part => part.trim()).filter(Boolean)
    .map(part => (/^\d+$/.test(part) ? part.padStart(2, '0') : part));

  const name = String(settings['Fichier'] ?? '');
  return {
    book,
    name,
    version: Number(name.match(ROUTES_FILE_NAME)?.[1] ?? 0),
    title: settings['Titre'] ?? 'NJORD',
    workbook: settings['Tableur source'] ?? '',
    legs,
    routes,
    watch,
    speed: Number(settings[SETTING_ROWS.speed]) || 5,
    pointing: Number(settings[SETTING_ROWS.pointing]) || 45,
    departure: settings[SETTING_ROWS.departure] == null || settings[SETTING_ROWS.departure] === ''
      ? DEFAULT_DEPARTURE_HOUR : Number(settings[SETTING_ROWS.departure]),
    boat,
    dayLegs,
    wind: {
      source: settings['Vent : source'],
      years,
      marginDays: number('Vent : marge (jours)'),
      spacingNm: number('Vent : espacement des points (NM)'),
      thresholds: {
        lightKn: number('Petit temps sous (nd)'),
        closeHauledDeg: number('Près sous (°)'),
        runningDeg: number('Portant au-delà de (°)'),
        strongKn: number('Force 6 dès (nd)'),
        galeKn: number('Force 7 dès (nd)'),
      },
    },
    coast: { coastline: settings['Côtes'], coastDistanceNm: number('Distance à la côte (NM)') },
    mask: {
      file: settings['Masque des côtes : fichier'],
      north: number('Masque des côtes : nord (°)'),
      west: number('Masque des côtes : ouest (°)'),
      dlat: number('Masque des côtes : pas en latitude (°)'),
      dlon: number('Masque des côtes : pas en longitude (°)'),
    },
  };
}
