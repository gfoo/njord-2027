// The routes file, NJORD_2027_parcours_vXX.xlsx, as tools/routes_file.py writes it: read into what
// the map draws, and written again, as the next version, with the routes drawn in the browser.
// Its sheets, columns and texts are those of tools/routes_file.py: the two must agree.

const ROUTE_NAMES = { auto: 'auto', manual: 'manuel' };
const ROUTE_MODES = { sea: 'mer', straight: 'ligne droite' };
const ROUTES_FILE_NAME = /^NJORD_2027_parcours_v(\d{2})\.xlsx$/;
const WIND_SHARES = ['close', 'reach', 'run', 'light', 'strong', 'gale'];
const SETTING_ROWS = { speed: 'Vitesse moyenne (nd)', pointing: 'Angle de remontée au vent (°)', departure: 'Heure de départ (UTC)' };
// The hour each leg leaves on its planned day, in UTC, when the file does not say: an earlier file
// has no such row, and gains it when the map writes its next version.
const DEFAULT_DEPARTURE_HOUR = 8;
const DEPARTURE_NOTE = "L'heure de départ de chaque étape, le jour prévu : la frise sous la carte en part.";
// The boat under engine and when it runs: trial values for a Hallberg-Rassy 352 of the 1980s (the
// yard's 240 L of diesel; 4 to 5 L/h at 6.5 to 7 kn in brokers' listings), until the owner gives his.
// An earlier file has none of these rows, and gains them when the map writes its next version.
const UPWIND_CHOICES = ['bords', 'moteur'];
const ENGINE_ROWS = [
  ['motorKn', 'Moteur sous (nd de vent)', 8, 'Sous ce vent, le bateau fait route au moteur. Un nombre entier de nœuds, de 0 à 15.'],
  ['upwind', 'Au près', 'bords', "Quand le vent vient de plus près que l'angle de remontée : « bords » (il tire des bords) ou « moteur »."],
  ['motorSpeedKn', 'Vitesse au moteur (nd)', 6, ''],
  ['litresPerHour', 'Consommation au moteur (L/h)', 4, ''],
  ['tankL', 'Réservoir de gasoil (L)', 240, ''],
  ['reservePct', 'Réserve de gasoil (%)', 20, 'Ce qui reste au fond du réservoir : le plein se refait avant.'],
];
const BOAT_DEFAULTS = Object.fromEntries(ENGINE_ROWS.map(([key, , value]) => [key, value]));
const DAY_LEGS_ROW = 'Étapes naviguées de jour';
const DAY_LEGS_NOTE = 'Numéros séparés par des virgules ; les autres étapes sont naviguées jour et nuit.';
// The wind by whole knot, 0 to 14 then 15 and more, which lets the engine's threshold move.
const SPEED_BINS = 16;
const BY_SPEED_COLUMNS = ['Par force (nd)', 'Près par année et par force'];
// The points of vigilance: what to watch at a place of a leg, typed by hand, every cell of them.
const WATCH_SHEET = 'Points';
const WATCH_COLUMNS = ['Étape', 'Position', 'Type', 'Niveau', 'Titre', 'Note', 'Source', 'À revérifier'];
const WATCH_WIDTHS = [7, 22, 18, 11, 34, 70, 50, 13];
// The map gives each type its icon and each level its colour and shape. An empty cell, as a row
// added by hand may leave it, takes the default.
const WATCH_TYPES = ['Courant', 'Haut-fond', 'Météo locale', 'Trafic', 'Zone réglementée', 'Écluse ou pont',
  'Port', 'Abri', 'Formalités', 'Autre'];
const WATCH_LEVELS = ['Danger', 'Attention', 'Info'];
const WATCH_DEFAULTS = { type: 'Autre', level: 'Attention' };

const routesFileName = version => `NJORD_2027_parcours_v${String(version).padStart(2, '0')}.xlsx`;
const formatPoints = points => points.map(([lat, lon]) => `${lat.toFixed(4)}, ${lon.toFixed(4)}`).join('; ');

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

// What a route's wind was computed for: a change to any of it calls for computing it again.
function routeFingerprint(leg, mode, passages) {
  return `${leg['Départ prévu']} → ${leg['Arrivée prévue']} · ` +
    `${formatPoints([leg['Position embarquement']])} → ${formatPoints([leg['Position débarquement']])} · ` +
    `${mode} · passages : ${formatPoints(passages) || 'aucun'}`;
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
    route.stats = { ...windStatsFrom(values, shares.get(key).values), rows: { wind: shares.get(key).cells, detail: cells } };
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

// The rows of a sheet's first data row give each column its style: font, yellow fill, number format.
function columnStyles(rows) {
  return (rows[1] ?? rows[0] ?? []).map(cell => cell?.style ?? null);
}

function windRows(file, route, styles) {
  const { stats, leg } = route;
  const [first, last] = file.wind.years;
  const day = (iso, shift) => {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + shift);
    return excelDate(date.toISOString().slice(0, 10));
  };
  const years = Object.entries(stats.byYear).sort(([, a], [, b]) => a.close - b.close);
  const yearText = ([year, shares]) => `${Math.round(shares.close * 100)}% (${year})`;
  const cells = (values, rowStyles) => values.map((value, i) => ({ value, style: rowStyles[i] ?? null }));
  const precise = value => String(Number(value.toPrecision(6)));
  return {
    wind: cells([leg['Étape'], route.name, day(leg['Départ prévu'], -file.wind.marginDays),
      day(leg['Arrivée prévue'], file.wind.marginDays), `${first}–${last}`, stats.points.length,
      ...WIND_SHARES.map(key => stats.shares[key]), yearText(years[0]), yearText(years.at(-1))], styles.wind),
    detail: cells([leg['Étape'], route.name, routeFingerprint(leg, route.mode, route.passages),
      stats.points.map(point => point.join(', ')).join('; '),
      stats.aroundBoat.flat().map(precise).join(';'),
      stats.offBow.map(precise).join(';'),
      JSON.stringify(stats.byYear),
      ...(stats.bySpeed ? [
        [...stats.bySpeed.close, ...stats.bySpeed.reach, ...stats.bySpeed.run, ...stats.bySpeed.offBow.flat()].map(precise).join(';'),
        JSON.stringify(stats.bySpeed.closeByYear),
      ] : [])], styles.detail),
  };
}

