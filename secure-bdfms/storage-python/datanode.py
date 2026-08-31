"""
DataNode - Chunk Storage Service (HDFS-inspired)
---------------------------------------------------
Stores encrypted file chunks on local disk and reports liveness/capacity
to the NameNode via periodic heartbeats.

Run:  python datanode.py <node_id> <port>
Example: python datanode.py dn1 5001
"""

import os
import sys
import time
import threading
import requests
from flask import Flask, request, send_file, jsonify

if len(sys.argv) < 3:
    print("Usage: python datanode.py <node_id> <port>")
    sys.exit(1)

NODE_ID = sys.argv[1]
PORT = int(sys.argv[2])
NAMENODE_URL = os.environ.get("NAMENODE_URL", "http://localhost:5000")
STORAGE_DIR = os.path.join(os.path.dirname(__file__), "datanode_storage", NODE_ID)
os.makedirs(STORAGE_DIR, exist_ok=True)

app = Flask(__name__)


def get_capacity_used():
    total = 0
    for f in os.listdir(STORAGE_DIR):
        total += os.path.getsize(os.path.join(STORAGE_DIR, f))
    return total


def register_with_namenode():
    try:
        requests.post(f"{NAMENODE_URL}/datanode/register", json={
            "node_id": NODE_ID,
            "url": f"http://localhost:{PORT}"
        }, timeout=3)
        print(f"[{NODE_ID}] Registered with NameNode.")
    except Exception as e:
        print(f"[{NODE_ID}] Failed to register: {e}")


def heartbeat_loop():
    while True:
        try:
            requests.post(f"{NAMENODE_URL}/datanode/heartbeat", json={
                "node_id": NODE_ID,
                "capacity_used": get_capacity_used()
            }, timeout=3)
        except Exception as e:
            print(f"[{NODE_ID}] Heartbeat failed: {e}")
        time.sleep(5)


@app.route("/chunk/<chunk_id>", methods=["PUT"])
def store_chunk(chunk_id):
    """Receives raw (already encrypted) chunk bytes from the API layer."""
    chunk_path = os.path.join(STORAGE_DIR, chunk_id)
    with open(chunk_path, "wb") as f:
        f.write(request.get_data())
    return jsonify({"status": "stored", "chunk_id": chunk_id, "node_id": NODE_ID})


@app.route("/chunk/<chunk_id>", methods=["GET"])
def get_chunk(chunk_id):
    chunk_path = os.path.join(STORAGE_DIR, chunk_id)
    if not os.path.exists(chunk_path):
        return jsonify({"error": "Chunk not found on this node"}), 404
    return send_file(chunk_path)


@app.route("/chunk/<chunk_id>", methods=["DELETE"])
def delete_chunk(chunk_id):
    chunk_path = os.path.join(STORAGE_DIR, chunk_id)
    if os.path.exists(chunk_path):
        os.remove(chunk_path)
    return jsonify({"status": "deleted"})


@app.route("/status", methods=["GET"])
def status():
    return jsonify({
        "node_id": NODE_ID,
        "capacity_used": get_capacity_used(),
        "chunk_count": len(os.listdir(STORAGE_DIR))
    })


if __name__ == "__main__":
    register_with_namenode()
    threading.Thread(target=heartbeat_loop, daemon=True).start()
    app.run(port=PORT, debug=False, threaded=True)
