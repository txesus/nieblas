# Niebla en Toledo

Previsión horaria de niebla a 7 días en Toledo y en las Barrancas de Burujón, y de las **ventanas para fotografiarla**
(niebla × luz × cielo × techo del banco). Web estática (GitHub Pages): todo el cálculo ocurre en el navegador; una
GitHub Action guarda datos y avisa.

## Cómo está organizado

| Ruta | Qué es |
|---|---|
| `index.html` | La web: interfaz, gráficos, mapa, bitácora, alineaciones… |
| `js/model.js` | **El modelo** (probabilidad, foto, sol y luna, ventanas). Lo cargan la web y la Action, así que no hay dos copias. Los parámetros están en `CONFIG.model`. |
| `data/miradores.json` | Fichas de los miradores y monumentos. Lo marcado en `verificar` o a `null` está pendiente de comprobar sobre el terreno. |
| `scripts/snapshot.mjs` | Instantánea horaria: previsión, METAR y AEMET. |
| `scripts/backtest.py` | Compara lo pronosticado con lo observado. |
| `scripts/notify.mjs` | Avisos por Telegram. |
| `.github/workflows/snapshot.yml` | Ejecuta los tres scripts y publica el resultado. |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA: instalable y con datos sin conexión. |
| `serve.py` | Servidor local para desarrollo (y proxy METAR de respaldo en localhost). |

## La Action (`snapshot.yml`)

Se ejecuta **cada hora** (minuto 7) y, de 01:00 a 08:00 UTC (≈ 03:00–09:00 en Madrid, con y sin horario de verano),
también **y media**. GitHub puede retrasar los cron entre 5 y 30 minutos. También se puede lanzar a mano
(*Actions → Instantánea de datos → Run workflow*).

Cada ejecución:

1. **Instantánea** (`snapshot.mjs`): calcula con `js/model.js` la previsión de Toledo y Burujón (probabilidad de cada
   modelo, puntuación de foto, techo del banco, ventanas) y descarga los METAR y la observación de AEMET.
2. **Backtest** (`backtest.py`): evalúa los últimos 30 días y escribe `backtest.json`.
3. **Avisos** (`notify.mjs`): Telegram si la próxima madrugada supera el umbral.
4. **Publica** en la rama **`data`** (solo datos, para no ensuciar el historial de `main`). La web los lee de
   `raw.githubusercontent.com`, que sí manda CORS (caché de unos 5 min). La rama se crea sola en la primera ejecución.

Contenido de la rama `data`:

```
forecast/AAAA-MM-DD.json   previsiones archivadas (72 h por ejecución, una cada ≥ 45 min), con el hash `cfg` del modelo
metar.json, aemet.json     lo último, lo que lee la web
history/metar.json         METAR acumulados (30 días)
history/aemet.json         observaciones de AEMET acumuladas (30 días), con la cota de la estación
backtest.json              resultado del backtest
alerts.json                último aviso enviado de cada noche (evita duplicados)
meta.json                  estado de cada paso
```

### Secrets y variables (Settings → Secrets and variables → Actions)

| Nombre | Tipo | Para qué | Si falta |
|---|---|---|---|
| `AEMET_API_KEY` | Secret | Observación de AEMET (clave gratuita en <https://opendata.aemet.es>) | Se omite AEMET; la web ofrece pegar una clave propia como opción avanzada |
| `TELEGRAM_BOT_TOKEN` | Secret | Token del bot (@BotFather) | No se envían avisos |
| `TELEGRAM_CHAT_ID` | Secret | Chat al que se avisa (escribe antes al bot) | No se envían avisos |
| `ALERT_THRESHOLD` | Variable | Puntuación de foto mínima para avisar (70) | 70 |
| `ALERT_DELTA` | Variable | Cambio mínimo para repetir un aviso (15 puntos) | 15 |
| `ALERT_PLACES` | Variable | Lugares a vigilar, separados por comas (`toledo,burujon`) | `toledo` |

`GITHUB_TOKEN` lo pone GitHub; el workflow ya declara `contents: write`. El repositorio debe ser **público** para que la
web pueda leer la rama `data`.

## Ejecutar en local

```bash
python3 serve.py                      # http://localhost:4173
```

Opcional: `config.js` (ignorado por git) con `window.AEMET_KEY_DEFAULT = "…"` para usar tu clave de AEMET en local.

Instantánea y avisos (Node ≥ 18, sin dependencias):

```bash
AEMET_API_KEY=… node scripts/snapshot.mjs --out _data
node scripts/notify.mjs --data _data --dry-run      # enseña el aviso sin enviarlo
# y la web leyendo esos datos:
#   http://localhost:4173/?data=/_data/             (el parámetro solo se acepta en localhost)
```

## El backtest

```bash
python3 scripts/backtest.py --data _data [--days 30] [--lead-min 12] [--out _data/backtest.json]
```

Solo usa la biblioteca estándar de Python (≥ 3.9). Para cada hora objetivo toma la previsión más reciente hecha con al
menos `--lead-min` horas de antelación y la compara con la visibilidad medida por AEMET (niebla = menos de 1 km). Da:

- aciertos, detección (POD), falsas alarmas (FAR) e índice de amenaza (CSI) con umbrales del 30, 50 y 70 %;
- **Brier** y su mejora frente a la climatología, y la **curva de calibración** (más el error medio, ECE);
- la comparación de dos estimaciones del **techo del banco**: capa límite del modelo y perfil de temperatura
  (950/925/900 hPa), con un indicador indirecto (¿hubo niebla en la estación, a 513 m, cuando el techo la superaba?).

Mientras no haya al menos 150 horas verificadas, 10 casos de niebla, ECE ≤ 0,10 y mejora sobre la climatología, la web
llama **«índice de niebla»** a lo que sale del modelo y no «probabilidad». Los resultados se muestran en «Cómo acertamos».

### Ajustar el modelo

Todo lo ajustable está en `CONFIG.model` (`js/model.js`): pesos 55/45, suelos del 75 % y del 30–65 %, umbrales 18–80 %,
pesos del índice físico, estimación del techo (`topSource`: `"blh"`, `"inv"` o `"mean"`). Cada previsión archivada lleva
el hash de esa configuración (`cfg`), así que el backtest sabe con qué parámetros se hizo. El backtest **mide**, pero no
reajusta solo: para comparar una configuración nueva hay que dejar que se acumule histórico con ella.

## Lo que la web no hace (a propósito)

- **No guarda fotogramas de la webcam.** SkylineWebcams no permite redistribuir su imagen y el historial de git no se
  recorta; la web solo muestra su fotograma público mientras está abierta.
- **No dice si un vuelo de dron está permitido.** Solo da el techo del banco y el viento, y enlaza a ENAIRE.
- Las estimaciones de exposición, techo y luz son orientativas.

## PWA y sin conexión

`sw.js` guarda la web, el modelo y los miradores, y la última respuesta de Open-Meteo y de la rama `data`. Con red,
siempre se pide primero la versión nueva. Al cambiar los ficheros precacheados, sube `VERSION` en `sw.js`.
La web también guarda en `localStorage` la última previsión y la pinta al instante mientras llega la nueva.

## Enlaces compartibles

`#toledo`, `#barrancas`, `#toledo/2026-12-15` (noche cuya mañana es ese día) y `#toledo/2026-12-15/mirador-del-valle`.
