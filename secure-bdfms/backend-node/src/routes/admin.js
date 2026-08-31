const express = require("express");
const axios = require("axios");
const { authenticate } = require("../middleware/auth");

const router = express.Router();
const IDS_ENGINE_URL = process.env.IDS_ENGINE_URL || "http://localhost:6000";

router.use(authenticate);

router.get("/alerts", async (req, res) => {
  try {
    const r = await axios.get(`${IDS_ENGINE_URL}/alerts`, { params: { limit: 50 } });
    res.json(r.data);
  } catch (err) {
    res.status(502).json({ error: "IDS engine unreachable", detail: err.message });
  }
});

router.get("/blocklist", async (req, res) => {
  try {
    const r = await axios.get(`${IDS_ENGINE_URL}/blocklist`);
    res.json(r.data);
  } catch (err) {
    res.status(502).json({ error: "IDS engine unreachable", detail: err.message });
  }
});

router.delete("/blocklist/:ip", async (req, res) => {
  try {
    const r = await axios.delete(`${IDS_ENGINE_URL}/blocklist/${encodeURIComponent(req.params.ip)}`);
    res.json(r.data);
  } catch (err) {
    res.status(502).json({ error: "IDS engine unreachable", detail: err.message });
  }
});

router.get("/quarantine", async (req, res) => {
  try {
    const r = await axios.get(`${IDS_ENGINE_URL}/quarantine`);
    res.json(r.data);
  } catch (err) {
    res.status(502).json({ error: "IDS engine unreachable", detail: err.message });
  }
});

module.exports = router;
