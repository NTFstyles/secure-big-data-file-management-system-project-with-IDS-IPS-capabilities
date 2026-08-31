"""
IDS/IPS Engine
----------------
Receives security-relevant events from the Node.js File Management API
and applies two layers of detection:

  1. Signature/rule-based detection (fast, deterministic):
     - brute-force login attempts
     - request floods (basic DoS pattern)
     - repeated injection/path-traversal signature hits
     These are threshold-and-window rules loaded from rules.json.

  2. Anomaly-based detection (statistical/ML):
     - An Isolation Forest is periodically trained on recent per-IP
       behavioral features (request rate, unique paths touched, failed
       login ratio) and flags outliers that don't match learned rules
       but still look abnormal.

When either layer flags an IP, it is pushed onto the IPS blocklist,
which the Node.js API checks on every incoming request (fail-closed
enforcement at the edge).

Run: python ids_engine.py   (listens on :6000)
"""

import json
import time
import threading
from collections import defaultdict, deque
from flask import Flask, request, jsonify

import numpy as np
from sklearn.ensemble import IsolationForest

app = Flask(__name__)

with open("rules.json") as f:
    RULES = json.load(f)

_lock = threading.Lock()

# Rolling event history per IP: deque of (timestamp, event_type)
EVENT_HISTORY = defaultdict(lambda: deque(maxlen=2000))

# Full alert log for the dashboard
ALERTS = deque(maxlen=5000)

# IPS blocklist: ip -> {reason, blocked_at, rule}
BLOCKLIST = {}

# Quarantined files flagged by integrity/anomaly checks
QUARANTINE = []


def now():
    return time.time()


def log_alert(ip, rule, reason, action):
    alert = {
        "ip": ip,
        "rule": rule,
        "reason": reason,
        "action": action,
        "timestamp": now()
    }
    ALERTS.append(alert)
    print(f"[ALERT] {alert}")
    return alert


def block_ip(ip, rule, reason):
    with _lock:
        BLOCKLIST[ip] = {"reason": reason, "rule": rule, "blocked_at": now()}
    log_alert(ip, rule, reason, "block_ip")


def count_recent(ip, event_types, window_seconds):
    cutoff = now() - window_seconds
    with _lock:
        history = EVENT_HISTORY[ip]
        return sum(1 for ts, etype in history if ts >= cutoff and etype in event_types)


def apply_signature_rules(ip, event_type):
    """Check the rolling history against every threshold rule."""
    if event_type == "failed_login":
        rule = RULES["brute_force"]
        c = count_recent(ip, {"failed_login"}, rule["window_seconds"])
        if c >= rule["threshold"]:
            block_ip(ip, "brute_force", f"{c} failed logins in {rule['window_seconds']}s")
            return

    if event_type in ("request", "signature_match"):
        rule = RULES["request_flood"]
        c = count_recent(ip, {"request", "signature_match"}, rule["window_seconds"])
        if c >= rule["threshold"]:
            block_ip(ip, "request_flood", f"{c} requests in {rule['window_seconds']}s")
            return

    if event_type == "signature_match":
        rule = RULES["signature_match_repeat"]
        c = count_recent(ip, {"signature_match"}, rule["window_seconds"])
        if c >= rule["threshold"]:
            block_ip(ip, "signature_match_repeat", f"{c} attack-pattern hits in {rule['window_seconds']}s")
            return


def extract_features(ip):
    """Behavioral feature vector for anomaly detection, per IP, last 5 min."""
    window = 300
    cutoff = now() - window
    with _lock:
        recent = [(ts, et) for ts, et in EVENT_HISTORY[ip] if ts >= cutoff]

    request_count = sum(1 for _, et in recent if et in ("request", "signature_match"))
    failed_logins = sum(1 for _, et in recent if et == "failed_login")
    signature_hits = sum(1 for _, et in recent if et == "signature_match")
    total = max(len(recent), 1)
    failed_ratio = failed_logins / total

    return [request_count, failed_logins, signature_hits, failed_ratio]


def run_anomaly_detection():
    """
    Periodically scores every active IP's behavior with an Isolation
    Forest trained on the current population. In a real deployment this
    would train on a long historical baseline of *known-good* traffic;
    here it self-baselines against the current window, which is enough
    to demonstrate the technique and catch outliers relative to peers.
    """
    while True:
        time.sleep(20)
        with _lock:
            ips = list(EVENT_HISTORY.keys())
        if len(ips) < 5:
            continue  # not enough population to model meaningfully

        features = np.array([extract_features(ip) for ip in ips])
        try:
            model = IsolationForest(contamination=0.1, random_state=42)
            preds = model.fit_predict(features)
        except Exception as e:
            print(f"[anomaly detector] skipped: {e}")
            continue

        for ip, pred, feat in zip(ips, preds, features):
            if pred == -1 and ip not in BLOCKLIST:
                block_ip(
                    ip, "ml_anomaly",
                    f"Isolation Forest flagged outlier behavior: features={feat.tolist()}"
                )


@app.route("/event", methods=["POST"])
def receive_event():
    data = request.json
    ip = data.get("ip", "unknown")
    event_type = data.get("type", "unknown")

    with _lock:
        EVENT_HISTORY[ip].append((now(), event_type))

    if event_type == "integrity_violation":
        QUARANTINE.append(data)
        log_alert(ip, "integrity_violation", "File checksum mismatch on download", "quarantine_flag")

    apply_signature_rules(ip, event_type)
    return jsonify({"status": "received"})


@app.route("/blocklist/check", methods=["GET"])
def check_blocklist():
    ip = request.args.get("ip")
    with _lock:
        blocked = ip in BLOCKLIST
    return jsonify({"ip": ip, "blocked": blocked})


@app.route("/blocklist", methods=["GET"])
def get_blocklist():
    with _lock:
        return jsonify({"blocklist": BLOCKLIST})


@app.route("/blocklist/<ip>", methods=["DELETE"])
def unblock_ip(ip):
    with _lock:
        BLOCKLIST.pop(ip, None)
    return jsonify({"status": "unblocked", "ip": ip})


@app.route("/alerts", methods=["GET"])
def get_alerts():
    limit = int(request.args.get("limit", 100))
    return jsonify({"alerts": list(ALERTS)[-limit:]})


@app.route("/quarantine", methods=["GET"])
def get_quarantine():
    return jsonify({"quarantine": QUARANTINE})


if __name__ == "__main__":
    threading.Thread(target=run_anomaly_detection, daemon=True).start()
    app.run(port=6000, debug=False, threaded=True)
