#!/usr/bin/env node
/* Avisos por Telegram desde la Action. Sin dependencias (Node ≥ 18).
 *
 *   node scripts/notify.mjs --data _data [--dry-run]
 *
 * Lee la última previsión archivada por snapshot.mjs (forecast/AAAA-MM-DD.json) y, para la próxima
 * madrugada de cada lugar, avisa si la puntuación de foto llega al umbral. Para no repetirse, guarda en
 * alerts.json lo último enviado de cada noche y solo vuelve a avisar si la puntuación cambia al menos
 * ALERT_DELTA puntos (al alza o a la baja).
 *
 * Variables de entorno (en el workflow, secrets y variables del repositorio):
 *   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID   obligatorias para enviar (si faltan, no se avisa y no es un error)
 *   ALERT_THRESHOLD   puntuación de foto mínima para avisar            (por defecto 70)
 *   ALERT_DELTA       cambio mínimo para repetir el aviso              (por defecto 15)
 *   ALERT_PLACES      lugares separados por comas                      (por defecto toledo)
 *   SITE_URL          enlace de la web                                 (por defecto el de GitHub Pages)
 *   TELEGRAM_API      solo para pruebas con un servidor local
 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const DATA = path.resolve(arg("--data", "_data"));
const DRY = argv.includes("--dry-run");
const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const THRESHOLD = num(process.env.ALERT_THRESHOLD, 70);
const DELTA = num(process.env.ALERT_DELTA, 15);
const PLACES = (process.env.ALERT_PLACES || "toledo").split(",").map(s => s.trim()).filter(Boolean);
const SITE = (process.env.SITE_URL || "https://txesus.github.io/nieblas/").replace(/\/?$/, "/");
const API = process.env.TELEGRAM_API || "https://api.telegram.org";
const NAMES = { toledo: "Toledo", burujon: "Barrancas de Burujón" };
const ALIAS = { burujon: "barrancas" };      // el hash de la web usa #barrancas
const KEEP_DAYS = 14;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const nextDay = iso => new Date(Date.parse(iso + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);

/* Última previsión archivada (la del fichero más reciente). */
function latestRun() {
  const dir = path.join(DATA, "forecast");
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort().reverse()) {
    const runs = readJson(path.join(dir, f), { runs: [] }).runs;
    if (runs.length) return runs[runs.length - 1];
  }
  return null;
}

/* Próxima madrugada: la primera ventana que aún no ha pasado (snapshot.mjs ya descarta las anteriores a `start`). */
function nextWindow(pl) {
  return (pl.windows || []).find(w => w.photo && w.photo.t >= pl.start) || null;
}

function message(place, w, prev) {
  const nd = nextDay(w.d), name = NAMES[place] || place, hh = t => t.slice(11, 16);
  const trend = prev ? ` (antes ${prev.score}, ${w.photo.v > prev.score ? "sube" : "baja"})` : "";
  const lines = [
    `${w.photo.v >= THRESHOLD ? "📸" : "ℹ️"} ${name}: ventana de foto ${w.photo.v}/100${trend}`,
    `Madrugada del ${nd}, ${hh(w.from)}–${String((parseInt(hh(w.to), 10) + 1) % 24).padStart(2, "0")}:00 · ${w.spot}`,
    `Índice de niebla ${w.fog.p} % (máx. ${hh(w.fog.t)})` + (w.useful ? `, niebla útil desde las ${hh(w.useful.from)}` + (w.useful.clear ? ` hasta las ${hh(w.useful.clear)}` : "") : ""),
    `${SITE}#${ALIAS[place] || place}/${nd}`
  ];
  return { nd, text: lines.join("\n") };
}

async function send(text) {
  const res = await fetch(`${API}/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true })
  });
  if (!res.ok) throw new Error(`Telegram devolvió ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const run = latestRun();
if (!run) { console.log("Sin previsión archivada: nada que avisar."); process.exit(0); }
const canSend = DRY || (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
if (!canSend) console.log("Faltan TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID: se calcula pero no se envía.");

const file = path.join(DATA, "alerts.json");
const state = readJson(file, {});
let failed = false, sent = 0;
for (const place of PLACES) {
  const pl = run.places && run.places[place];
  const w = pl && nextWindow(pl);
  if (!w) { console.log(`${place}: sin ventana próxima.`); continue; }
  const key = `${place}|${nextDay(w.d)}`, prev = state[key], score = w.photo.v;
  const first = !prev && score >= THRESHOLD;
  const changed = prev && Math.abs(score - prev.score) >= DELTA;
  if (!first && !changed) { console.log(`${place}: ${score}/100 (${prev ? "último aviso " + prev.score : "bajo el umbral " + THRESHOLD}), sin aviso.`); continue; }
  const msg = message(place, w, prev);
  console.log(`${place}: AVISO ${score}/100\n${msg.text}\n`);
  if (!canSend || DRY) continue;
  try { await send(msg.text); state[key] = { score, at: new Date().toISOString() }; sent++; }
  catch (e) { failed = true; console.error(`${place}: no se pudo enviar: ${e.message}`); }
}

if (!DRY) {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  for (const k of Object.keys(state)) if (k.split("|")[1] < cutoff) delete state[k];
  if (sent || fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(state, null, 1) + "\n");
}
process.exit(failed ? 1 : 0);
