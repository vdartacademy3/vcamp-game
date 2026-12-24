"""
Standalone Desktop Entrypoint for the VDart Companion (VCamp) FastAPI Backend.
Packaged cleanly via PyInstaller and managed by the Electron main process.
"""
from __future__ import annotations

import argparse
import ctypes
import os
import signal
import sys
import threading
import time
from pathlib import Path

# Ensure backend root is on sys.path before app imports (source or frozen)
_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))


def _configure_environment(args: argparse.Namespace) -> None:
    os.environ.setdefault("VCAMP_DESKTOP_MODE", "1")
    os.environ.setdefault("VCAMP_ENV", "desktop")
    if args.data_dir:
        os.environ["VCAMP_DATA_DIR"] = str(Path(args.data_dir).resolve())


def _is_parent_alive(parent_pid: int) -> bool:
    if parent_pid <= 0:
        return True
    if os.name == "nt":
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, parent_pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)) == 0:
                return False
            return exit_code.value == STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(parent_pid, 0)
        return True
    except OSError:
        return False


def _start_parent_watchdog(parent_pid: int, server_ref: list) -> None:
    if parent_pid <= 0:
        return

    def _watch() -> None:
        while True:
            time.sleep(1.5)
            if not _is_parent_alive(parent_pid):
                if server_ref and getattr(server_ref[0], "should_exit", None) is not None:
                    server_ref[0].should_exit = True
                time.sleep(1.5)
                os._exit(0)

    t = threading.Thread(target=_watch, name="vcamp-parent-watchdog", daemon=True)
    t.start()


def main() -> int:
    parser = argparse.ArgumentParser(description="VCamp Bundled FastAPI Desktop Server")
    parser.add_argument("--host", default=os.getenv("VCAMP_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("VCAMP_PORT", "8000")))
    parser.add_argument("--parent-pid", type=int, default=int(os.getenv("VCAMP_PARENT_PID", "0")))
    parser.add_argument("--data-dir", default=os.getenv("VCAMP_DATA_DIR", ""))
    args = parser.parse_args()

    _configure_environment(args)

    import uvicorn
    from app.main import app  # noqa: WPS433
    from app.logging_config import logger  # noqa: WPS433

    config = uvicorn.Config(
        app=app,
        host=args.host,
        port=args.port,
        log_level="warning",
        access_log=False,
        workers=1,
        lifespan="on",
    )
    server = uvicorn.Server(config)
    server_ref = [server]

    def _handle_sig(*_args) -> None:
        server.should_exit = True

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)
    _start_parent_watchdog(args.parent_pid, server_ref)

    logger.info("Starting VCamp bundled desktop backend on http://%s:%s", args.host, args.port)
    server.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
