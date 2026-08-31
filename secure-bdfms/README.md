# SecureBDFMS
### Design and Implementation of a Secure Big Data File Management System with IDS/IPS Capabilities

A working prototype of a distributed, encrypted file management system (inspired by HDFS)
with an integrated Intrusion Detection & Prevention system that monitors, detects, and
actively blocks malicious activity in real time.

## Architecture

```
                         ┌─────────────────────────┐
                         │   Client / Frontend      │
                         └────────────┬─────────────┘
                                      │ HTTPS + JWT
                         ┌────────────▼─────────────┐
                         │  File Management API      │  Node.js / Express
                         │  - Auth (JWT + bcrypt)     │
                         │  - Chunking + AES-256-GCM  │
                         │  - IPS enforcement guard   │◄──────┐
                         └──────┬──────────────┬──────┘       │ block/allow
                                │              │               │ decisions
                    plan/commit │              │ events        │
                                ▼              ▼               │
                  ┌─────────────────┐   ┌─────────────────────┴───┐
                  │    NameNode      │   │   IDS/IPS Engine         │
                  │  (metadata,      │   │  - Signature rules       │  Python / Flask
                  │  chunk placement,│   │  - Isolation Forest       │
                  │  replication)    │   │    anomaly detection      │
                  └────────┬─────────┘   │  - Blocklist + alerts     │
                           │             └───────────────────────────┘
             ┌─────────────┼─────────────┐
             ▼             ▼             ▼
        ┌────────┐   ┌────────┐   ┌────────┐
        │DataNode1│   │DataNode2│   │DataNode3│   Python / Flask
        │(chunks) │   │(chunks) │   │(chunks) │   (encrypted blocks on disk)
        └────────┘   └────────┘   └────────┘
```

## Key features implemented

**Big Data / Storage layer**
- Files are split into fixed-size blocks (configurable, default 1MB — real HDFS uses 128–256MB)
- Each block is replicated across multiple DataNodes (default factor: 2)
- NameNode tracks metadata, chunk placement, and DataNode liveness via heartbeats
- Downloads fall back to the next live replica if one DataNode is unreachable (fault tolerance)

**Security**
- AES-256-GCM encryption of every chunk before it leaves the API layer (encryption at rest)
- SHA-256 checksums verified on every download (tamper/corruption detection)
- JWT-based authentication, bcrypt password hashing, role-based access control
- Rate limiting on login endpoint

**IDS/IPS**
- Signature-based detection: brute-force login, request floods, SQLi/XSS/path-traversal patterns
- Anomaly-based detection: Isolation Forest model scoring per-IP behavioral features
- Active prevention (IPS): flagged IPs are blocked at the API's enforcement middleware,
  not just logged
- Alerting: full event/alert log queryable via `/alerts`

## Running it

**Easiest way — one command:**

```bash
python start_all.py
```

This installs any missing dependencies automatically, starts all 6 services (NameNode,
3 DataNodes, IDS/IPS engine, and the API), waits for each to report healthy, then prints
`ALL SERVICES RUNNING`. Open **http://localhost:4000** for the dashboard. Press Ctrl+C in
that same terminal to shut everything down cleanly — no need to track down and close six
separate windows. Per-service logs are written to `logs/` if you need to debug one piece.

**Manual way (if you want to see/control each piece individually):**

Requires Node.js 18+, Python 3.10+.

```bash
# 1. Storage layer
cd storage-python
pip install -r requirements.txt --break-system-packages
python namenode.py &
python datanode.py dn1 5001 &
python datanode.py dn2 5002 &
python datanode.py dn3 5003 &

# 2. IDS/IPS engine
cd ../ids-ips-python
pip install -r requirements.txt --break-system-packages
python ids_engine.py &

# 3. File Management API
cd ../backend-node
npm install
cp .env.example .env   # edit ENCRYPTION_MASTER_KEY / JWT_SECRET for production use
node src/server.js
```

Then open **http://localhost:4000** in your browser for the web dashboard — register/log in,
upload and download files, and watch the Security tab's live cluster topology and alert feed
update in real time (polls every 4 seconds). Run `scripts/simulate_attacks.sh` in another
terminal while the dashboard is open to watch a brute-force attack get detected and blocked
live on screen.

Or drive it entirely from the command line if you prefer:
```bash
curl -X POST localhost:4000/auth/register -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"P@ssw0rd123"}'

curl -X POST localhost:4000/auth/login -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"P@ssw0rd123"}'
# -> copy the returned token

curl -X POST localhost:4000/files/upload -H "Authorization: Bearer <token>" \
  -F "file=@/path/to/file"

curl -o downloaded.file -H "Authorization: Bearer <token>" \
  localhost:4000/files/<fileId>/download
```

Run `scripts/simulate_attacks.sh` for a scripted demo of the IDS/IPS catching a
brute-force attack and blocking the offending IP — useful for a live demo or
for generating results/screenshots for the project report.

## What's simulated vs. production-grade

This is an academic/portfolio prototype, not a production deployment. Being explicit
about this is worth including in your report's limitations section:
- The "cluster" runs as multiple processes on one machine rather than real distributed
  nodes — the chunking/replication/fault-tolerance *logic* is real, the network topology
  is simulated for a single-machine demo.
- The Isolation Forest self-baselines against the current traffic window rather than a
  long-collected known-good baseline — good for demonstrating the technique, but a real
  deployment would train offline on historical clean traffic first.
- In-memory user/metadata stores should be swapped for a persistent DB (Postgres/etc.)
  for anything beyond a demo.

## Project structure

```
secure-bdfms/
├── backend-node/          # File Management API (Node.js/Express)
├── storage-python/        # NameNode + DataNode (distributed storage simulation)
├── ids-ips-python/        # IDS/IPS engine (rules + ML anomaly detection)
├── scripts/                # Demo/attack-simulation scripts
└── docs/                   # Project report
```
