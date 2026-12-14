/* Modelo de niebla y de puntuación de foto de «Niebla en Toledo».
   Lo comparten el navegador (<script src="js/model.js">) y los scripts de GitHub Actions (Node, vía vm):
   por eso es un script clásico, sin imports ni exports, y sin acceso al DOM. Los lugares, los pesos y los
   umbrales están aquí y en CONFIG; todo lo que toca el DOM vive en index.html. */
"use strict";

let LAT = 39.8628, LON = -4.0273;
let RIVER = 450, CASCO = 529, MIRADOR = 620;   // cauce, referencia (casco / borde del cortado) y miradores altos: cambian con el lugar
const TZ = "Europe/Madrid";
const CAM_ID = 1736;
const CAM_IMG = "https://embed.skylinewebcams.com/img/" + CAM_ID + ".jpg";

const CORE = ["temperature_2m","relative_humidity_2m","dew_point_2m","precipitation","weather_code","cloud_cover","cloud_cover_low","cloud_cover_mid","cloud_cover_high","wind_speed_10m","wind_gusts_10m","pressure_msl"];
/* Las dos últimas variables son las que deciden la foto: la capa límite da el techo del banco
   y la temperatura a 925 hPa, comparada con la de superficie, la fuerza de la inversión. */
const EXTRA_PROFILE = ["temperature_950hPa","temperature_925hPa","temperature_900hPa","geopotential_height_950hPa","geopotential_height_925hPa","geopotential_height_900hPa"];
const EXTRA_TRY = [["visibility","boundary_layer_height"].concat(EXTRA_PROFILE), ["visibility","boundary_layer_height","temperature_925hPa"], ["visibility","boundary_layer_height"], ["visibility"], []];
/* Los dos últimos no publican visibilidad para este punto: entran al conjunto con el
   índice físico solo, que se calcula con variables que sí dan (T, Td, HR, viento, nubes). */
const ENS = [
  { id: "icon_eu",                   name: "ICON-EU",   res: "7 km · DWD" },
  { id: "gfs_seamless",              name: "GFS",       res: "13 km · NOAA" },
  { id: "knmi_seamless",             name: "Harmonie",  res: "5,5 km · KNMI" },
  { id: "ukmo_seamless",             name: "UKMO",      res: "10 km · Met Office" },
  { id: "ecmwf_ifs025",              name: "ECMWF IFS", res: "25 km · solo física" },
  { id: "meteofrance_arpege_europe", name: "ARPEGE",    res: "11 km · solo física" }
];

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ramp  = (v, lo, hi) => clamp((v - lo) / (hi - lo));
const num   = (v, d = 1) => (v == null || Number.isNaN(v)) ? "—" : v.toFixed(d).replace(".", ",");
const esc   = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

/* Peso horario: la niebla de radiación vive de madrugada. */
const HOUR_W = [0.85,0.90,0.95,1.00,1.00,1.00,1.00,1.00,0.95,0.85,0.65,0.45,0.35,0.30,0.30,0.30,0.35,0.45,0.55,0.65,0.70,0.75,0.80,0.82];

const LEVELS = [
  { min: 75, label: "Niebla densa muy probable", risk: "var(--r4)", detail: "Visibilidad por debajo de 200 m en la vega y en los accesos bajos a la ciudad." },
  { min: 55, label: "Niebla probable",           risk: "var(--r3)", detail: "Banco de niebla asentado en el valle; en el casco alto puede quedar por debajo." },
  { min: 35, label: "Bruma o niebla local",      risk: "var(--r2)", detail: "Niebla parcheada junto al río y en las vaguadas; el resto, bruma." },
  { min: 18, label: "Riesgo bajo",               risk: "var(--r1)", detail: "Como mucho, jirones sueltos al amanecer." },
  { min: -1, label: "Sin niebla previsible",     risk: "var(--r0)", detail: "Aire demasiado seco, removido o templado para condensar." }
];
/* Parámetros que el usuario puede querer ajustar. fogUseful: probabilidad a partir de la cual hay
   niebla «útil» para fotografiar (nivel «Bruma o niebla local»); setupMin: margen para montar el equipo. */
const CONFIG = {
  /* Parámetros del cálculo de la probabilidad y de la puntuación de foto: todo lo que se puede
     ajustar a partir del backtest (scripts/backtest.py) está aquí y en HOUR_W/LEVELS. Cada previsión
     archivada lleva el hash de este objeto (cfg), para saber con qué parámetros se calculó. */
  model: {
    wModel: 0.55, wPhys: 0.45,             // peso de la señal del modelo y del índice físico
    sureVis: 0.80, sureFloor: 0.75,        // el modelo ya ve menos de ~300 m (visSig ≥ 0,80): suelo del 75 %
    codeFloor: 0.70,                       // solo hay código de niebla, sin visibilidad
    /* Techo del banco por el perfil de temperatura (950/925/900 hPa): el techo se coloca en el centro (frac) del
       tramo con la inversión más intensa, siempre que supere minGrad (K/100 m) y minDelta (K).
       topSource: qué estimación alimenta la puntuación de foto: "blh" (capa límite), "inv" (perfil) o "mean". */
    invTop: { minGrad: 0.5, minDelta: 1.0, frac: 0.5 },
    topSource: "blh",
    valley: { physMin: 0.70, modelMax: 0.35, physFull: 0.95, floorLo: 0.30, slope: 0.35 },   // corrección de valle: suelo del 30 al 65 %
    photoFog: [0.18, 0.80],                // la niebla puntúa 0 en el 18 % y satura en el 80 %
    weights: { dep: 0.30, rh: 0.18, wind: 0.18, cloud: 0.13, cool: 0.11, pres: 0.06, wet: 0.02, blh: 0.02 }
  },
  fogUseful: 35, setupMin: 30,
  /* Alertas de campo (F5) */
  lensDep: 1.5,            // T−Td (°C) por debajo del cual la lente se empaña
  tripodWind: 20, tripodGust: 30,   // km/h: viento y racha que mueven un trípode ligero
  droneWind: 25, droneGust: 35,     // km/h
  driveVis: 200,           // m: visibilidad prevista por debajo de la cual conducir es delicado
  /* Alineaciones (F3) */
  alignTolDeg: 1.0,        // tolerancia en azimut entre el astro y el monumento
  moonMinFrac: 0.6,        // fracción iluminada mínima para listar alineaciones de la luna
  alignDays: 366           // días hacia delante que se calculan
};
const WEIGHTS = CONFIG.model.weights;
const levelOf = p => LEVELS.find(l => p >= l.min);

