const { isBlocked, reportEvent } = require("../services/idsClient");

/**
 * Runs on every request. This is the "IPS" enforcement point: if the
 * Python IDS engine has flagged this IP, the request is dropped here
 * before it ever reaches business logic.
 */
async function ipsGuard(req, res, next) {
  const ip = req.ip || req.connection.remoteAddress;
  const blocked = await isBlocked(ip);

  if (blocked) {
    await reportEvent({
      type: "blocked_request_attempt",
      ip,
      path: req.path,
      method: req.method,
      timestamp: Date.now()
    });
    return res.status(403).json({ error: "Access denied - your IP has been blocked due to suspicious activity" });
  }

  // Lightweight inline signature checks for obvious attack strings.
  // The deeper analysis (rate anomalies, ML scoring) happens async in the IDS engine.
  const suspiciousPatterns = [
    /(\.\.\/)|(\.\.\\)/,                 // path traversal
    /(\bUNION\b.*\bSELECT\b)/i,          // SQLi
    /(<script.*?>)/i,                    // XSS
    /(\bDROP\b\s+\bTABLE\b)/i            // SQLi
  ];
  const target = `${req.path} ${JSON.stringify(req.query)} ${JSON.stringify(req.body || {})}`;
  const matched = suspiciousPatterns.find((p) => p.test(target));

  if (matched) {
    await reportEvent({
      type: "signature_match",
      signature: matched.toString(),
      ip,
      path: req.path,
      method: req.method,
      timestamp: Date.now()
    });
    return res.status(400).json({ error: "Request rejected by security filter" });
  }

  // Report normal traffic too - the IDS needs a baseline to detect anomalies against.
  reportEvent({
    type: "request",
    ip,
    path: req.path,
    method: req.method,
    user: req.user ? req.user.username : null,
    timestamp: Date.now()
  });

  next();
}

module.exports = ipsGuard;
