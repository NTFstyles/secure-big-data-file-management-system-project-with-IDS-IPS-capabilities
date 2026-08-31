// ---------- State ----------
let TOKEN = localStorage.getItem("sbdfms_token") || null;
let USERNAME = localStorage.getItem("sbdfms_username") || null;
let knownAlertTimestamps = new Set();
let pollTimer = null;

// ---------- Helpers ----------
function authHeaders() {
  return TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtTime(ts) {
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString();
}

function shortHash(h) {
  if (!h) return "—";
  return h.slice(0, 10) + "…";
}

// ---------- Auth screen wiring ----------
const authScreen = document.getElementById("auth-screen");
const appScreen = document.getElementById("app-screen");

document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".auth-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const which = tab.dataset.tab;
    document.getElementById("login-form").classList.toggle("hidden", which !== "login");
    document.getElementById("register-form").classList.toggle("hidden", which !== "register");
  });
});

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  const errEl = document.getElementById("login-error");
  errEl.textContent = "";
  try {
    const res = await fetch("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Login failed");
    TOKEN = data.token;
    USERNAME = username;
    localStorage.setItem("sbdfms_token", TOKEN);
    localStorage.setItem("sbdfms_username", USERNAME);
    enterApp();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById("register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("register-username").value.trim();
  const password = document.getElementById("register-password").value;
  const errEl = document.getElementById("register-error");
  errEl.textContent = "";
  try {
    const res = await fetch("/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Registration failed");
    errEl.style.color = "var(--accent-ok)";
    errEl.textContent = "Account created — switch to Log in.";
  } catch (err) {
    errEl.style.color = "var(--accent-crit)";
    errEl.textContent = err.message;
  }
});

document.getElementById("logout-btn").addEventListener("click", () => {
  TOKEN = null;
  USERNAME = null;
  localStorage.removeItem("sbdfms_token");
  localStorage.removeItem("sbdfms_username");
  clearInterval(pollTimer);
  appScreen.classList.add("hidden");
  authScreen.classList.remove("hidden");
});

function enterApp() {
  authScreen.classList.add("hidden");
  appScreen.classList.remove("hidden");
  document.getElementById("whoami").textContent = `${USERNAME}`;
  refreshFiles();
  refreshSecurity();
  pollTimer = setInterval(refreshSecurity, 4000);
}

// ---------- View switching ----------
document.querySelectorAll(".toplink").forEach((link) => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".toplink").forEach((l) => l.classList.remove("active"));
    link.classList.add("active");
    const view = link.dataset.view;
    document.getElementById("view-files").classList.toggle("hidden", view !== "files");
    document.getElementById("view-security").classList.toggle("hidden", view !== "security");
  });
});

