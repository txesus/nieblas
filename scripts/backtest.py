#!/usr/bin/env python3
"""Backtest: compara la niebla pronosticada con la visibilidad observada.

    python3 scripts/backtest.py --data _data [--days 30] [--lead-min 12] [--out _data/backtest.json]

Entrada (la rama `data`, que escribe scripts/snapshot.mjs):
    forecast/AAAA-MM-DD.json   previsiones archivadas (probabilidad de cada modelo por hora)
    history/aemet.json         observaciones de la estación de AEMET (visibilidad en km)
    history/metar.json         METAR de los aeródromos (contexto regional)

Verdad de referencia: niebla = visibilidad < 1 km en la estación de AEMET de Toledo. Para cada hora
objetivo se usa la previsión más reciente que se hizo con al menos --lead-min horas de antelación,
de modo que se evalúa lo que el visitante veía el día antes y no un ajuste a posteriori.

Techo del banco (P5): se compara la estimación por capa límite del modelo con la del perfil de temperatura
(950/925/900 hPa). Como no hay observaciones del techo, se usa un indicador indirecto: si en las horas de
niebla probable (p ≥ 50 %) la estimación sitúa el banco por encima de la cota de la estación de AEMET
(513 m en Toledo), ¿se observó niebla en la estación?

Salida: aciertos con umbrales 30/50/70 %, puntuación de Brier (y su skill frente a la climatología),
curva de calibración y un veredicto `calibration.ok` que la web usa para decidir si habla de
«probabilidad» o de «índice». Solo biblioteca estándar.
"""
import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

MADRID = ZoneInfo("Europe/Madrid")
THRESHOLDS = (30, 50, 70)
FOG_KM = 1.0                      # niebla: visibilidad por debajo de 1 km
DAWN = range(0, 11)               # «madrugada»: 00–10 h locales, donde de verdad se juega la niebla
MIN_SAMPLES, MIN_EVENTS, MAX_ECE = 150, 10, 0.10   # condiciones para hablar de «probabilidad»


