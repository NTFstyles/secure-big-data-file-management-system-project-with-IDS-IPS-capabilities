const axios = require("axios");

const IDS_ENGINE_URL = process.env.IDS_ENGINE_URL || "http://localhost:6000";

/** Fire-and-forget event reporting - must never block or crash the API. */
async function reportEvent(event) {
  try {
    await axios.post(`${IDS_ENGINE_URL}/event`, event, { timeout: 1500 });
  } catch (err) {
    console.error("[IDS reporting failed]", err.message);
  }
}

/** Checked on every request via middleware - IPS decisions live here. */
async function isBlocked(ip) {
  try {
    const res = await axios.get(`${IDS_ENGINE_URL}/blocklist/check`, {
      params: { ip },
      timeout: 1000
    });
    return res.data.blocked === true;
  } catch (err) {
    // Fail-open on IDS unavailability so the file system stays usable,
    // but log loudly - in production you may prefer fail-closed here.
    console.error("[IDS check failed - failing open]", err.message);
    return false;
  }
}

module.exports = { reportEvent, isBlocked };
