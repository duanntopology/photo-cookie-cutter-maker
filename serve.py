"""Local server for the cookie cutter maker.

    cd cookie-cutters && .venv/bin/python serve.py          -> http://localhost:8108

Serves app/ (the whole tool is static files; any static web host works the same way) and,
for testing only, test/ under /test/ plus POST /_save?name=X.3mf which writes into test/out/.
"""
import os, re, sys
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
APP, TEST = os.path.join(HERE, "app"), os.path.join(HERE, "test")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8108


class H(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm",
                      ".mjs": "text/javascript", ".js": "text/javascript", ".3mf": "model/3mf"}

    def translate_path(self, path):
        p = urlparse(path).path
        root, rel = (TEST, p[len("/test/"):]) if p.startswith("/test/") else (APP, p.lstrip("/"))
        full = os.path.normpath(os.path.join(root, rel))
        return full if full.startswith(root) else root

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/_save":
            self.send_error(404); return
        name = re.sub(r"[^A-Za-z0-9_.-]", "_", parse_qs(u.query).get("name", ["out.bin"])[0])
        data = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        os.makedirs(os.path.join(TEST, "out"), exist_ok=True)
        with open(os.path.join(TEST, "out", name), "wb") as f:
            f.write(data)
        self.send_response(200); self.send_header("Content-Type", "text/plain"); self.end_headers()
        self.wfile.write(f"saved {name} {len(data)}".encode())

    def log_message(self, fmt, *args):
        if "/_save" in (args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))


if __name__ == "__main__":
    print(f"Photo cookie cutter maker: http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