def load(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def parse_iso(t):
    """'2026-12-14T15:00:00+0000' o '...Z' -> datetime UTC."""
    t = t.replace("Z", "+00:00")
    t = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", t)
    d = datetime.fromisoformat(t)
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def hour_floor(d):
    return d.replace(minute=0, second=0, microsecond=0)


def metar_vis_m(v):
    """El METAR da millas terrestres: '6+', '1 1/2', '0.25'..."""
    if v is None:
        return None
    s, MI = str(v).strip(), 1609.34
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\+", s)
    if m:
        return float(m.group(1)) * MI
    m = re.fullmatch(r"(\d+)\s+(\d+)/(\d+)", s)
    if m:
        return (int(m.group(1)) + int(m.group(2)) / int(m.group(3))) * MI
    m = re.fullmatch(r"(\d+)/(\d+)", s)
    if m:
        return int(m.group(1)) / int(m.group(2)) * MI
    try:
        return float(s) * MI
    except ValueError:
        return None


# ---------- verdad de referencia ----------
def aemet_truth(rows):
    out = {}
    for o in rows:
        if o.get("vis") is None or not o.get("fint"):
            continue
        out[hour_floor(parse_iso(o["fint"]))] = float(o["vis"]) < FOG_KM
    return out


def metar_truth(rows):
    """Niebla regional: algún aeródromo con visibilidad < 1 km en esa hora."""
    out = {}
    for o in rows:
        v = metar_vis_m(o.get("visib"))
        if v is None or not o.get("t"):
            continue
        h = hour_floor(parse_iso(o["t"]))
        out[h] = out.get(h, False) or v < FOG_KM * 1000
    return out


# ---------- muestras: (serie, hora objetivo) -> previsión con antelación suficiente ----------
def collect(data_dir, place, lead_min, t_from, t_to):
    best = {}   # objetivo -> (lead, run)
    cfgs = set()
    for f in sorted((Path(data_dir) / "forecast").glob("*.json")):
        for run in load(f, {}).get("runs", []):
            pl = run.get("places", {}).get(place)
            if not pl or not pl.get("start"):
                continue
            at = parse_iso(run["at"])
            start = datetime.fromisoformat(pl["start"]).replace(tzinfo=MADRID).astimezone(timezone.utc)
            for k in range(len(pl.get("photo", []))):
                tgt = start + timedelta(hours=k)
                lead = (tgt - at).total_seconds() / 3600
                if lead < lead_min or not (t_from <= tgt < t_to):
                    continue
                cur = best.get(tgt)
                if cur is None or lead < cur[0]:
                    best[tgt] = (lead, k, pl, run["at"])
    samples = {}
    for tgt, (lead, k, pl, at) in best.items():
        cfgs.add(pl.get("cfg"))
        ps = {m: arr[k] for m, arr in pl["p"].items() if k < len(arr) and arr[k] is not None}
        if not ps:
            continue
        ps["mean"] = sum(ps.values()) / len(ps)
        at_k = lambda key: (pl[key][k] if key in pl and k < len(pl[key]) else None)
        blh = at_k("topBlh") if "topBlh" in pl else at_k("top")        # las previsiones antiguas solo traían `top` (capa límite)
        samples[tgt] = {"p": ps, "lead": lead, "photo": at_k("photo"), "top": {"blh": blh, "inv": at_k("topInv")}}
    return samples, sorted(c for c in cfgs if c)


# ---------- métricas ----------
def metrics(pairs):
    """pairs: [(p en %, observado bool)]"""
    n = len(pairs)
    if not n:
        return {"n": 0}
    events = sum(1 for _, o in pairs if o)
    base = events / n
    brier = sum((p / 100 - (1 if o else 0)) ** 2 for p, o in pairs) / n
    ref = base * (1 - base)
    res = {"n": n, "events": events, "base_rate": round(base, 4), "brier": round(brier, 4),
           "brier_ref": round(ref, 4), "bss": round(1 - brier / ref, 4) if ref > 0 else None, "thresholds": {}}
    for T in THRESHOLDS:
        tp = sum(1 for p, o in pairs if p >= T and o)
        fp = sum(1 for p, o in pairs if p >= T and not o)
        fn = sum(1 for p, o in pairs if p < T and o)
        tn = n - tp - fp - fn
        res["thresholds"][str(T)] = {
            "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "accuracy": round((tp + tn) / n, 4),
            "pod": round(tp / (tp + fn), 4) if tp + fn else None,         # niebla observada que se avisó
            "far": round(fp / (tp + fp), 4) if tp + fp else None,         # avisos que no se cumplieron
            "csi": round(tp / (tp + fp + fn), 4) if tp + fp + fn else None}
    bins, ece = [], 0.0
    for b in range(10):
        lo, hi = b * 10, (b + 1) * 10
        sub = [(p, o) for p, o in pairs if lo <= p < hi or (b == 9 and p == 100)]
        if not sub:
            bins.append({"lo": lo, "hi": hi, "n": 0})
            continue
        mp = sum(p for p, _ in sub) / len(sub) / 100
        of = sum(1 for _, o in sub if o) / len(sub)
        bins.append({"lo": lo, "hi": hi, "n": len(sub), "mean_p": round(mp, 4), "obs": round(of, 4)})
        ece += len(sub) / n * abs(mp - of)
    res["calibration"] = bins
    res["ece"] = round(ece, 4)
    return res


def evaluate(samples, truth, series_names):
    out = {}
    for name in series_names:
        for label, hours in (("madrugada", DAWN), ("todas", range(24))):
            pairs = [(s["p"][name], truth[h]) for h, s in samples.items()
                     if h in truth and name in s["p"] and h.astimezone(MADRID).hour in hours]
            out.setdefault(name, {})[label] = metrics(pairs)
    return out


def bank_top(samples, truth, station_alt, min_p=50):
    """¿Qué estimación del techo predice mejor que la niebla llegue a la estación de AEMET?"""
    out = {}
    for name in ("blh", "inv", "mean"):
        pairs = []
        for h, s in samples.items():
            if h not in truth or h.astimezone(MADRID).hour not in DAWN or s["p"].get("best_match", 0) < min_p:
                continue
            blh, inv = s["top"]["blh"], s["top"]["inv"]
            top = (blh + inv) / 2 if name == "mean" and blh is not None and inv is not None else \
                  blh if name == "blh" else inv if name == "inv" else None
            if top is not None:
                pairs.append((top >= station_alt, truth[h]))
        n = len(pairs)
        if not n:
            out[name] = {"n": 0}
            continue
        tp = sum(1 for a, o in pairs if a and o); fp = sum(1 for a, o in pairs if a and not o)
        fn = sum(1 for a, o in pairs if not a and o); tn = n - tp - fp - fn
        out[name] = {"n": n, "tp": tp, "fp": fp, "fn": fn, "tn": tn, "accuracy": round((tp + tn) / n, 4),
                     "pod": round(tp / (tp + fn), 4) if tp + fn else None,
                     "far": round(fp / (tp + fp), 4) if tp + fp else None}
    ok = {k: v for k, v in out.items() if v.get("n", 0) >= MIN_SAMPLES // 3}
    best = max(ok, key=lambda k: ok[k]["accuracy"]) if ok else None
    return {"station_alt": station_alt, "min_p": min_p, "estimators": out, "best": best}


def verdict(m):
    """¿Se puede llamar «probabilidad» a lo que sale del modelo principal?"""
    reasons = []
    if m.get("n", 0) < MIN_SAMPLES:
        reasons.append(f"pocas horas verificadas ({m.get('n', 0)} de {MIN_SAMPLES})")
    if m.get("events", 0) < MIN_EVENTS:
        reasons.append(f"pocos casos de niebla observada ({m.get('events', 0)} de {MIN_EVENTS})")
    if m.get("n", 0) and m.get("ece") is not None and m["ece"] > MAX_ECE:
        reasons.append(f"mala calibración (error medio {m['ece']:.2f} > {MAX_ECE:.2f})")
    if m.get("bss") is not None and m["bss"] <= 0:
        reasons.append("no mejora a la climatología (Brier skill ≤ 0)")
    return {"ok": not reasons, "reasons": reasons, "n": m.get("n", 0), "events": m.get("events", 0),
            "ece": m.get("ece"), "bss": m.get("bss")}


def report(res):
    w = res["window"]
    print(f"Backtest {w['from']} → {w['to']} · antelación ≥ {res['lead_min']} h · verdad: {res['truth']}")
    for name in ("best_match", "mean"):
        m = res["series"].get(name, {}).get("madrugada", {})
        if not m.get("n"):
            print(f"  {name}: sin horas verificadas"); continue
        print(f"  {name} (00–10 h): n={m['n']} niebla observada={m['events']} ({m['base_rate']*100:.1f} %) "
              f"Brier={m['brier']:.3f} (ref {m['brier_ref']:.3f}, skill {m['bss']}) ECE={m['ece']:.3f}")
        for T, t in m["thresholds"].items():
            print(f"     ≥{T} %: aciertos {t['accuracy']*100:.0f} %  POD {t['pod']}  FAR {t['far']}  CSI {t['csi']}")
    bt = res.get("bank_top", {})
    for name, e in bt.get("estimators", {}).items():
        if e.get("n"):
            print(f"  Techo «{name}» (≥{bt['station_alt']:g} m ⇒ niebla en la estación, p ≥ {bt['min_p']} %): n={e['n']} aciertos {e['accuracy']*100:.0f} %  POD {e['pod']}  FAR {e['far']}")
    if bt.get("best"):
        print(f"  Mejor estimador del techo hasta ahora: {bt['best']}")
    c = res["calibration"]
    print("  Calibración: " + ("OK, se puede hablar de probabilidad" if c["ok"] else "NO calibrado → «índice de niebla»: " + "; ".join(c["reasons"])))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default="_data")
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--lead-min", type=float, default=12)
    ap.add_argument("--place", default="toledo")
    ap.add_argument("--out")
    ap.add_argument("--station-alt", type=float, help="cota (m) de la estación de AEMET; por defecto la del histórico o 513")
    ap.add_argument("--now", help="instante de referencia ISO (solo para pruebas)")
    a = ap.parse_args()

    now = parse_iso(a.now) if a.now else datetime.now(timezone.utc)
    t_to, t_from = hour_floor(now) + timedelta(hours=1), hour_floor(now) - timedelta(days=a.days)
    samples, cfgs = collect(a.data, a.place, a.lead_min, t_from, t_to)
    ahist = load(Path(a.data) / "history/aemet.json", [])
    atruth = aemet_truth(ahist)
    alts = [o["alt"] for o in ahist if o.get("alt") is not None]
    station_alt = a.station_alt if a.station_alt else (alts[-1] if alts else 513.0)
    mtruth = metar_truth(load(Path(a.data) / "history/metar.json", []))
    names = sorted({k for s in samples.values() for k in s["p"]})

    res = {
        "generated": now.isoformat(), "place": a.place, "lead_min": a.lead_min,
        "window": {"days": a.days, "from": t_from.date().isoformat(), "to": t_to.date().isoformat()},
        "truth": f"visibilidad < {FOG_KM:g} km en la estación de AEMET",
        "configs": cfgs,
        "series": evaluate(samples, atruth, names),
        "metar_regional": {n: evaluate(samples, mtruth, [n])[n] for n in ("best_match", "mean") if n in names},
    }
    res["bank_top"] = bank_top(samples, atruth, station_alt)
    main_m = res["series"].get("best_match", {}).get("madrugada", {"n": 0})
    res["calibration"] = verdict(main_m)
    report(res)
    if a.out:
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps(res, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