// The next version: the file as it was, its routes, their wind, its points of vigilance and the
// settings replaced. routes: { leg, name, mode, passages, path, nm, stats } in the legs' order, auto
// before manual; watch: { leg, at, type, level, title, note, source, recheck } in the legs' order;
// boat: as BOAT_DEFAULTS; dayLegs: the numbers of the legs sailed by day only.
async function writeRoutesFile(file, { routes, speed, pointing, departure, watch, boat, dayLegs }) {
  // A copy of the parts: the file stays as it was read if anything below fails.
  const book = { ...file.book, files: new Map(file.book.files), sheets: new Map(file.book.sheets) };
  const name = routesFileName(file.version + 1);
  const parcours = readSheet(book, 'Parcours');
  const wind = readSheet(book, 'Vent');
  const detail = readSheet(book, 'Vent détail');
  const styles = { routes: columnStyles(parcours), wind: columnStyles(wind), detail: columnStyles(detail) };
  // Mode and passages of a manual route are typed by hand: yellow, like the mode of every route.
  const typed = styles.routes[2];
  writeSheet(book, 'Parcours', [parcours[0], ...routes.map(route =>
    [route.leg['Étape'], route.name, route.mode, formatPoints(route.passages), formatPoints(route.path), Math.round(route.nm)]
      .map((value, i) => ({ value, style: i === 3 && route.name === ROUTE_NAMES.manual ? typed : styles.routes[i] })))]);
  const sailed = routes.filter(route => route.stats).map(route => route.stats.rows ?? windRows(file, route, styles));
  writeSheet(book, 'Vent', [wind[0], ...sailed.map(rows => rows.wind)]);
  // A file written before the wind by knot existed gains its columns.
  const detailHeader = [...detail[0], ...BY_SPEED_COLUMNS.filter(column => !detail[0].some(cell => cell?.value === column))
    .map(value => ({ value, style: detail[0][0]?.style ?? null }))];
  writeSheet(book, 'Vent détail', [detailHeader, ...sailed.map(rows => rows.detail)]);
  if (!book.sheets.has(WATCH_SHEET)) addSheet(book, WATCH_SHEET, WATCH_WIDTHS, { 2: WATCH_TYPES, 3: WATCH_LEVELS });
  const [header, plain] = [parcours[0][0]?.style ?? null, styles.routes[0]];
  writeSheet(book, WATCH_SHEET, [WATCH_COLUMNS.map(value => ({ value, style: header })),
    ...watch.map(point => [point.leg, formatPoints([point.at]), point.type, point.level, point.title, point.note, point.source,
      point.recheck ? 'oui' : '']
      .map((value, i) => ({ value, style: i ? typed : plain })))]);
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ` +
    `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const changes = { Fichier: name, 'Généré le': stamp, [SETTING_ROWS.speed]: speed, [SETTING_ROWS.pointing]: pointing,
    [SETTING_ROWS.departure]: departure, ...Object.fromEntries(ENGINE_ROWS.map(([key, label]) => [label, boat[key]])),
    [DAY_LEGS_ROW]: dayLegs.join(', ') };
  const settings = readSheet(book, 'Réglages').map(row =>
    (row[0]?.value in changes ? [row[0], { ...row[1], value: changes[row[0].value] }, ...row.slice(2)] : row));
  // A file written before a row existed gains it after the one it follows, styled like the pointing
  // angle, typed by hand too.
  const like = settings.find(row => row[0]?.value === SETTING_ROWS.pointing) ?? [];
  [[SETTING_ROWS.pointing], [SETTING_ROWS.departure, departure, DEPARTURE_NOTE],
    ...ENGINE_ROWS.map(([key, label, , note]) => [label, boat[key], note]), [DAY_LEGS_ROW, dayLegs.join(', '), DAY_LEGS_NOTE]]
    .forEach((row, i, rows) => {
      if (!i || settings.some(one => one[0]?.value === row[0])) return;
      const at = settings.findIndex(one => one[0]?.value === rows[i - 1][0]);
      settings.splice(at < 0 ? settings.length : at + 1, 0, row.map((value, k) => ({ value, style: like[k]?.style ?? null })));
    });
  writeSheet(book, 'Réglages', settings);
  return { name, bytes: await saveXlsx(book) };
}
