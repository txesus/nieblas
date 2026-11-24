#!/usr/bin/env python3
"""Servidor local de la app de niebla.

Sirve los ficheros estáticos de esta carpeta y, además, hace de proxy para
aviationweather.gov, que publica los METAR (visibilidad medida de verdad en
aeródromos) pero no envía cabeceras CORS, así que el navegador no puede
consultarla directamente. El proxy añade esas cabeceras.

No es un proxy abierto: solo deja pasar la ruta /api/metar, solo hacia
aviationweather.gov, solo con códigos OACI, y escucha únicamente en localhost.

    python3 serve.py [puerto]
"""

import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UPSTREAM = "https://aviationweather.gov/api/data/metar"
ICAO = re.compile(r"^[A-Z]{4}$")
MAX_IDS = 8
TIMEOUT = 20


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        p = urllib.parse.urlparse(self.path).path
        if p == "/api/metar":
            self.proxy_metar()
        elif p == "/config.js":
            self.serve_config()
        else:
            super().do_GET()

    def serve_config(self):
        cfg = ROOT / "config.js"
        body = cfg.read_bytes() if cfg.exists() else b"window.AEMET_KEY_DEFAULT='';"
        self.send_response(200)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # --- proxy ---------------------------------------------------------
    def proxy_metar(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        raw = (query.get("ids") or [""])[0]
        ids = [s.strip().upper() for s in raw.split(",") if s.strip()]
        ids = [s for s in ids if ICAO.match(s)][:MAX_IDS]
        if not ids:
            return self.send_json({"error": "faltan codigos OACI validos en ?ids="}, 400)

        hours = (query.get("hours") or ["3"])[0]
        hours = hours if hours.isdigit() and 1 <= int(hours) <= 24 else "3"

        url = UPSTREAM + "?" + urllib.parse.urlencode(
            {"ids": ",".join(ids), "format": "json", "taf": "false", "hours": hours}
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
                body = res.read()
        except urllib.error.HTTPError as e:
            return self.send_json({"error": "aviationweather devolvio %d" % e.code}, 502)
        except Exception as e:                                  # red caída, DNS, timeout
            return self.send_json({"error": "no se pudo consultar aviationweather: %s" % e}, 502)

        try:
            data = json.loads(body)
        except ValueError:
            return self.send_json({"error": "aviationweather devolvio algo que no es JSON"}, 502)
        self.send_json(data, 200)

    def send_json(self, payload, status):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        if "/api/metar" in (args[0] if args else ""):
            super().log_message(fmt, *args)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4173
    handler = partial(Handler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    print("Niebla en Toledo -> http://localhost:%d  (proxy METAR en /api/metar)" % port, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
