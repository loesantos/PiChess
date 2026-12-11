#!/usr/bin/env python3
"""PiChess: local chess GUI. Run `python3 pichess.py`. Python stdlib only."""
import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import threading
import webbrowser
from urllib.parse import urlsplit

from match import Match
from rules import describe_fen
from uci import discover

STATIC = Path(__file__).resolve().parent / "static"


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address):
        super().__init__(address, Handler)
        self.match = Match()
        self.token = secrets.token_urlsafe(32)

    def server_close(self):
        self.match.close()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, data, status=200, content_type="application/json; charset=utf-8", extra=None):
        if isinstance(data, (dict, list)):
            data = json.dumps(data, ensure_ascii=False).encode("utf-8")
        elif isinstance(data, str):
            data = data.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def valid_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def do_GET(self):
        if not self.valid_host():
            self.reply({"error": "Host inválido."}, 403)
            return
        path = urlsplit(self.path).path
        if path == "/api/state":
            self.reply(self.server.match.state())
        elif path == "/api/setup":
            self.reply({"engines": discover(), "token": self.server.token})
        elif path == "/api/pgn":
            self.reply(self.server.match.pgn(), content_type="application/x-chess-pgn; charset=utf-8",
                       extra={"Content-Disposition": 'attachment; filename="pichess_partida.pgn"'})
        elif path in ("/", "/index.html", "/style.css", "/app.js") or (
                path.startswith("/pieces/") and path.rsplit("/", 1)[-1] in
                {c + p + ".svg" for c in "wb" for p in "pnbrqk"}):
            file = STATIC / ("index.html" if path == "/" else path.lstrip("/"))
            if not file.is_file() or STATIC not in file.resolve().parents:
                self.reply({"error": "Arquivo não encontrado."}, 404)
                return
            mime = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml"}[file.suffix]
            self.reply(file.read_bytes(), content_type=mime + "; charset=utf-8")
        else:
            self.reply({"error": "Recurso não encontrado."}, 404)

    def do_POST(self):
        if not self.valid_host() or not secrets.compare_digest(self.headers.get("X-PiChess-Token", ""), self.server.token):
            self.reply({"error": "Recarregue a página para renovar a sessão local."}, 403)
            return
        origin = self.headers.get("Origin")
        if origin and origin != f"http://{self.headers.get('Host')}":
            self.reply({"error": "Origem inválida."}, 403)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 16384:
                raise ValueError("Requisição inválida.")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError("Requisição inválida.")
            match = self.server.match
            action = urlsplit(self.path).path
            if action == "/api/new":
                match.new(body)
            elif action == "/api/move":
                if not isinstance(body.get("move"), str):
                    raise ValueError("Movimento inválido.")
                match.move(body["move"])
            elif action == "/api/pause":
                match.pause()
            elif action == "/api/undo":
                match.undo()
            elif action == "/api/resign":
                match.resign()
            elif action == "/api/draw":
                match.claim_draw()
            elif action == "/api/analysis":
                match.configure_analysis(body)
            elif action == "/api/fen":
                self.reply(describe_fen(body.get("fen")))
                return
            else:
                self.reply({"error": "Ação não encontrada."}, 404)
                return
            self.reply(match.state())
        except (ValueError, TypeError, OverflowError) as exc:
            self.reply({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception:
            self.reply({"error": "Não foi possível concluir a ação."}, 500)


def main():
    parser = argparse.ArgumentParser(description="PiChess — xadrez local com motores UCI")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true", help="não abrir o navegador automaticamente")
    args = parser.parse_args()
    try:
        server = Server(("127.0.0.1", args.port))
    except OSError as exc:
        parser.exit(1, f"Não foi possível abrir a porta {args.port}: {exc}\nUse --port 8766 para escolher outra.\n")
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"\n  PiChess está pronto: {url}\n  Encerre com Ctrl+C neste terminal.\n", flush=True)
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        print("\nEncerrando o PiChess e os motores…", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