const WCODE = { 0:"despejado", 1:"poco nuboso", 2:"nuboso", 3:"cubierto", 45:"niebla", 48:"niebla engelante",
  51:"llovizna débil", 53:"llovizna", 55:"llovizna intensa", 56:"llovizna engelante", 57:"llovizna engelante fuerte",
  61:"lluvia débil", 63:"lluvia", 65:"lluvia intensa", 66:"lluvia engelante", 67:"lluvia engelante fuerte",
  71:"nieve débil", 73:"nieve", 75:"nieve intensa", 77:"cinarra", 80:"chubascos débiles", 81:"chubascos",
  82:"chubascos fuertes", 85:"chubascos de nieve", 86:"chubascos de nieve fuertes", 95:"tormenta", 96:"tormenta con granizo", 99:"tormenta con granizo fuerte" };

/* ---------- hora local de Madrid, sin depender del reloj del visitante ---------- */
function madridNowKey() {
  const f = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false });
  const p = {};
  for (const part of f.formatToParts(new Date())) if (part.type !== "literal") p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${p.hour === "24" ? "00" : p.hour}`;
}
const dayOf  = t => t.slice(0, 10);
const hourOf = t => parseInt(t.slice(11, 13), 10);
const hhmm   = t => String(hourOf(t)).padStart(2, "0") + ":00";
function labelDay(iso, opts = { day: "numeric", month: "short" }) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("es-ES", opts).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
function nextDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
const visTxt = v => v == null ? "n/d" : (v >= 1000 ? num(v / 1000) + " km" : Math.round(v) + " m");

/* ---------- sol y luna, calculados aquí (Meeus, vía SunCalc) ----------
   No hace falta ninguna API: con la fecha y las coordenadas basta, y así la app sigue
   funcionando sin red una vez cargada la predicción. */
const RAD = Math.PI / 180, DAY_MS = 86400000, OBL = 23.4397 * RAD;
const toDays = ms => ms / DAY_MS - 0.5 + 2440588 - 2451545;
const rightAsc = (l, b) => Math.atan2(Math.sin(l) * Math.cos(OBL) - Math.tan(b) * Math.sin(OBL), Math.cos(l));
const decl     = (l, b) => Math.asin(Math.sin(b) * Math.cos(OBL) + Math.cos(b) * Math.sin(OBL) * Math.sin(l));
const sidereal = (d, lw) => RAD * (280.16 + 360.9856235 * d) - lw;

function sunEq(d) {
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  return { ra: rightAsc(L, 0), dec: Math.asin(Math.sin(OBL) * Math.sin(L)), M };
}
function moonEq(d) {
  const L = RAD * (218.316 + 13.176396 * d),
        M = RAD * (134.963 + 13.064993 * d),
        F = RAD * (93.272 + 13.229350 * d),
        l = L + RAD * 6.289 * Math.sin(M),
        b = RAD * 5.128 * Math.sin(F);
  return { ra: rightAsc(l, b), dec: decl(l, b), dist: 385001 - 20905 * Math.cos(M) };
}
/* Devuelve altura y azimut en grados; el azimut, de brújula (0 N, 90 E, 180 S, 270 O). */
function horizon(eq, d, lat, lon) {
  const phi = lat * RAD, H = sidereal(d, -lon * RAD) - eq.ra;
  const alt = Math.asin(Math.sin(phi) * Math.sin(eq.dec) + Math.cos(phi) * Math.cos(eq.dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(eq.dec) * Math.cos(phi));
  return { alt: alt / RAD, az: (az / RAD + 180 + 360) % 360 };
}
const sunPos  = ms => { const d = toDays(ms); return horizon(sunEq(d), d, LAT, LON); };
const moonPos = ms => { const d = toDays(ms); return horizon(moonEq(d), d, LAT, LON); };

/* Fracción iluminada (0 luna nueva, 1 llena) y fase creciente/menguante. */
function moonLight(ms) {
  const d = toDays(ms), s = sunEq(d), m = moonEq(d), SD = 149598000;
  const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
  const inc = Math.atan2(SD * Math.sin(phi), m.dist - SD * Math.cos(phi));
  const ang = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra),
                         Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
  return { frac: (1 + Math.cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (ang < 0 ? -1 : 1) / Math.PI };
}
function moonName(phase) {
  const p = ((phase % 1) + 1) % 1;
  if (p < .03 || p > .97) return "luna nueva";
  if (p < .22) return "creciente";
  if (p < .28) return "cuarto creciente";
  if (p < .47) return "gibosa creciente";
  if (p < .53) return "luna llena";
  if (p < .72) return "gibosa menguante";
  if (p < .78) return "cuarto menguante";
  return "menguante";
}

/* La API devuelve hora local de Madrid; para el sol hace falta el instante UTC real.
   Se deduce con Intl, así que el cambio de hora no lo desplaza. */
function tzOffsetMs(ms) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = x.value;
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour === "24" ? "00" : p.hour}:${p.minute}:00Z`) - ms;
}
function utcOf(t) {                                   // "2026-11-24T05:00" -> ms UTC
  const asUtc = Date.parse(t + ":00Z");
  return asUtc - tzOffsetMs(asUtc);
}
const clock = ms => new Intl.DateTimeFormat("es-ES", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));

/* Momentos del día: se barre la altura cada 4 min y se interpola el cruce. Más corto y
   más robusto que el solucionador analítico, y el coste es despreciable. */
