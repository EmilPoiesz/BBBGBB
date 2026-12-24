#!/usr/bin/env python3
"""Serve the site locally for testing.

Unlike `python3 -m http.server`, it tells the browser to check for a newer copy of every file
on each load, so after a change you never get an old stylesheet mixed with new code.

    python3 serve.py          # http://localhost:8123
    python3 serve.py 9000     # on another port
"""
import functools
import http.server
import sys
from pathlib import Path


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')  # reuse a file only after checking it hasn't changed
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
handler = functools.partial(NoCacheHandler, directory=str(Path(__file__).resolve().parent))
with http.server.ThreadingHTTPServer(('127.0.0.1', port), handler) as server:
    print(f'Serving BBBGBB on http://localhost:{port} (Ctrl+C to stop)')
    server.serve_forever()
