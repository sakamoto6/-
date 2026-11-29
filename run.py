import os
import sqlite3
import threading
from datetime import datetime, time, timedelta
from pathlib import Path

from waitress import serve
from server.app import TAIPEI, create_app, purge


def cleanup(app):
    while True:
        now = datetime.now(TAIPEI)
        midnight = datetime.combine(now.date() + timedelta(days=1), time.min, TAIPEI)
        threading.Event().wait(max(1, (midnight-now).total_seconds()))
        with sqlite3.connect(app.config["DATABASE"], timeout=15) as conn:
            purge(conn, app.config["TODAY"]())


if __name__ == "__main__":
    app = create_app()
    with sqlite3.connect(app.config["DATABASE"]) as conn:
        purge(conn, app.config["TODAY"]())
    threading.Thread(target=cleanup, args=(app,), daemon=True).start()
    host, port = os.getenv("HOST", "127.0.0.1"), int(os.getenv("PORT", "8080"))
    print(f"Serving http://{host}:{port}", flush=True)
    serve(app, host=host, port=port, max_request_body_size=6 * 1024 * 1024)
