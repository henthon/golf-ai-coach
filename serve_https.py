#!/usr/bin/env python3
import http.server
import json
import os
import socket
import ssl
import subprocess
import threading
from pathlib import Path


ROOT = Path(__file__).resolve().parent
CERT = ROOT / ".loopcoach-cert.pem"
KEY = ROOT / ".loopcoach-key.pem"
PORT = int(os.environ.get("PORT", "5443"))

_lock = threading.Lock()
_cmd_queue = []
_session_state = {"running": False, "muted": False, "mode": "side", "strictness": 2}


class LoopCoachHandler(http.server.SimpleHTTPRequestHandler):
    def do_OPTIONS(self):
        self._cors(200)
        self.end_headers()

    def do_GET(self):
        if self.path == "/rc":
            self._rc_get()
        elif self.path == "/rc/state":
            self._state_get()
        else:
            super().do_GET()

    def do_POST(self):
        if self.path == "/rc":
            self._rc_post()
        elif self.path == "/rc/state":
            self._state_post()
        else:
            self.send_error(404)

    def _cors(self, code):
        self.send_response(code)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, data):
        body = json.dumps(data).encode()
        self._cors(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", 0))
        return self.rfile.read(length)

    def _rc_get(self):
        with _lock:
            cmds = list(_cmd_queue)
            _cmd_queue.clear()
        self._json(cmds)

    def _state_get(self):
        with _lock:
            state = dict(_session_state)
        self._json(state)

    def _rc_post(self):
        try:
            cmd = json.loads(self._read_body())
        except Exception:
            self.send_error(400)
            return
        with _lock:
            _cmd_queue.append(cmd)
        self._json({"ok": True})

    def _state_post(self):
        try:
            data = json.loads(self._read_body())
        except Exception:
            self.send_error(400)
            return
        with _lock:
            _session_state.update(data)
        self._json({"ok": True})

    def log_message(self, format, *args):
        pass


def lan_ip():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def ensure_cert():
    if CERT.exists() and KEY.exists():
        return
    subprocess.run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", str(KEY), "-out", str(CERT),
            "-days", "30", "-subj", "/CN=LoopCoach Local",
        ],
        check=True,
        cwd=ROOT,
    )


def main():
    ensure_cert()
    os.chdir(ROOT)
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), LoopCoachHandler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=CERT, keyfile=KEY)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    ip = lan_ip()
    print("LoopCoach HTTPS server")
    print(f"  Main:    https://localhost:{PORT}")
    print(f"  Phone:   https://{ip}:{PORT}")
    print(f"  Remote:  https://{ip}:{PORT}/remote.html")
    print("Your browser may show a certificate warning for this local prototype.")
    server.serve_forever()


if __name__ == "__main__":
    main()
