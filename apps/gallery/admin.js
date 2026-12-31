// renderkitfram gallery — Instabox Keys admin panel.
// Talks to the gateway's admin REST API (/v1/admin/instabox-keys) with the gateway admin token. The token is
// kept in sessionStorage only (it disappears when the tab closes); keys are shown masked and never returned
// by the gateway; every dynamic string is escaped before it reaches the DOM.
(function () {
  const DEFAULT_GATEWAY = "https://renderkitfram-gateway.renderkitfram.workers.dev";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const root = document.getElementById("admin-root");
  if (!root) return;

  const state = {
    gateway: localStorage.getItem("rkf.admin.gateway") || DEFAULT_GATEWAY,
    token: sessionStorage.getItem("rkf.admin.token") || "",
    busy: false,
    message: null // { kind: "ok" | "warn" | "error", text }
  };
  const adminUrl = (path) => `${state.gateway.replace(/\/+$/, "")}${path}`;
  /** The admin token is only ever sent to a known gateway: the official Worker host, any *.workers.dev /
   *  *.cloudflareworkers.com deployment, or localhost for development. A value remembered from another page of this
   *  shared origin (every GitHub Pages site of the account shares it) can therefore not exfiltrate the token. */
  const trustedGateway = (raw) => {
    let u;
    try { u = new URL(String(raw || "").trim()); } catch { return null; }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && ["http:", "https:"].includes(u.protocol);
    const remote = u.protocol === "https:" && (u.hostname.endsWith(".workers.dev") || u.hostname.endsWith(".cloudflareworkers.com") || u.hostname.endsWith(".workers.cloudflare.com"));
    return local || remote ? u.origin : null;
  };

  async function api(path, init = {}) {
    let res;
    try {
      const base = trustedGateway(state.gateway);
      if (!base) throw new Error("That gateway URL is not allowed: use the official renderkitfram gateway, a *.workers.dev deployment, or http://localhost for development.");
      res = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${state.token}`, "Content-Type": "application/json", ...(init.headers || {}) } });
    } catch (err) {
      throw new Error(`Cannot reach the gateway (${err.message}). Is the gateway URL right?`);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!res.ok) {
      const e = data && data.error ? data.error : {};
      throw new Error(e.message || data?.message || `HTTP ${res.status}`);
    }
    return data;
  }

  const STATUS_LABEL = { ok: "Healthy", pending: "Checking…", card_blocked: "Card required", invalid: "Rejected", payment_blocked: "Billing", error: "Error", unavailable: "Unavailable" };
  const STATUS_CLASS = { ok: "ok", pending: "pending", card_blocked: "warn", invalid: "bad", payment_blocked: "bad", error: "bad", unavailable: "warn" };
  const relTime = (iso) => { if (!iso) return "never"; const s = (Date.now() - Date.parse(iso)) / 1000; if (!Number.isFinite(s)) return iso; if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return new Date(iso).toLocaleString(); };

  // ---- rendering -----------------------------------------------------------------------
  function renderKeys(data) {
    const keys = data.keys || [];
    const sum = data.summary || {};
    const rows = keys.map((k, i) => {
      const st = k.enabled ? k.status : "disabled";
      const readonly = k.keyId === "env";
      return `<tr data-key="${esc(k.keyId)}">
        <td><strong>${esc(k.label)}</strong><div class="mono muted">${esc(k.keyPrefix)}</div><div class="muted tiny">${k.source === "worker-secret" ? "Worker secret INSTABOX_API_KEY" : "added through this panel"}</div></td>
        <td>${esc(k.orgId || "—")}${k.orgs && k.orgs.length > 1 ? `<div class="muted tiny">+${k.orgs.length - 1} more workspace${k.orgs.length - 1 === 1 ? "" : "s"}</div>` : ""}</td>
        <td>${esc(k.tier || "—")}${k.cardRequired ? `<div class="muted tiny">card required</div>` : ""}</td>
        <td class="mono">${esc(k.machineCount ?? 0)} / ${esc(k.maxMachines ?? "?")}<div class="muted tiny">${esc(k.runningCount ?? 0)} running</div></td>
        <td><span class="status ${esc(k.enabled ? STATUS_CLASS[k.status] || "" : "off")}">${esc(k.enabled ? STATUS_LABEL[k.status] || esc(k.status) : "Disabled")}</span>
            ${k.lastError || k.statusMessage ? `<div class="muted tiny wrap" title="${esc(k.lastError || k.statusMessage)}">${esc((k.lastError || k.statusMessage || "").slice(0, 110))}</div>` : ""}</td>
        <td class="muted tiny">checked ${esc(relTime(k.lastCheckedAt))}<br>used ${esc(relTime(k.lastUsedAt))}</td>
        <td>${readonly ? '<span class="muted tiny">read-only</span>' : `<div class="actions">
          <button type="button" data-act="toggle" title="${k.enabled ? "Disable" : "Enable"}">${k.enabled ? "Disable" : "Enable"}</button>
          <button type="button" data-act="up" title="Higher priority">↑${esc(k.priority)}</button>
          <button type="button" data-act="down" title="Lower priority">↓</button>
          <button type="button" class="danger" data-act="remove">Remove</button></div>`}
        </td></tr>`;
    }).join("");
    const cardLink = sum.cardBlocked > 0 ? ' · <a href="https://dashboard.instabox.sh/card" target="_blank" rel="noopener">add a verification card</a>' : "";
    const keysLink = sum.invalid > 0 ? ' · <a href="https://dashboard.instabox.sh/api-keys" target="_blank" rel="noopener">create a fresh key</a>' : "";
    root.innerHTML = `
      <div class="admin-panel" id="admin-panel">
        <div class="admin-grid">
          <div class="admin-col">
            <div class="field"><label for="admin-gateway">Gateway URL</label><input id="admin-gateway" type="url" spellcheck="false" value="${esc(state.gateway)}" placeholder="${DEFAULT_GATEWAY}"></div>
            <div class="field"><label for="admin-token">Admin token <span class="muted">(rkf_admin_… — the gateway's AGENT_TOKEN; kept only in this tab)</span></label>
              <input id="admin-token" type="password" spellcheck="false" autocomplete="off" placeholder="${state.token ? "•••••••• (connected)" : "Bearer token"}"></div>
            <div class="row"><button type="button" id="admin-connect" class="primary">${state.token ? "Reconnect" : "Connect"}</button>
              ${state.token ? '<button type="button" id="admin-disconnect">Disconnect</button>' : ""}</div>
            ${state.token ? `
            <form id="admin-add" autocomplete="off">
              <h3>Add an Instabox API key</h3>
              <p class="muted">Create keys at <a href="https://dashboard.instabox.sh/api-keys" target="_blank" rel="noopener">dashboard.instabox.sh/api-keys</a> with scopes <code>machines:read</code>, <code>machines:write</code>, <code>machines:exec</code>, <code>machines:delete</code>, <code>images:read</code>, <code>images:write</code>, <code>images:delete</code>. Each key is validated against Instabox, stored encrypted on the gateway, and used with the others — a revoked key is disabled automatically, a card-blocked workspace is skipped for new sandboxes.</p>
              <div class="field"><label for="admin-label">Label</label><input id="admin-label" maxlength="60" placeholder="e.g. studio-1" required></div>
              <div class="field"><label for="admin-key">API key</label><input id="admin-key" type="password" class="mono" spellcheck="false" autocomplete="off" placeholder="ibk_…" required></div>
              <button type="submit" class="primary" ${state.busy ? "disabled" : ""}>Validate &amp; add</button>
            </form>` : ""}
          </div>
          <div class="admin-col wide">
            <div class="summary">
              <div class="stat"><strong>${esc(sum.total ?? 0)}</strong><span>keys</span></div>
              <div class="stat"><strong class="ok">${esc(sum.ok ?? 0)}</strong><span>healthy</span></div>
              <div class="stat"><strong class="warn">${esc(sum.cardBlocked ?? 0)}</strong><span>card required</span></div>
              <div class="stat"><strong class="bad">${esc((sum.invalid ?? 0) + (sum.paymentBlocked ?? 0))}</strong><span>rejected</span></div>
              <div class="stat"><strong>${esc(sum.runningCount ?? 0)}<small>/${esc(sum.maxMachines ?? "?")}</small></strong><span>machines</span></div>
            </div>
            <p class="muted">${esc(data.message || "")}${cardLink}${keysLink}</p>
            <div class="table-wrap"><table class="admin-table">
              <thead><tr><th>Key</th><th>Workspace</th><th>Plan</th><th>Machines</th><th>Status</th><th>Checked</th><th>Actions</th></tr></thead>
              <tbody>${rows || '<tr><td colspan="7" class="muted">No Instabox keys configured yet — add the first one on the left.</td></tr>'}</tbody>
            </table></div>
            <div class="row"><button type="button" id="admin-recheck">Re-check all keys now</button><button type="button" id="admin-refresh">Refresh</button></div>
          </div>
        </div>
        <div id="admin-msg" class="msg ${state.message ? state.message.kind : ""}">${state.message ? esc(state.message.text) : ""}</div>
      </div>`;
    wire(data);
  }

  function renderDisconnected(message) {
    root.innerHTML = `
      <div class="admin-panel" id="admin-panel">
        <div class="admin-col narrow">
          <p class="muted">Manage the Instabox API keys the gateway renders with. Connect with the gateway admin token (its <code>AGENT_TOKEN</code> secret) — it stays in this tab's session storage only and is never written to disk.</p>
          <div class="field"><label for="admin-gateway">Gateway URL</label><input id="admin-gateway" type="url" spellcheck="false" value="${esc(state.gateway)}" placeholder="${DEFAULT_GATEWAY}"></div>
          <div class="field"><label for="admin-token">Admin token</label><input id="admin-token" type="password" spellcheck="false" autocomplete="off" placeholder="rkf_admin_…"></div>
          <div class="row"><button type="button" id="admin-connect" class="primary">Connect</button></div>
        </div>
      </div>`;
    if (message) { const m = document.createElement("div"); m.className = `msg ${message.kind}`; m.textContent = message.text; root.appendChild(m); }
    wire(null);
  }

  function flash(kind, text, data) {
    state.message = { kind, text };
    if (data) renderKeys(data);
    else if (root.querySelector("#admin-msg")) { const m = root.querySelector("#admin-msg"); m.className = `msg ${kind}`; m.textContent = text; }
    if (state.message) setTimeout(() => { state.message = null; const m = root.querySelector("#admin-msg"); if (m) { m.className = "msg"; m.textContent = ""; } }, 8000);
  }

  function wire(data) {
    const q = (sel) => root.querySelector(sel);
    const gatewayInput = q("#admin-gateway");
    if (gatewayInput) gatewayInput.addEventListener("change", () => { state.gateway = gatewayInput.value.trim() || DEFAULT_GATEWAY; localStorage.setItem("rkf.admin.gateway", state.gateway); });
    const connect = q("#admin-connect");
    if (connect) connect.addEventListener("click", async () => {
      const tokenInput = q("#admin-token");
      const token = (tokenInput?.value || "").trim().replace(/^bearer\s+/i, "");
      if (!token) return flash("error", "Enter the gateway admin token first.");
      state.gateway = (gatewayInput?.value || state.gateway).trim().replace(/\/+$/, "") || DEFAULT_GATEWAY;
      localStorage.setItem("rkf.admin.gateway", state.gateway);
      connect.disabled = true; connect.textContent = "Connecting…";
      try {
        await api("/v1/admin/health");
        state.token = token; sessionStorage.setItem("rkf.admin.token", token);
        await load();
      } catch (err) { flash("error", `Connection failed: ${err.message}`); }
      finally { if (connect) { connect.disabled = false; } }
    });
    const disconnect = q("#admin-disconnect");
    if (disconnect) disconnect.addEventListener("click", () => { state.token = ""; sessionStorage.removeItem("rkf.admin.token"); renderDisconnected(); });
    if (!state.token) return;

    const refreshBtn = q("#admin-refresh");
    if (refreshBtn) refreshBtn.addEventListener("click", () => load());
    const recheck = q("#admin-recheck");
    if (recheck) recheck.addEventListener("click", async () => {
      recheck.disabled = true; recheck.textContent = "Checking…";
      try { const d = await api("/v1/admin/instabox-keys/check", { method: "POST" }); flash(d.summary.invalid + d.summary.paymentBlocked > 0 ? "warn" : "ok", `Re-checked ${d.checked} key(s).`, d); }
      catch (err) { flash("error", err.message); }
      finally { if (recheck) { recheck.disabled = false; recheck.textContent = "Re-check all keys now"; } }
    });
    const add = q("#admin-add");
    if (add) add.addEventListener("submit", async (e) => {
      e.preventDefault();
      const label = (q("#admin-label")?.value || "").trim();
      const keyInput = q("#admin-key");
      const apiKey = (keyInput?.value || "").trim();
      if (!label || !apiKey) return;
      const btn = add.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Validating…";
      try {
        const d = await api("/v1/admin/instabox-keys", { method: "POST", body: JSON.stringify({ label, apiKey }) });
        flash(d.warning ? "warn" : "ok", d.warning ? `Added "${label}" — ${d.warning}` : `Added "${label}". Instabox validated the key (${d.instabox?.tier || "plan"}${d.instabox?.orgId ? `, workspace ${d.instabox.orgId}` : ""}).`, { keys: [d.key, ...(data?.keys || []).filter((k) => k.keyId !== d.key.keyId)], summary: d.summary || data?.summary, message: data?.message });
        keyInput.value = ""; q("#admin-label").value = "";
        await load();
      } catch (err) { flash("error", `Not added: ${err.message}`); }
      finally { btn.disabled = false; btn.textContent = "Validate & add"; }
    });
    for (const btn of root.querySelectorAll("button[data-act]")) {
      btn.addEventListener("click", async () => {
        const keyId = btn.closest("tr")?.dataset.key;
        const act = btn.dataset.act;
        if (!keyId) return;
        if (act === "remove" && !confirm("Remove this Instabox key from the gateway? The sandbox it reaches in Instabox is untouched.")) return;
        btn.disabled = true;
        try {
          if (act === "toggle") { const k = data.keys.find((x) => x.keyId === keyId); await api(`/v1/admin/instabox-keys/${encodeURIComponent(keyId)}`, { method: "PATCH", body: JSON.stringify({ enabled: !k.enabled }) }); flash("ok", `Key "${data.keys.find((x) => x.keyId === keyId)?.label}" ${k.enabled ? "disabled" : "enabled"}.`); }
          else if (act === "up" || act === "down") { const k = data.keys.find((x) => x.keyId === keyId); await api(`/v1/admin/instabox-keys/${encodeURIComponent(keyId)}`, { method: "PATCH", body: JSON.stringify({ priority: (k.priority || 0) + (act === "up" ? 1 : -1) }) }); }
          else if (act === "remove") { await api(`/v1/admin/instabox-keys/${encodeURIComponent(keyId)}`, { method: "DELETE" }); flash("ok", "Key removed."); }
          await load();
        } catch (err) { flash("error", err.message); btn.disabled = false; }
      });
    }
  }

  async function load() {
    try {
      const [keys, health] = await Promise.all([api("/v1/admin/instabox-keys"), api("/v1/admin/health").catch(() => null)]);
      renderKeys({ ...keys, message: health?.instabox?.message || keys.message });
      if (state.message) { const m = root.querySelector("#admin-msg"); if (m) { m.className = `msg ${state.message.kind}`; m.textContent = state.message.text; } }
    } catch (err) {
      if (/AUTH_REQUIRED|Unknown API key|Missing API key/i.test(err.message)) { state.token = ""; sessionStorage.removeItem("rkf.admin.token"); renderDisconnected({ kind: "error", text: `Authentication failed: ${err.message}` }); return; }
      flash("error", err.message);
    }
  }

  if (state.token) load(); else renderDisconnected();
})();
