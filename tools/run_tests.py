"""Runs tests/index.html in a browser without a window and waits for the result. Used before every deployment.

Usage: python tools/run_tests.py [path of Chrome or Edge]
Ends with code 0 only if the page reports that every test has passed.
"""

import functools
import http.server
import pathlib
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
TIMEOUT = 90  # s for everything, normally it takes a few seconds
BROWSERS = [
    'google-chrome', 'chromium', 'chromium-browser', 'msedge',
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
messages = queue.Queue()


class Handler(http.server.SimpleHTTPRequestHandler):
    """Serves the project, and receives one message for each test and one at the end."""

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def do_POST(self):
        size = int(self.headers.get('Content-Length', 0))
        messages.put((self.path, self.rfile.read(size).decode('utf-8', 'replace')))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


def wait_for_result(browser):
    end = time.monotonic() + TIMEOUT
    last = 'none'
    while time.monotonic() < end:
        try:
            path, text = messages.get(timeout=0.5)
        except queue.Empty:
            if browser.poll() not in (None, 0):
                print(f'The browser stopped with code {browser.returncode}.')
                return False
            continue
        print(text, flush=True)
        if path == '/report/end':
            return text.startswith('PASSED')
        last = text
    print(f'No result after {TIMEOUT} s. Last message: {last}')
    return False


def main():
    program = sys.argv[1] if len(sys.argv) > 1 else next(filter(None, map(shutil.which, BROWSERS)), None)
    if not program:
        print('No Chrome or Edge found.')
        return 1
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    profile = tempfile.mkdtemp()
    url = f'http://127.0.0.1:{server.server_port}/tests/?report'
    # The port for debugging keeps the browser open until it is stopped here
    browser = subprocess.Popen(
        [program, '--headless', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', f'--user-data-dir={profile}', url],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        return 0 if wait_for_result(browser) else 1
    finally:
        browser.terminate()
        try:
            browser.wait(10)
        except subprocess.TimeoutExpired:
            browser.kill()
        server.shutdown()
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.exit(main())