// ---------- Files ----------
document.getElementById("upload-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("file-input");
  const statusEl = document.getElementById("upload-status");
  if (!input.files.length) return;

  const fd = new FormData();
  fd.append("file", input.files[0]);
  statusEl.classList.remove("error");
  statusEl.textContent = "Uploading, chunking, encrypting, replicating…";

  try {
    const res = await fetch("/files/upload", { method: "POST", headers: authHeaders(), body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Upload failed");
    statusEl.textContent = `Uploaded — ${data.chunks} chunk(s), replication ×${data.replicationFactor}, checksum ${shortHash(data.checksum)}`;
    input.value = "";
    refreshFiles();
  } catch (err) {
    statusEl.classList.add("error");
    statusEl.textContent = err.message;
  }
});

document.getElementById("refresh-files").addEventListener("click", refreshFiles);

async function refreshFiles() {
  try {
    const res = await fetch("/files", { headers: authHeaders() });
    const data = await res.json();
    const tbody = document.getElementById("files-tbody");
    if (!data.files || data.files.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No files yet — upload one above.</td></tr>`;
      return;
    }
    tbody.innerHTML = data.files
      .map(
        (f, i) => `
      <tr>
        <td>${f.filename}</td>
        <td>${fmtBytes(f.size)}</td>
        <td>${f.chunks.length}</td>
        <td class="mono">${shortHash(f.checksum)}</td>
        <td><button class="download-btn" data-id="${f.file_id || Object.keys(data.files)[i]}">Download</button></td>
      </tr>`
      )
      .join("");

    // Wire download buttons (file_id may come back as key in some list responses)
    tbody.querySelectorAll(".download-btn").forEach((btn, i) => {
      btn.addEventListener("click", () => downloadFile(data.files[i]));
    });
  } catch (err) {
    console.error("refreshFiles failed", err);
  }
}

async function downloadFile(fileMeta) {
  const fileId = fileMeta.file_id;
  const res = await fetch(`/files/${fileId}/download`, { headers: authHeaders() });
  if (!res.ok) {
    alert("Download failed — see console for details.");
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileMeta.filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- Security dashboard ----------
async function refreshSecurity() {
  try {
    const [clusterRes, alertsRes, blocklistRes] = await Promise.all([
      fetch("/cluster/status"),
      fetch("/admin/alerts", { headers: authHeaders() }),
      fetch("/admin/blocklist", { headers: authHeaders() })
    ]);
    const cluster = await clusterRes.json();
    const alertsData = await alertsRes.json();
    const blocklistData = await blocklistRes.json();

    renderTopology(cluster, alertsData.alerts || []);
    renderAlerts(alertsData.alerts || []);
    renderBlocklist(blocklistData.blocklist || {});
  } catch (err) {
    console.error("refreshSecurity failed", err);
  }
}

function renderAlerts(alerts) {
  const feed = document.getElementById("alert-feed");
  if (!alerts.length) {
    feed.innerHTML = `<p class="muted">No alerts yet. The engine is watching.</p>`;
    return;
  }
  const sorted = [...alerts].sort((a, b) => a.timestamp - b.timestamp);
  feed.innerHTML = sorted
    .map((a) => {
      const sev = a.rule === "ml_anomaly" ? "info" : a.action === "block_ip" ? "crit" : "";
      return `<div class="alert-row ${sev}">
        <span class="alert-time">${fmtTime(a.timestamp)}</span>
        <span class="alert-body"><strong>${a.rule}</strong> — ${a.reason} (ip ${a.ip})</span>
      </div>`;
    })
    .join("");

  // Flash the pulse dot if there's a new alert since last poll
  const newest = sorted[sorted.length - 1];
  if (newest && !knownAlertTimestamps.has(newest.timestamp)) {
    knownAlertTimestamps.add(newest.timestamp);
    const dot = document.getElementById("feed-pulse");
    dot.style.background = "var(--accent-crit)";
    setTimeout(() => (dot.style.background = "var(--accent-ok)"), 2500);
  }
}

function renderBlocklist(blocklist) {
  const tbody = document.getElementById("blocklist-tbody");
  const entries = Object.entries(blocklist);
  if (!entries.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No IPs currently blocked.</td></tr>`;
    return;
  }
  tbody.innerHTML = entries
    .map(
      ([ip, info]) => `
    <tr>
      <td class="mono">${ip}</td>
      <td>${info.rule}</td>
      <td>${info.reason}</td>
      <td><button class="unblock-btn" data-ip="${ip}">Unblock</button></td>
    </tr>`
    )
    .join("");

  tbody.querySelectorAll(".unblock-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await fetch(`/admin/blocklist/${encodeURIComponent(btn.dataset.ip)}`, {
        method: "DELETE",
        headers: authHeaders()
      });
      refreshSecurity();
    });
  });
}

// ---------- Topology (signature visual) ----------
function renderTopology(cluster, alerts) {
  const wrap = document.getElementById("topology-wrap");
  const nodes = cluster.datanodes || [];
  const recentAlertIps = new Set(alerts.filter((a) => Date.now() / 1000 - a.timestamp < 5).map((a) => a.ip));
  const flashIds = recentAlertIps.size > 0;

  const dnBoxes = [0, 1, 2]
    .map((i) => {
      const n = nodes[i];
      const alive = n ? n.alive : false;
      const x = 80 + i * 180;
      return `
      <g>
        <line class="topo-line ${flashIds ? "active" : ""}" x1="280" y1="70" x2="${x + 60}" y2="150" />
        <rect class="topo-node-box ${alive ? "alive" : "dead"}" x="${x}" y="150" width="120" height="55" rx="8" />
        <text class="topo-label" x="${x + 12}" y="175">${n ? n.node_id : `dn${i + 1}`}</text>
        <text class="topo-sublabel" x="${x + 12}" y="192">${alive ? "alive" : "unreachable"}</text>
      </g>`;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 640 220" xmlns="http://www.w3.org/2000/svg">
      <line class="topo-line" x1="280" y1="35" x2="280" y2="70" />
      <rect class="topo-node-box alive" x="220" y="0" width="120" height="35" rx="8" />
      <text class="topo-label" x="232" y="22">API + IPS</text>

      <rect class="topo-node-box alive" x="220" y="70" width="120" height="45" rx="8" />
      <text class="topo-label" x="232" y="94">NameNode</text>
      <text class="topo-sublabel" x="232" y="108">replication ×${cluster.replication_factor || "—"}</text>

      <line class="topo-line ${flashIds ? "active" : ""}" x1="340" y1="20" x2="470" y2="20" />
      <rect class="topo-node-box ${flashIds ? "flash" : "alive"}" x="470" y="0" width="130" height="35" rx="8" />
      <text class="topo-label" x="482" y="22">IDS/IPS Engine</text>

      ${dnBoxes}
    </svg>
    <p class="muted" style="margin-top:0.6rem;">${cluster.total_files ?? 0} file(s) · ${cluster.total_chunks ?? 0} chunk(s) stored across ${nodes.filter((n) => n.alive).length}/${nodes.length || 3} live nodes</p>
  `;
}

// ---------- Boot ----------
if (TOKEN) {
  enterApp();
}
