"""
NameNode - Metadata & Coordination Service (HDFS-inspired)
------------------------------------------------------------
Responsibilities:
  * Track which chunks make up each file (the "namespace")
  * Track which DataNodes hold which chunks (replication map)
  * Decide chunk placement across DataNodes (round-robin + replication factor)
  * Track DataNode liveness via heartbeats
  * Serve metadata to the Node.js File Management API

Run:  python namenode.py   (listens on :5000)
"""

import hashlib
import time
import threading
from flask import Flask, request, jsonify

app = Flask(__name__)

REPLICATION_FACTOR = 2
HEARTBEAT_TIMEOUT_SECONDS = 15

# In-memory metadata store (would be a proper DB / persisted edit-log in production)
# file_id -> { filename, size, owner, chunks: [chunk_id...], checksum, created_at }
FILE_TABLE = {}

# chunk_id -> [datanode_id, datanode_id, ...]   (which nodes hold a replica)
CHUNK_LOCATIONS = {}

# datanode_id -> { url, last_heartbeat, capacity_used }
DATANODES = {}

_lock = threading.Lock()


def pick_datanodes_for_chunk(n=REPLICATION_FACTOR):
    """Round-robin placement across live DataNodes, favoring least-used nodes."""
    now = time.time()
    live_nodes = [
        node_id for node_id, meta in DATANODES.items()
        if now - meta["last_heartbeat"] < HEARTBEAT_TIMEOUT_SECONDS
    ]
    if not live_nodes:
        return []
    live_nodes.sort(key=lambda nid: DATANODES[nid]["capacity_used"])
    return live_nodes[:n] if len(live_nodes) >= n else live_nodes


@app.route("/datanode/register", methods=["POST"])
def register_datanode():
    data = request.json
    node_id = data["node_id"]
    with _lock:
        DATANODES[node_id] = {
            "url": data["url"],
            "last_heartbeat": time.time(),
            "capacity_used": 0
        }
    return jsonify({"status": "registered", "node_id": node_id})


@app.route("/datanode/heartbeat", methods=["POST"])
def heartbeat():
    data = request.json
    node_id = data["node_id"]
    with _lock:
        if node_id in DATANODES:
            DATANODES[node_id]["last_heartbeat"] = time.time()
            DATANODES[node_id]["capacity_used"] = data.get("capacity_used", 0)
            return jsonify({"status": "ok"})
    return jsonify({"status": "unknown_node"}), 404


@app.route("/file/plan-write", methods=["POST"])
def plan_write():
    """
    Called by the API layer BEFORE uploading chunks.
    Client tells us how many chunks the file will be split into;
    we return where each chunk should be sent (with replicas).
    """
    data = request.json
    file_id = data["file_id"]
    num_chunks = data["num_chunks"]

    plan = []
    with _lock:
        for i in range(num_chunks):
            chunk_id = f"{file_id}_chunk{i}"
            targets = pick_datanodes_for_chunk()
            if not targets:
                return jsonify({"error": "No live DataNodes available"}), 503
            CHUNK_LOCATIONS[chunk_id] = targets
            plan.append({
                "chunk_id": chunk_id,
                "targets": [DATANODES[t]["url"] for t in targets]
            })
    return jsonify({"plan": plan})


@app.route("/file/commit", methods=["POST"])
def commit_file():
    """Called after all chunks are successfully written to DataNodes."""
    data = request.json
    file_id = data["file_id"]
    with _lock:
        FILE_TABLE[file_id] = {
            "filename": data["filename"],
            "owner": data["owner"],
            "size": data["size"],
            "chunks": data["chunks"],
            "checksum": data["checksum"],
            "created_at": time.time(),
            "encrypted": data.get("encrypted", True)
        }
    return jsonify({"status": "committed", "file_id": file_id})


@app.route("/file/<file_id>/locations", methods=["GET"])
def get_file_locations(file_id):
    """Called before download - returns chunk order + where to fetch each from."""
    with _lock:
        meta = FILE_TABLE.get(file_id)
        if not meta:
            return jsonify({"error": "File not found"}), 404
        chunk_plan = []
        for chunk_id in meta["chunks"]:
            live_targets = [
                DATANODES[nid]["url"] for nid in CHUNK_LOCATIONS.get(chunk_id, [])
                if nid in DATANODES and time.time() - DATANODES[nid]["last_heartbeat"] < HEARTBEAT_TIMEOUT_SECONDS
            ]
            chunk_plan.append({"chunk_id": chunk_id, "replicas": live_targets})
        return jsonify({"meta": meta, "chunk_plan": chunk_plan})


@app.route("/file", methods=["GET"])
def list_files():
    owner = request.args.get("owner")
    with _lock:
        files = [
            {"file_id": fid, **meta} for fid, meta in FILE_TABLE.items()
            if owner is None or meta["owner"] == owner
        ]
    return jsonify({"files": files})


@app.route("/file/<file_id>", methods=["DELETE"])
def delete_file(file_id):
    with _lock:
        meta = FILE_TABLE.pop(file_id, None)
        if not meta:
            return jsonify({"error": "File not found"}), 404
        for chunk_id in meta["chunks"]:
            CHUNK_LOCATIONS.pop(chunk_id, None)
    return jsonify({"status": "deleted"})


@app.route("/cluster/status", methods=["GET"])
def cluster_status():
    now = time.time()
    with _lock:
        nodes = [
            {
                "node_id": nid,
                "url": meta["url"],
                "alive": now - meta["last_heartbeat"] < HEARTBEAT_TIMEOUT_SECONDS,
                "capacity_used": meta["capacity_used"]
            }
            for nid, meta in DATANODES.items()
        ]
    return jsonify({
        "datanodes": nodes,
        "total_files": len(FILE_TABLE),
        "total_chunks": len(CHUNK_LOCATIONS),
        "replication_factor": REPLICATION_FACTOR
    })


if __name__ == "__main__":
    app.run(port=5000, debug=False, threaded=True)