function crossings(dayIso, posFn, levels) {
  const t0 = utcOf(dayIso + "T00:00"), out = {};
  let prev = posFn(t0).alt, prevMs = t0;
  for (let k = 1; k <= 366; k++) {
    const ms = t0 + k * 4 * 60000, alt = posFn(ms).alt;
    for (const [name, lvl, up] of levels) {
      if (out[name] != null) continue;
      const rise = prev < lvl && alt >= lvl, fall = prev > lvl && alt <= lvl;
      if ((up && rise) || (!up && fall)) out[name] = prevMs + (ms - prevMs) * (lvl - prev) / (alt - prev);
    }
    prev = alt; prevMs = ms;
  }
  return out;
}
const SUN_LEVELS = [["albaAstro", -18, true], ["azulIni", -6, true], ["orto", -0.833, true],
                    ["doradaFin", 6, true], ["doradaIni", 6, false], ["ocaso", -0.833, false],
                    ["azulFin", -6, false], ["nocheAstro", -18, false]];
const MOON_LEVELS = [["sale", 0.125, true], ["pone", 0.125, false]];
const SUNDAY = new Map();
function sunDay(dayIso) {
  if (!SUNDAY.has(dayIso)) SUNDAY.set(dayIso, {
    sun: crossings(dayIso, sunPos, SUN_LEVELS),
    moon: crossings(dayIso, moonPos, MOON_LEVELS),
    light: moonLight(utcOf(dayIso + "T00:00") + 12 * 3600000)
  });
  return SUNDAY.get(dayIso);
}

/* ---------- miradores ----------
   bearing = hacia dónde se mira para encuadrar el casco; alto = por encima del banco. */
const SPOTS_TOLEDO = [
  { name: "Mirador del Valle",   lat: 39.8534, lon: -4.0129, alt: 620, bearing: 309, high: true, bonus: .12,
    note: "la panorámica completa del casco sobre el Torno del Tajo" },
  { name: "Ermita del Valle",    lat: 39.8566, lon: -4.0101, alt: 600, bearing: 281, high: true, bonus: 0,
    note: "más cerrado que el mirador, con el Alcázar dominando el encuadre" },
  { name: "Parador de Toledo",   lat: 39.8512, lon: -4.0355, alt: 630, bearing:  58, high: true, bonus: .04,
    note: "el ángulo que mejor enseña la niebla llenando la hoz del río" },
  { name: "Cerro del Bu",        lat: 39.8545, lon: -4.0188, alt: 548, bearing: 339, high: true, bonus: .02,
    note: "a la misma cota que el casco: la ciudad justo asomando sobre el banco" },
  { name: "Puente de Alcántara", lat: 39.8595, lon: -4.0177, alt: 455, bearing: 240, high: false, bonus: .05,
    note: "a pie de río, dentro de la niebla, con el Alcázar difuminado al fondo" },
  { name: "Puente de San Martín",lat: 39.8578, lon: -4.0372, alt: 450, bearing:  95, high: false, bonus: .08,
    note: "el meandro donde el banco se asienta primero, con los arcos entrando en la bruma" }
];

/* Barrancas de Burujón: cortado de unos 95 m sobre el Tajo, a ~23 km de Toledo. Cotas de EU-DEM 25 m;
   los rumbos miran hacia el valle y son una estimación. high = borde del cortado; el resto, el valle. */
const SPOTS_BURUJON = [
  { name: "Mirador del Cambrón",        lat: 39.8686, lon: -4.2915, alt: 514, bearing: 171, high: true, bonus: .08,
    note: "sobre el cortado que mira al Tajo, con la niebla llenando el valle a sus pies" },
  { name: "Mirador de los Enebros",     lat: 39.8628, lon: -4.2950, alt: 508, bearing: 165, high: true, bonus: .03,
    note: "el mismo cortado, más al sur: encuadra el meandro de frente" },
  { name: "Cerro nordeste (560 m)",     lat: 39.8817, lon: -4.2744, alt: 560, bearing: 225, high: true, bonus: 0,
    note: "el punto más alto de la zona: toda la hoz desde arriba, con perspectiva larga" },
  { name: "Orilla del Tajo (pie del cortado)", lat: 39.8517, lon: -4.2894, alt: 419, bearing: 350, high: false, bonus: .05,
    note: "a pie de río, dentro de la niebla, con el cortado emergiendo sobre el banco" }
];
/* ---------- lugares ----------
   Cada lugar trae su punto de previsión, su relieve de referencia y sus textos. rim: el motivo es un
   cortado visto desde arriba (la niebla debajo del borde es lo que se busca), no una ciudad que emerge. */
const PLACES = {
  toledo: {
    id: "toledo", name: "Toledo", lat: 39.8628, lon: -4.0273, river: 450, lm: 529, mirador: 620, rim: false,
    eyebrow: "39.863 N · 4.027 O · 529 m · vega del Tajo", camera: true, spots: SPOTS_TOLEDO,
    grid: "toledo", zoom: 14, lmName: "casco", at: "la ciudad",
    dentro: "Ciudad dentro de la niebla", sub: "Probabilidad horaria de niebla a 7 días, cruzando cuatro modelos meteorológicos con la física de la niebla de radiación del valle — y cuándo esa niebla coincide con luz para fotografiarla."
  },
  burujon: {
    id: "burujon", name: "Barrancas de Burujón", lat: 39.8686, lon: -4.2915, river: 420, elevRef: 437, lm: 514, mirador: 560, rim: true,
    eyebrow: "39.869 N · 4.292 O · 514 m · barrancas del Tajo", camera: false, spots: SPOTS_BURUJON,
    grid: "burujon", zoom: 15, lmName: "borde del cortado", at: "el cortado",
    dentro: "Cortado dentro de la niebla", sub: "Probabilidad horaria de niebla a 7 días en las Barrancas de Burujón, a unos 23 km de Toledo, con la misma física de la niebla de radiación del valle del Tajo — y cuándo coincide con luz para fotografiarla desde el cortado."
  }
};
const LS_PLACE = "niebla-toledo:lugar";
let PLACE = PLACES.toledo, SPOTS = SPOTS_TOLEDO;
function applyPlace(id) {
  PLACE = PLACES[id] || PLACES.toledo;
  LAT = PLACE.lat; LON = PLACE.lon; SPOTS = PLACE.spots;
  RIVER = PLACE.river; CASCO = PLACE.lm; MIRADOR = PLACE.mirador;
  SUNDAY.clear();
}
const angleGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
function lightDir(gap) {
  if (gap >= 130) return { t: "sol a la espalda", why: "la ciudad se ilumina de frente, con el banco encendido en primer plano" };
  if (gap >= 50)  return { t: "luz lateral",      why: "el relieve del banco se marca al máximo; es la luz que dibuja las capas" };
  return { t: "contraluz", why: "siluetas y rayos crepusculares atravesando la niebla, con el casco a contraluz" };
}

