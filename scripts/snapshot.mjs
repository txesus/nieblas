#!/usr/bin/env node
/* Instantánea horaria para GitHub Actions. Sin dependencias: solo Node ≥ 18 (fetch incluido).
 *
 *   node scripts/snapshot.mjs --out _data
 *
 * Escribe en el directorio de salida (la rama `data`):
 *   forecast/AAAA-MM-DD.json   previsión de cada modelo, probabilidad y puntuación de foto, por ejecución
 *   metar.json                 METAR de los aeródromos (últimas 6 h), lo que lee la web
 *   aemet.json                 observación de AEMET (últimas ~24 h), lo que lee la web
 *   history/metar.json         METAR acumulados (30 días), para el backtest
 *   history/aemet.json         observaciones de AEMET acumuladas (30 días), para el backtest
 *   meta.json                  estado de cada paso
 *
 * El modelo es el mismo js/model.js que usa el navegador, cargado en un contexto vm.
 * Variables de entorno: AEMET_API_KEY (opcional; sin ella se omite AEMET).
 * Sale con código 1 si algún paso falla, pero antes escribe todo lo que haya podido obtener.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const OUT = path.resolve(argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : path.join(ROOT, "_data"));
const FORECAST_HOURS = 72;          // horas de previsión que se archivan por ejecución
const FORECAST_GAP_MIN = 45;        // entre dos previsiones archivadas, para no duplicar en las ejecuciones de media hora
const HISTORY_DAYS = 30;
const AERO = ["LEGT", "LEVS", "LEMD", "LETO"];           // los mismos que la web (AERO en index.html)
const AEMET_API = "https://opendata.aemet.es/opendata/api";
const AEMET_STATION = "3260B";                          // Toledo; si no publica visibilidad, la más cercana que sí

const read = (f, dflt) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8")); } catch { return dflt; } };
const write = (f, data) => {
  const file = path.join(OUT, f);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data) + "\n");
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function retry(fn, tries = 3, wait = 15000) {
  let last;
  for (let k = 0; k < tries; k++) {
    try { return await fn(); } catch (e) { last = e; if (k < tries - 1) await sleep(wait * (k + 1)); }
  }
  throw last;
}
async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "niebla-snapshot" } });
  if (!res.ok) throw new Error(`${new URL(url).host} devolvió ${res.status}`);
  return res.json();
}

/* ---------- el modelo, en un contexto aislado ---------- */
function loadModel() {
  const ctx = vm.createContext({ fetch, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/model.js"), "utf8"), ctx, { filename: "js/model.js" });
  vm.runInContext(`applySpotsDoc(${fs.readFileSync(path.join(ROOT, "data/miradores.json"), "utf8")})`, ctx);
  return code => vm.runInContext(code, ctx);
}

async function stepForecast(status) {
  const run = loadModel();
  const now = new Date();
  const date = run("madridNowKey()").slice(0, 10);
  const file = `forecast/${date}.json`;
  const day = read(file, { date, runs: [] });
  const last = day.runs[day.runs.length - 1];
  if (last && now - new Date(last.at) < FORECAST_GAP_MIN * 60000) { status.forecast = "omitido (ya hay una previsión reciente)"; return; }

  const places = {};
  for (const id of JSON.parse(run("JSON.stringify(Object.keys(PLACES))"))) {
    run(`applyPlace(${JSON.stringify(id)})`);
    const snap = await retry(() => run(`(async () => {
      const [main, ens] = await Promise.all([fetchMain(), fetchEnsemble()]);
      computeForecast(main, ens);
      return JSON.stringify(forecastSnapshot(${FORECAST_HOURS}));
    })()`));
    places[id] = JSON.parse(snap);
  }
  day.runs.push({ at: now.toISOString(), places });
  write(file, day);
  status.forecast = "ok";
}

/* ---------- METAR (aviationweather.gov) ---------- */
async function stepMetar(status) {
  const data = await retry(() => getJson(`https://aviationweather.gov/api/data/metar?ids=${AERO.join(",")}&format=json&taf=false&hours=6`));
  if (!Array.isArray(data) || !data.length) throw new Error("sin observaciones");
  write("metar.json", { updated: new Date().toISOString(), data });
  const keep = Date.now() - HISTORY_DAYS * 86400000;
  const byKey = new Map();
  for (const o of read("history/metar.json", [])) byKey.set(o.id + "|" + o.t, o);
  for (const o of data) {
    const t = o.reportTime;
    if (o.icaoId && t) byKey.set(o.icaoId + "|" + t, { id: o.icaoId, t, visib: o.visib ?? null, temp: o.temp ?? null, dewp: o.dewp ?? null, wspd: o.wspd ?? null });
  }
  write("history/metar.json", [...byKey.values()].filter(o => Date.parse(o.t) >= keep).sort((a, b) => (a.t < b.t ? -1 : 1)));
  status.metar = `ok (${data.length} informes)`;
}

/* ---------- AEMET OpenData ---------- */
function kmBetween(la1, lo1, la2, lo2) {
  const R = 6371, rad = d => (d * Math.PI) / 180, dLa = rad(la2 - la1), dLo = rad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
/* AEMET responde en dos pasos: la API devuelve un enlace y el enlace, los datos (a veces en latin-1). */
async function aemetGet(p, key) {
  const head = await (await fetch(`${AEMET_API}${p}${p.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(key)}`)).json().catch(() => null);
  if (!head) throw new Error("AEMET devolvió una respuesta ilegible");
  if (head.estado && head.estado !== 200) throw new Error(`AEMET ${head.estado}: ${head.descripcion || ""}`);
  if (!head.datos) throw new Error("AEMET no devolvió enlace de datos");
  const res = await fetch(head.datos);
  const enc = /8859|latin/i.test(res.headers.get("content-type") || "") ? "iso-8859-15" : "utf-8";
  return JSON.parse(new TextDecoder(enc).decode(await res.arrayBuffer()));
}
async function stepAemet(status) {
  const key = process.env.AEMET_API_KEY;
  if (!key) { status.aemet = "omitido (falta el secret AEMET_API_KEY)"; return; }
  let station = AEMET_STATION, rows;
  try { rows = await aemetGet(`/observacion/convencional/datos/estacion/${station}`, key); } catch (e) { rows = null; }
  if (!Array.isArray(rows) || !rows.some(o => o.vis != null)) {
    const all = await aemetGet("/observacion/convencional/todas", key);
    const [LAT, LON] = [39.8628, -4.0273];
    let best = null;
    for (const o of all) {
      if (o.vis == null || o.lat == null || o.lon == null) continue;
      const d = kmBetween(LAT, LON, o.lat, o.lon);
      if (d <= 80 && (!best || d < best.d)) best = { id: o.idema, d };
    }
    if (!best) throw new Error("ninguna estación a menos de 80 km publica visibilidad");
    station = best.id;
    rows = await aemetGet(`/observacion/convencional/datos/estacion/${station}`, key);
  }
  rows = rows.filter(o => o && o.fint).sort((a, b) => (a.fint < b.fint ? -1 : 1));
  if (!rows.length) throw new Error("la estación no ha publicado observaciones recientes");
  write("aemet.json", { updated: new Date().toISOString(), station, rows });

  const keep = Date.now() - HISTORY_DAYS * 86400000, byKey = new Map();
  for (const o of read("history/aemet.json", [])) byKey.set(o.st + "|" + o.fint, o);
  for (const o of rows) byKey.set(station + "|" + o.fint, { st: station, fint: o.fint, alt: o.alt ?? null, vis: o.vis ?? null, ta: o.ta ?? null, tpr: o.tpr ?? null, hr: o.hr ?? null, vv: o.vv ?? null, pres: o.pres ?? null });
  write("history/aemet.json", [...byKey.values()].filter(o => Date.parse(o.fint) >= keep).sort((a, b) => (a.fint < b.fint ? -1 : 1)));
  status.aemet = `ok (estación ${station}, ${rows.length} observaciones)`;
}

/* ---------- ejecución ---------- */
fs.mkdirSync(OUT, { recursive: true });
const status = {};
let failed = false;
for (const [name, step] of [["forecast", stepForecast], ["metar", stepMetar], ["aemet", stepAemet]]) {
  try { await step(status); }
  catch (e) { failed = true; status[name] = "ERROR: " + (e && e.message ? e.message : e); }
  console.log(`${name}: ${status[name]}`);
}
write("meta.json", { updated: new Date().toISOString(), status });
process.exit(failed ? 1 : 0);
