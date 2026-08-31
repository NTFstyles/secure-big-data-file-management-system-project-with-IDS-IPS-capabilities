require("dotenv").config();
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");

const authRoutes = require("./routes/auth");
const fileRoutes = require("./routes/files");
const adminRoutes = require("./routes/admin");
const ipsGuard = require("./middleware/ipsGuard");
const namenode = require("./services/namenodeClient");

const app = express();
app.set("trust proxy", true); // needed for correct req.ip behind a reverse proxy

app.use(
  helmet({
    // Relaxed slightly so the dashboard's inline <script>/<style> in index.html can run;
    // in a production deployment this would be tightened with nonces instead.
    contentSecurityPolicy: false
  })
);
app.use(cors());
app.use(express.json({ limit: "10mb" }));

// Serve the dashboard (public/index.html, style.css, app.js) as static files.
app.use(express.static(path.join(__dirname, "..", "public")));

// Every single request passes through the IPS guard first.
app.use(ipsGuard);

app.use("/auth", authRoutes);
app.use("/files", fileRoutes);
app.use("/admin", adminRoutes);

app.get("/cluster/status", async (req, res) => {
  try {
    const status = await namenode.clusterStatus();
    res.json(status);
  } catch (err) {
    res.status(502).json({ error: "NameNode unreachable", detail: err.message });
  }
});

app.get("/health", (req, res) => res.json({ status: "ok" }));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`SecureBDFMS API running on port ${PORT}`);
});
