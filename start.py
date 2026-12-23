"""Start the GLOF webtool and open it in the browser.

    python start.py                 normal start
    python start.py --port 9000     use another port
    python start.py --no-browser    do not open the browser
    python start.py --data FOLDER   keep the saved outlines in another folder
"""

import argparse
import http.client
import json
import os
import socket
import sqlite3
import sys
import threading
import time
import urllib.request
import webbrowser

if sys.version_info < (3, 10):
    sys.exit("The tool needs Python 3.10 or newer.")


def already_running(port):
    """The data folder of the tool if it is already running at this port, else None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=2) as answer:
            return json.load(answer).get("glof_webtool_data")
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return None


def open_port(first, tries=20):
    """The first free port, reachable from this computer only."""
    for port in range(first, first + tries):
        connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if sys.platform != "win32":      # on Windows this would share a used port
            connection.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            connection.bind(("127.0.0.1", port))
            return connection, port
        except OSError:
            connection.close()
    sys.exit(f"Ports {first} to {first + tries - 1} are all in use.")


def main():
    options = argparse.ArgumentParser(description=__doc__,
                                      formatter_class=argparse.RawDescriptionHelpFormatter)
    options.add_argument("--port", type=int, default=8765)
    options.add_argument("--no-browser", action="store_true")
    options.add_argument("--data", metavar="FOLDER")
    options = options.parse_args()
    if options.data:
        os.environ["GLOF_WEBTOOL_DATA"] = options.data

    connection, port = open_port(options.port)
    folder = already_running(options.port) if port != options.port else None
    if folder:
        connection.close()
        print(f"The tool is already running at http://localhost:{options.port}\n"
              f"with the data folder {folder}")
        if not options.no_browser:
            webbrowser.open(f"http://localhost:{options.port}")
        return

    print("Starting ...", flush=True)
    try:
        import uvicorn

        from glof_webtool import __version__, outlines, settings
        from glof_webtool.server import app
    except ModuleNotFoundError as problem:
        sys.exit(f"The Python package '{problem.name}' is missing. Install everything with:\n\n"
                 f'    "{sys.executable}" -m pip install -r requirements.txt\n')

    try:
        settings.prepare()
        outlines.prepare()
    except (OSError, sqlite3.Error) as problem:
        sys.exit(f"The data folder {settings.DATA} cannot be used: {problem}")

    address = f"http://localhost:{port}"
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))

    def announce():
        while not server.started:
            time.sleep(0.1)
        print(f"\nThe GLOF webtool {__version__} is running at {address}\n"
              "Keep this window open while you work. Ctrl+C stops the tool.\n", flush=True)
        if not options.no_browser:
            webbrowser.open(address)

    threading.Thread(target=announce, daemon=True).start()
    server.run(sockets=[connection])


if __name__ == "__main__":
    main()
