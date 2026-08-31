const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const { reportEvent } = require("../services/idsClient");

const router = express.Router();

// In-memory user store for demo purposes - swap for a real DB (Postgres/Mongo) in production.
const USERS = new Map(); // username -> { passwordHash, role }

// Brute-force mitigation: hard cap on login attempts per IP, on top of IDS anomaly detection.
const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts. Try again later." }
});

router.post("/register", async (req, res) => {
  const { username, password, role } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "username and password are required" });
  }
  if (USERS.has(username)) {
    return res.status(409).json({ error: "User already exists" });
  }
  const passwordHash = await bcrypt.hash(password, 12);
  USERS.set(username, { passwordHash, role: role === "admin" ? "admin" : "user" });
  res.status(201).json({ status: "registered", username });
});

router.post("/login", loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  const ip = req.ip;
  const user = USERS.get(username);

  const valid = user ? await bcrypt.compare(password, user.passwordHash) : false;

  if (!valid) {
    await reportEvent({
      type: "failed_login",
      username,
      ip,
      timestamp: Date.now()
    });
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const token = jwt.sign(
    { username, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "1h" }
  );

  await reportEvent({ type: "successful_login", username, ip, timestamp: Date.now() });
  res.json({ token, role: user.role });
});

module.exports = router;
