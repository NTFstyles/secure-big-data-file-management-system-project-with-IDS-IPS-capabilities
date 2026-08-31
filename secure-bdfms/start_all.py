#!/usr/bin/env python3
"""
start_all.py — one-command launcher for SecureBDFMS.

Boots the NameNode, 3 DataNodes, the IDS/IPS engine, and the Node.js API
as child processes, installs missing dependencies automatically, waits
for each service to report healthy, then keeps running until you press
Ctrl+C — at which point it shuts every child process down cleanly.

Usage:
    python start_all.py

Requires: Python 3.8+, Node.js 18+, both already on PATH.
"""

import json
import os
import subprocess
import sys
import time
import urllib.request
import urllib.error

ROOT = os.path.dirname(os.path.abspath(__file__))
LOG_DIR = os.path.join(ROOT, "logs")
os.makedirs(LOG_DIR, exist_ok=True)

IS_WINDOWS = os.name == "nt"
PYTHON = sys.executable  # use the same interpreter that's running this script
NPM = "npm.cmd" if IS_WINDOWS else "npm"
NODE = "node.exe" if IS_WINDOWS else "node"

processes = []  # list of (name, subprocess.Popen, logfile_handle)


def log_path(name):
    return os.path.join(LOG_DIR, f"{name}.log")


def start_process(name, cmd, cwd):
    """Start a child process with its stdout/stderr redirected to a log file."""
    logfile = open(log_path(name), "w", encoding="utf-8")
    creationflags = subprocess.CREATE_NEW_PROCESS_GROUP if IS_WINDOWS else 0
    proc = subprocess.Popen(
        cmd, cwd=cwd, stdout=logfile, stderr=subprocess.STDOUT,
        creationflags=creationflags
    )
    processes.append((name, proc, logfile))
    print(f"  started {name} (pid {proc.pid}) — log: logs/{name}.log")
    return proc


def pip_install(cwd, label):
    """Install requirements.txt, retrying with --break-system-packages if the
    environment refuses (common on some Debian/Ubuntu Python installs; harmless
    and unnecessary on Windows, where the first attempt will simply succeed)."""
    print(f"  {label}...")
    result = subprocess.run([PYTHON, "-m", "pip", "install", "-q", "-r", "requirements.txt"],
                             cwd=cwd, capture_output=True, text=True)
    if result.returncode != 0 and "externally-managed-environment" in result.stderr:
        result = subprocess.run(
            [PYTHON, "-m", "pip", "install", "-q", "--break-system-packages", "-r", "requirements.txt"],
            cwd=cwd, capture_output=True, text=True
        )
    if result.returncode != 0:
        print(f"  WARNING: {label} exited with code {result.returncode}")
        print(result.stdout[-1000:])
        print(result.stderr[-1000:])


def http_ok(url, timeout=1.5):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def wait_for(name, url, timeout_s=30):
    print(f"  waiting for {name} at {url} ...", end="", flush=True)
    start = time.time()
    while time.time() - start < timeout_s:
        if http_ok(url):
            print(" up")
            return True
        time.sleep(0.5)
        print(".", end="", flush=True)
    print(" TIMED OUT")
    return False


def shutdown_all():
    print("\nShutting down all services...")
    for name, proc, logfile in processes:
        try:
            if IS_WINDOWS:
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                                capture_output=True)
            else:
                proc.terminate()
        except Exception as e:
            print(f"  couldn't stop {name}: {e}")
        finally:
            logfile.close()
    print("Done. Goodbye.")


def main():
    print("=" * 60)
    print("SecureBDFMS — starting full stack")
    print("=" * 60)

    storage_dir = os.path.join(ROOT, "storage-python")
    ids_dir = os.path.join(ROOT, "ids-ips-python")
    backend_dir = os.path.join(ROOT, "backend-node")

    # --- 1. Dependencies ---
    print("\n[1/4] Checking dependencies (this may take a minute the first time)")
    pip_install(storage_dir, "installing storage-python requirements")
    pip_install(ids_dir, "installing ids-ips-python requirements")

    node_modules = os.path.join(backend_dir, "node_modules")
    if not os.path.isdir(node_modules):
        result = subprocess.run([NPM, "install"], cwd=backend_dir, capture_output=True, text=True)
        if result.returncode != 0:
            print("  WARNING: npm install failed")
            print(result.stdout[-1000:])
            print(result.stderr[-1000:])
    else:
        print("  node_modules already present, skipping npm install")

    env_file = os.path.join(backend_dir, ".env")
    env_example = os.path.join(backend_dir, ".env.example")
    if not os.path.isfile(env_file) and os.path.isfile(env_example):
        with open(env_example, "r") as src, open(env_file, "w") as dst:
            dst.write(src.read())
        print("  created backend-node/.env from .env.example")

    # --- 2. Storage layer ---
    print("\n[2/4] Starting storage layer (NameNode + 3 DataNodes)")
    start_process("namenode", [PYTHON, "namenode.py"], storage_dir)
    wait_for("NameNode", "http://localhost:5000/cluster/status")

    start_process("datanode-dn1", [PYTHON, "datanode.py", "dn1", "5001"], storage_dir)
    start_process("datanode-dn2", [PYTHON, "datanode.py", "dn2", "5002"], storage_dir)
    start_process("datanode-dn3", [PYTHON, "datanode.py", "dn3", "5003"], storage_dir)
    time.sleep(2)  # give DataNodes a moment to register with the NameNode

    # --- 3. IDS/IPS engine ---
    print("\n[3/4] Starting IDS/IPS engine")
    start_process("ids-engine", [PYTHON, "ids_engine.py"], ids_dir)
    wait_for("IDS/IPS engine", "http://localhost:6000/alerts")

    # --- 4. File Management API + dashboard ---
    print("\n[4/4] Starting File Management API + web dashboard")
    start_process("api", [NODE, os.path.join("src", "server.js")], backend_dir)
    api_ok = wait_for("API", "http://localhost:4000/health")

    print("\n" + "=" * 60)
    if api_ok:
        print("ALL SERVICES RUNNING")
        print("Dashboard:  http://localhost:4000")
    else:
        print("Some services may not have started correctly — check the logs/ folder.")
    print("Press Ctrl+C to stop everything.")
    print("=" * 60)

    try:
        while True:
            time.sleep(1)
            # If any process died unexpectedly, say so (but keep the rest running)
            for name, proc, _ in processes:
                if proc.poll() is not None:
                    print(f"\n[!] {name} exited unexpectedly (code {proc.returncode}) — check logs/{name}.log")
    except KeyboardInterrupt:
        shutdown_all()


if __name__ == "__main__":
    main()