/* ---------- descarga ---------- */
/* 8 días para que la séptima madrugada llegue completa; el gráfico se queda en 168 h. */
const baseUrl = () => `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&timezone=${encodeURIComponent(TZ)}&forecast_days=8&past_days=1`;

/* Caché de la última respuesta buena: si Open-Meteo corta por límite de peticiones (429) o
   no responde, se usa la copia guardada (hasta 12 h) en lugar de dejar la página vacía. */
const CACHE_MAX_MS = 12 * 3600e3, FRESH_MS = 20 * 60e3;
let STALE_AT = null;
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    /* Un 429 es el límite de peticiones de Open-Meteo, no una respuesta rota: conviene decirlo. */
    const why = res.status === 429 ? "Open-Meteo ha cortado por exceso de peticiones; espera un minuto"
      : res.status >= 500 ? "Open-Meteo no responde ahora mismo (" + res.status + ")"
      : "Open-Meteo devolvió el estado " + res.status;
    const body = await res.json().catch(() => null);
    throw new Error(body && body.reason ? body.reason : why);
  }
  const json = await res.json();
  if (json && json.error) throw new Error(json.reason || "respuesta no válida");
  if (!json || !json.hourly || !json.hourly.time) throw new Error("respuesta incompleta");
  return json;
}
async function getJson(url) {
  const key = "fogcache:" + url;
  /* Copia reciente (menos de 20 min): ni se pide, para no gastar la cuota que Open-Meteo da por IP. */
  try {
    const hit = JSON.parse(localStorage.getItem(key) || "null");
    if (hit && hit.json && Date.now() - hit.t < FRESH_MS) { STALE_AT = null; return hit.json; }
  } catch (e) {}
  try {
    const json = await fetchJson(url);
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), json })); } catch (e) {}
    return json;
  } catch (err) {
    let hit = null;
    try { hit = JSON.parse(localStorage.getItem(key) || "null"); } catch (e) {}
    if (hit && hit.json && Date.now() - hit.t < CACHE_MAX_MS) {
      STALE_AT = Math.min(STALE_AT ?? hit.t, hit.t);
      return hit.json;
    }
    throw err;
  }
}
async function fetchMain() {
  let last = null;
  for (const extra of EXTRA_TRY) {
    try { return await getJson(mainUrl(extra)); }
    catch (e) { last = e; }
  }
  throw last || new Error("no se pudo contactar con Open-Meteo");
}
const mainUrl = extra => `${baseUrl()}&models=best_match&hourly=${CORE.concat(extra).join(",")}`;
const ensembleUrl = () => {
  const vars = ["temperature_2m","relative_humidity_2m","dew_point_2m","precipitation","weather_code","cloud_cover_low","wind_speed_10m","wind_gusts_10m","pressure_msl","visibility"];
  return `${baseUrl()}&models=${ENS.map(m => m.id).join(",")}&hourly=${vars.join(",")}`;
};
function fetchEnsemble() { return getJson(ensembleUrl()).catch(() => null); }

