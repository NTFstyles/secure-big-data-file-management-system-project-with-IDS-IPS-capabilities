#!/bin/bash
# Demo script: assumes the full stack is already running (see README).
# Demonstrates the IDS/IPS detecting and blocking a brute-force attack,
# then verifies the block is enforced on subsequent legitimate requests.

BASE=http://localhost:4000
IDS=http://localhost:6000

echo "Registering a test user..."
curl -s -X POST $BASE/auth/register -H "Content-Type: application/json" \
  -d '{"username":"victim","password":"CorrectPass123!"}' | python3 -m json.tool

echo ""
echo "Simulating brute-force attack (6 failed login attempts)..."
for i in $(seq 1 6); do
  echo "  attempt $i..."
  curl -s -X POST $BASE/auth/login -H "Content-Type: application/json" \
    -d '{"username":"victim","password":"wrongpass"}' > /dev/null
  sleep 0.3
done

echo ""
echo "Checking IDS blocklist..."
curl -s $IDS/blocklist | python3 -m json.tool

echo ""
echo "Attempting a LEGITIMATE login after the block (should be denied by IPS):"
curl -s -X POST $BASE/auth/login -H "Content-Type: application/json" \
  -d '{"username":"victim","password":"CorrectPass123!"}' | python3 -m json.tool

echo ""
echo "Full alert log:"
curl -s $IDS/alerts | python3 -m json.tool

echo ""
echo "To unblock this IP for further testing:"
echo "  curl -X DELETE $IDS/blocklist/127.0.0.1"