/* Identificador estable de un mirador (para la URL): el del JSON o, si falta, el nombre sin tildes. */
const spotId = s => s.id || String(s.name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/* ---------- cálculo ---------- */
function buildSeries(h, sfx) {
  const key = k => k + (sfx || "");
  const col = k => h[key(k)] || null;
  const T_  = col("temperature_2m"), Td_ = col("dew_point_2m"), rh_ = col("relative_humidity_2m"),
        ws_ = col("wind_speed_10m"), gu_ = col("wind_gusts_10m"), cl_ = col("cloud_cover_low"),
        ct_ = col("cloud_cover"), pr_ = col("precipitation"), ps_ = col("pressure_msl"),
        vi_ = col("visibility"), bl_ = col("boundary_layer_height"), wc_ = col("weather_code"),
        cm_ = col("cloud_cover_mid"), ch_ = col("cloud_cover_high"), t9_ = col("temperature_925hPa"),
        t95_ = col("temperature_950hPa"), t90_ = col("temperature_900hPa"),
        g95_ = col("geopotential_height_950hPa"), g92_ = col("geopotential_height_925hPa"), g90_ = col("geopotential_height_900hPa");
  const at = (a, i) => (a ? a[i] : null);
  const rows = [];

  for (let i = 0; i < h.time.length; i++) {
    const t = h.time[i];
    const T = at(T_, i), Td = at(Td_, i), rh = at(rh_, i), ws = at(ws_, i);
    if (T == null || Td == null || rh == null || ws == null) { rows.push(null); continue; }
    const gu = at(gu_, i), pr = at(pr_, i) ?? 0, ps = at(ps_, i),
          vis = at(vi_, i), blh = at(bl_, i), code = at(wc_, i);
    const dep = T - Td;

    /* nubosidad baja media de las 6 h previas: gobierna el enfriamiento radiativo */
    let cs = 0, cn = 0;
    for (let k = Math.max(0, i - 6); k <= i; k++) {
      const c = at(cl_, k) ?? at(ct_, k);
      if (c != null) { cs += c; cn++; }
    }
    const cloudPrev = cn ? cs / cn : 50;

    const T6 = i >= 6 ? at(T_, i - 6) : null;
    const cool = T6 == null ? null : T6 - T;

    let wet = 0;
    for (let k = Math.max(0, i - 24); k < i; k++) wet += at(pr_, k) || 0;

    const f = {
      dep:   1 - ramp(dep, 0.2, 3.0),
      rh:    ramp(rh, 84, 96),   // el fondo del valle va más húmedo que la celda de malla
      wind:  ws <= 1 ? 0.80 : ws <= 8 ? 1 : 1 - ramp(ws, 8, 18),
      cloud: 1 - ramp(cloudPrev, 25, 85),
      cool:  cool == null ? 0.5 : ramp(cool, 1, 7),
      pres:  ps == null ? 0.5 : ramp(ps, 1012, 1026),
      wet:   Math.min(0.8, ramp(wet, 0.2, 6)),
      blh:   blh == null ? 0.5 : 1 - ramp(blh, 120, 500)
    };

    let phys = 0;
    for (const k in WEIGHTS) phys += WEIGHTS[k] * f[k];
    phys *= HOUR_W[hourOf(t)];
    if (pr > 0.6) phys *= 0.40;                       // lloviendo: se lava la capa
    if (gu != null && gu > 30) phys *= 0.40;
    phys = clamp(phys);

    const visSig = vis == null ? null
      : clamp(1 - (Math.log10(Math.max(vis, 50)) - Math.log10(200)) / (Math.log10(20000) - Math.log10(200)));
    const fogCode = code === 45 || code === 48;
    /* Un código de niebla junto a una visibilidad de 40 km es una contradicción interna
       del modelo (best_match empalma mallas distintas a partir del día 5): vale poco. */
    const codeSig = !fogCode ? 0 : (visSig == null ? 0.85 : (vis <= 10000 ? 0.85 : 0.25));
    const model = visSig == null ? (fogCode ? codeSig : null) : Math.max(visSig, codeSig);

    let p;
    if (model == null) p = phys;
    else {
      const M = CONFIG.model, V = M.valley;
      p = M.wModel * model + M.wPhys * phys;
      if (visSig != null && visSig >= M.sureVis) p = Math.max(p, M.sureFloor);        // el modelo ya ve menos de 300 m
      else if (visSig == null && fogCode) p = Math.max(p, M.codeFloor);               // sólo tenemos el código
      /* Corrección de valle: la física apunta a niebla y el modelo no la ve. Las mallas de
         7–13 km promedian la vega del Tajo con la meseta y se pierden la niebla de río. */
      if (phys >= V.physMin && model < V.modelMax) p = Math.max(p, V.floorLo + V.slope * ramp(phys, V.physMin, V.physFull));
    }

    rows.push({ i, t, T, Td, dep, rh, ws, gu, cloudPrev, pr, wet, ps, vis, blh, code, cool, f,
                cMid: at(cm_, i), cHigh: at(ch_, i), t925: at(t9_, i),
                t950: at(t95_, i), t900: at(t90_, i), gz950: at(g95_, i), gz925: at(g92_, i), gz900: at(g90_, i),
                phys, model, visSig, p: Math.round(clamp(p) * 100) });
  }
  return rows;
}

/* ---------- calidad fotográfica ----------
   Cuatro factores multiplicativos: niebla, luz, cielo limpio por encima y techo del banco.
   Multiplicativos a propósito: si falla uno solo, no hay foto, por muy buena que esté la niebla. */
let GRID_ELEV = null;                 // cota de la celda del modelo, de donde sale la temperatura a 2 m
let ELEV = 467;                       // cota del modelo; la API la devuelve y es casi la del cauce

function lightScore(alt, moonBoost) {
  if (alt >= -0.833) return alt <= 6 ? 1 : clamp(1 - 0.7 * ramp(alt, 6, 30), 0.3, 1);
  if (alt >= -6)     return 0.72 + 0.28 * ramp(alt, -6, -0.833);        // hora azul
  if (alt >= -12)    return clamp(0.38 + 0.22 * ramp(alt, -12, -6) + 0.28 * moonBoost);
  return clamp(0.32 + 0.43 * moonBoost);                                // noche: luz urbana del casco + luna
}
function lightName(alt) {
  if (alt < -18) return "noche cerrada";
  if (alt < -6)  return "noche";
  if (alt < -0.833) return "hora azul";
  if (alt < 6)   return "hora dorada";
  if (alt < 15)  return "luz baja";
  return "luz alta";
}
function skyScore(r) {
  if (r.cMid == null && r.cHigh == null) return 0.6;
  const c = 0.65 * (r.cMid ?? 0) + 0.35 * (r.cHigh ?? 0);
  const base = 1 - ramp(c, 20, 75);
  return r.sunAlt > -6 ? base : 0.45 + 0.55 * base;   // de noche tapa la luna, no el sol
}
/* Techo del banco: la capa límite va sobre el suelo del modelo, así que sumada a su cota
   da una altura sobre el nivel del mar comparable con la del casco (529 m). */
function fogTopOf(r) {
  const inv = (r.t925 != null && r.T != null) ? r.t925 - r.T : null;
  const top = r.blh == null ? null : ELEV + r.blh;
  return { inv, top, topInv: inversionTop(r) };
}
/* Techo del banco a partir del perfil de temperatura: puntos (cota, T) en superficie y en 950/925/900 hPa;
   la niebla de radiación acaba donde la inversión es más brusca, así que se toma el centro del tramo con
   mayor gradiente positivo. Con solo cuatro niveles (~200 m entre ellos) es una estimación gruesa. */
function inversionTop(r) {
  if (r.T == null) return null;
  const z0 = (GRID_ELEV != null ? GRID_ELEV : ELEV) + 2;
  const pts = [[z0, r.T]];
  for (const [z, t] of [[r.gz950, r.t950], [r.gz925, r.t925], [r.gz900, r.t900]])
    if (z != null && t != null && z > pts[pts.length - 1][0] + 20) pts.push([z, t]);
  if (pts.length < 2) return null;
  const C = CONFIG.model.invTop;
  let best = null;
  for (let k = 0; k + 1 < pts.length; k++) {
    const dz = pts[k + 1][0] - pts[k][0], dT = pts[k + 1][1] - pts[k][1], g = dT / dz * 100;
    if (dT >= C.minDelta && g >= C.minGrad && (!best || g > best.g)) best = { g, z: pts[k][0] + C.frac * dz };
  }
  return best ? best.z : null;
}
/* Qué estimación del techo se usa: la de la capa límite, la del perfil, o su media. */
function pickTop(topBlh, topInv) {
  const src = CONFIG.model.topSource;
  if (src === "inv") return topInv != null ? topInv : topBlh;
  if (src === "mean") return topBlh != null && topInv != null ? (topBlh + topInv) / 2 : (topBlh != null ? topBlh : topInv);
  return topBlh;
}
function seaScore(top, inv) {
  if (top == null && inv == null) return 0.5;
  const invF = inv == null ? 0.6 : clamp(ramp(inv, 0.5, 4));
  let hF = 0.6;
  if (top != null) {
    top -= CASCO - 529;                       // umbrales calibrados con el casco de Toledo (529 m)
    hF = top < 500 ? 0.30 + 0.70 * ramp(top, 468, 500)
       : top <= 580 ? 1
       : 1 - 0.88 * ramp(top, 580, 700);
  }
  return clamp(0.10 + 0.90 * invF * hF);
}
/* Sin inversión, la capa límite ya no es el techo de un banco sino la capa de mezcla diurna:
   dar ese número como «techo de la niebla» engañaría. */
const hasInv = r => r.inv == null || r.inv >= 0.3;
const topTxt = r => !hasInv(r) ? "sin inversión" : r.top == null ? "n/d" : Math.round(r.top) + " m";

/* Las dos estimaciones del techo, para compararlas: capa límite del modelo y perfil de temperatura (950/925/900 hPa). */
function topCompare(r) {
  const f = v => v == null ? "n/d" : Math.round(v) + " m";
  return ` · capa límite ${f(r.topBlh)} · perfil de T ${f(r.topInv)}`;
}
function seaKind(r) {
  if (r.p < 22) return { t: "Sin banco que fotografiar", s: "El aire no condensa: no hay niebla que encuadrar." };
  if (!hasInv(r))
    return { t: "Bruma plana, sin inversión", s: "Sin una capa cálida que la tape, la niebla se queda deshilachada y sin relieve." };
  if (r.top == null)
    return { t: "Niebla sin techo estimado", s: "Falta la altura de la capa límite para saber si el casco quedará por encima o por debajo." };
  const top = Math.round(r.top), lm = PLACE.lmName;
  if (top > MIRADOR + 40)
    return { t: PLACE.dentro, s: `Techo hacia los ${top} m: también los miradores quedan dentro. Toma de inmersión, a pie de río.` };
  if (top >= MIRADOR)
    return { t: `Banco alto, ${lm} al límite`, s: `Techo hacia los ${top} m: el ${lm} (${CASCO} m) queda dentro y solo los miradores altos asoman.` };
  if (top >= CASCO - 29)
    return { t: PLACE.rim ? "Mar de nieblas bajo el cortado" : "Mar de nieblas: casco emergido",
             s: PLACE.rim ? `Techo hacia los ${top} m, con el borde a ${CASCO} m: la niebla llena la hoz y el cortado asoma sobre ella.`
                          : `Techo hacia los ${top} m, con el casco a ${CASCO} m: la ciudad flota sobre el banco.` };
  return { t: PLACE.rim ? "Niebla en el fondo del valle" : "Niebla en el cauce",
           s: PLACE.rim ? `Techo hacia los ${top} m: el banco se queda en el río, muy por debajo del borde. Vale desde arriba, con la hoz llena de niebla.`
                        : `Techo hacia los ${top} m: el banco se queda en el río, por debajo del casco. Vale para los puentes, no para la panorámica.` };
}
function photoOf(r) {
  const fogF = clamp(ramp(r.p / 100, CONFIG.model.photoFog[0], CONFIG.model.photoFog[1]));
  let v = fogF * r.light * (0.45 + 0.55 * r.sky) * (0.55 + 0.45 * r.sea);
  if (r.pr > 0.3) v *= 0.45;
  if (r.gu != null && r.gu > 28) v *= 0.6;
  return clamp(v);
}
const PHOTO_LEVELS = [
  { min: 70, label: "Ventana excelente",   risk: "var(--r1)" },
  { min: 50, label: "Buena ventana",       risk: "var(--accent)" },
  { min: 32, label: "Ventana aprovechable",risk: "var(--r2)" },
  { min: 15, label: "Ventana marginal",    risk: "var(--r3)" },
  { min: -1, label: "Sin ventana útil",    risk: "var(--r0)" }
];
const photoLevel = s => PHOTO_LEVELS.find(l => s >= l.min);

function enrichPhoto(rows) {
  for (const r of rows) {
    if (!r) continue;
    const ms = utcOf(r.t), s = sunPos(ms), m = moonPos(ms), ml = moonLight(ms);
    r.ms = ms; r.sunAlt = s.alt; r.sunAz = s.az; r.moonAlt = m.alt; r.moonAz = m.az;
    r.moonFrac = ml.frac; r.moonPhase = ml.phase;
    /* La luna solo alumbra si está alta, llena y el cielo alto no la tapa. */
    r.moonBoost = clamp(ml.frac * ramp(m.alt, 2, 25) * (1 - 0.8 * ramp(r.cHigh ?? 0, 30, 85)));
    const ft = fogTopOf(r);
    r.inv = ft.inv; r.topBlh = ft.top; r.topInv = ft.topInv; r.top = pickTop(ft.top, ft.topInv);
    r.sea = seaScore(ft.top, ft.inv);
    r.light = lightScore(r.sunAlt, r.moonBoost);
    r.lightName = lightName(r.sunAlt);
    r.sky = skyScore(r);
    r.photo = Math.round(photoOf(r) * 100);
  }
}

/* Mirador: alto si el casco emerge, a pie de río si el banco lo entierra o se queda en el
   cauce; dentro de cada grupo manda la luz, y se devuelve también la segunda opción, porque
   entre «luz lateral» y «sol a la espalda» la elección ya es del fotógrafo. */
const NO_DIR = { t: "sin luz direccional", why: "sin sol ni luna sobre el horizonte, la única referencia es la luz urbana del casco" };
function pickSpot(r) {
  const buried = hasInv(r) && r.top != null && r.top > MIRADOR + 40;
  const shallow = hasInv(r) && r.top != null && r.top < CASCO - 29 && r.p >= 22;
  /* En una ciudad, con el banco bajo se fotografía desde los puentes; en un cortado, desde arriba. */
  const wantHigh = PLACE.rim ? !buried : !(buried || shallow);
  const pool = SPOTS.filter(s => s.high === wantHigh);
  const dark = r.sunAlt < -6;
  const az = dark ? (r.moonAlt > 2 ? r.moonAz : null) : r.sunAz;

  const scored = pool.map(s => {
    const gap = az == null ? null : angleGap(az, s.bearing);
    /* Luz lateral primero (es la que dibuja las capas), luego el sol a la espalda. */
    let sc = gap == null ? 0.5 : gap >= 50 && gap < 130 ? 1 : gap >= 130 ? 0.86 : 0.62;
    sc += s.bonus;
    if (!buried && !shallow && r.top != null && r.top >= CASCO - 9) sc += 0.08;  // banco profundo: mejor desde arriba
    /* Cota del mirador frente al techo del banco: por encima se ve el banco desde arriba; por debajo, dentro. */
    if (hasInv(r) && r.top != null && r.p >= 22) sc += s.alt > r.top + 10 ? 0.06 : s.alt < r.top - 10 ? -0.06 : 0;
    return { spot: s, gap, sc, dir: gap == null ? NO_DIR : lightDir(gap) };
  }).sort((a, b) => b.sc - a.sc);

  return { spot: scored[0].spot, gap: scored[0].gap, dir: scored[0].dir, second: scored[1] || null, moonlit: dark };
}

/* ---------- ventanas por noche ---------- */
function nightWindows() {
  const out = [], days = [...new Set(ROWS.filter(Boolean).map(r => dayOf(r.t)))];
  for (const d of days) {
    const nd = nextDay(d);
    const win = ROWS.filter(r => r && ((dayOf(r.t) === d && hourOf(r.t) >= 19) || (dayOf(r.t) === nd && hourOf(r.t) <= 12)));
    if (win.length < 6) continue;
    const fogPeak = win.reduce((a, b) => (b.p > a.p ? b : a));
    if (ROWS[START] && fogPeak.t < ROWS[START].t) continue;
    const ahead = win.filter(r => !ROWS[START] || r.t >= ROWS[START].t);
    const shotPeak = ahead.length ? ahead.reduce((a, b) => (b.photo > a.photo ? b : a)) : fogPeak;

    /* Ventana: tramo contiguo alrededor del máximo que mantiene el 70 % de su puntuación. */
    const floor = Math.max(10, Math.round(shotPeak.photo * 0.7));
    const k = win.indexOf(shotPeak);
    let a = k, b = k;
    while (a > 0 && win[a - 1].photo >= floor) a--;
    while (b < win.length - 1 && win[b + 1].photo >= floor) b++;
    /* Ventana nocturna: lo mismo, pero solo con el sol a más de 6° bajo el horizonte
       (sin hora azul ni dorada), donde la foto depende de la luna y de la luz del casco. */
    const dark = ahead.filter(r => r.sunAlt < -6);
    let nightShot = null;
    if (dark.length) {
      const np = dark.reduce((a, b) => (b.photo > a.photo || (b.photo === a.photo && b.p > a.p) ? b : a));
      const nf = Math.max(5, Math.round(np.photo * 0.7));
      let i0 = win.indexOf(np), i1 = i0;
      while (i0 > 0 && win[i0 - 1].sunAlt < -6 && win[i0 - 1].photo >= nf) i0--;
      while (i1 < win.length - 1 && win[i1 + 1].sunAlt < -6 && win[i1 + 1].photo >= nf) i1++;
      nightShot = { peak: np, from: win[i0], to: win[i1], spot: pickSpot(np) };
    }
    out.push({ d, nd, fogPeak, shotPeak, nightShot, from: win[a], to: win[b], fog: usefulFog(win, fogPeak), sp: spreadAt(fogPeak.i), spot: pickSpot(shotPeak) });
  }
  return out.slice(0, 7);
}
/* Niebla útil de la madrugada: el tramo contiguo alrededor del máximo con probabilidad >= umbral.
   from = primera hora con niebla; clear = primera hora ya por debajo (disipación), o null si no
   se disipa dentro de la ventana de la noche (hasta las 12 h). */
function usefulFog(win, peak) {
  if (peak.p < CONFIG.fogUseful) return null;
  let a = win.indexOf(peak), b = a;
  while (a > 0 && win[a - 1].p >= CONFIG.fogUseful) a--;
  while (b < win.length - 1 && win[b + 1].p >= CONFIG.fogUseful) b++;
  return { from: win[a], last: win[b], clear: win[b + 1] || null };
}
/* Hora de salida: montado setupMin antes del inicio de la ventana y, restando el trayecto
   (coche + a pie) del mirador. Si el trayecto no está medido, solo se da la hora de estar montado. */
function departOf(w) {
  const sp = w.spot.spot, setup = w.from.ms - CONFIG.setupMin * 60000;
  const known = sp.minutosCoche != null || sp.minutosAPie != null;
  const travel = (sp.minutosCoche || 0) + (sp.minutosAPie || 0);
  return { setup, leave: known ? setup - travel * 60000 : null, travel, known };
}
function fogUsefulText(w) {
  const f = w.fog;
  if (!f) return `sin niebla útil (máx. ${w.fogPeak.p} %, por debajo del ${CONFIG.fogUseful} %)`;
  return `niebla desde las ${hhmm(f.from.t)}, ` + (f.clear ? `se disipa hacia las ${hhmm(f.clear.t)}` : "sin disiparse antes de las 13:00");
}
function departText(w) {
  const d = departOf(w);
  return d.known ? `Sal a las ${clock(d.leave)} para estar montado a las ${clock(d.setup)}`
                 : `Estar montado a las ${clock(d.setup)} (suma el trayecto: tiempos pendientes de medir)`;
}
const wazeLink = sp => `https://waze.com/ul?ll=${sp.lat},${sp.lon}&navigate=yes`;
function windowText(w) {
  const endH = (hourOf(w.to.t) + 1) % 24;
  return hhmm(w.from.t) + "–" + String(endH).padStart(2, "0") + ":00";
}
function nightWindowText(n) {
  return hhmm(n.from.t) + "–" + String((hourOf(n.to.t) + 1) % 24).padStart(2, "0") + ":00";
}


/* ---------- estado ---------- */
let ROWS = [], SERIES = [], START = 0, SEL = 0, RANGE = 168, ORDER = "photo", WINDOWS = [];

const seriesAt = i => SERIES.map(s => ({ name: s.name, res: s.res, row: s.rows[i] })).filter(x => x.row);
function spreadAt(i) {
  const ps = seriesAt(i).map(x => x.row.p);
  if (!ps.length) return null;
  return { lo: Math.min(...ps), hi: Math.max(...ps), mean: Math.round(ps.reduce((a, b) => a + b, 0) / ps.length), n: ps.length };
}


/* Luz de un mirador en un día: el sol en la salida y en la puesta frente al rumbo de la toma
   («sol a la espalda», «luz lateral» o «contraluz»), con la hora y el azimut reales de ese día. */
function spotLightBands(spot, dayIso) {
  const sd = sunDay(dayIso), out = {};
  for (const [k, ms] of [["amanecer", sd.sun.orto], ["ocaso", sd.sun.ocaso]]) {
    if (ms == null) continue;
    const az = sunPos(ms).az, gap = angleGap(az, spot.bearing);
    out[k] = { ms, az, gap, dir: lightDir(gap) };
  }
  return out;
}

/* ---------- pipeline completo (lo usan el navegador y la Action) ---------- */
/* Los miradores de data/miradores.json sustituyen a las listas de respaldo de este fichero.
   high: por encima (o casi) del punto de referencia del lugar; así la cota decide, no una marca a mano. */
function applySpotsDoc(doc) {
  for (const id in PLACES) {
    const list = doc && doc.lugares && doc.lugares[id];
    const ok = Array.isArray(list) && list.length && list.every(s => s && s.name && isFinite(s.lat) && isFinite(s.lon) && isFinite(s.alt) && isFinite(s.bearing));
    if (!ok) continue;
    PLACES[id].spots = list.map(s => Object.assign({ bonus: 0, note: "", verificar: [] }, s, { high: typeof s.high === "boolean" ? s.high : s.alt >= PLACES[id].lm - 30 }));
  }
  SPOTS = PLACE.spots;
}

/* De las respuestas de Open-Meteo al estado completo: filas, modelos, hora de inicio y ventanas. */
function computeForecast(main, ens) {
  /* El techo del banco se mide desde el fondo del valle. En Toledo la cota del modelo (467 m) ya es la
     del cauce; en Burujón el punto de malla cae en la meseta (531 m) y inflaría el techo ~95 m. */
  GRID_ELEV = typeof main.elevation === "number" ? main.elevation : null;
  if (PLACE.elevRef != null) ELEV = PLACE.elevRef;
  else if (typeof main.elevation === "number") ELEV = main.elevation;
  ROWS = buildSeries(main.hourly, "");
  enrichPhoto(ROWS);
  SERIES = [{ id: "best_match", name: "best_match", res: "mezcla automática", rows: ROWS }];
  if (ens && ens.hourly.time.length === main.hourly.time.length) {
    for (const m of ENS) {
      const rows = buildSeries(ens.hourly, "_" + m.id);
      if (rows.some(Boolean)) SERIES.push({ id: m.id, name: m.name, res: m.res, rows });
    }
  }
  const key = madridNowKey();
  let idx = ROWS.findIndex(r => r && r.t.slice(0, 13) === key);
  if (idx < 0) idx = ROWS.findIndex(r => r && r.t.slice(0, 13) >= key);
  START = Math.max(0, idx < 0 ? 0 : idx);
  SEL = START;
  WINDOWS = nightWindows();
}

/* Hash corto (FNV-1a) de los parámetros del modelo, para etiquetar cada previsión archivada. */
function configHash() {
  const txt = JSON.stringify([CONFIG.model, HOUR_W]);
  let h = 0x811c9dc5;
  for (let i = 0; i < txt.length; i++) { h ^= txt.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/* Resumen compacto de la última previsión calculada, para archivarla: probabilidad de cada modelo,
   puntuación de foto y datos físicos del modelo principal, en las próximas `hours` horas, y las ventanas. */
function forecastSnapshot(hours) {
  const n = Math.max(0, Math.min(hours, ROWS.length - START)), idx = Array.from({ length: n }, (_, k) => START + k);
  const col = f => idx.map(i => (ROWS[i] ? f(ROWS[i]) : null));
  const rnd = v => (v == null || Number.isNaN(v) ? null : Math.round(v));
  const p = {};
  for (const s of SERIES) p[s.id] = idx.map(i => (s.rows[i] ? s.rows[i].p : null));
  return {
    place: PLACE.id, start: ROWS[START] ? ROWS[START].t : null, elev: ELEV, cfg: configHash(),
    p, photo: col(r => r.photo), vis: col(r => rnd(r.vis)), blh: col(r => rnd(r.blh)), top: col(r => rnd(r.top)),
    topBlh: col(r => rnd(r.topBlh)), topInv: col(r => rnd(r.topInv)),
    inv: col(r => (r.inv == null ? null : Math.round(r.inv * 10) / 10)),
    windows: WINDOWS.map(w => ({
      d: w.d, fog: { p: w.fogPeak.p, t: w.fogPeak.t }, photo: { v: w.shotPeak.photo, p: w.shotPeak.p, t: w.shotPeak.t },
      from: w.from.t, to: w.to.t, spot: w.spot.spot.name,
      useful: w.fog ? { from: w.fog.from.t, clear: w.fog.clear ? w.fog.clear.t : null } : null
    }))
  };
}
