// Light or dark theme, remembered on this computer.
{
  const apply = (t) => {
    document.documentElement.dataset.theme = t;
    const b = document.getElementById("themeBtn");
    if (b) { b.textContent = t === "light" ? "🌙 Dark" : "☀️ Light"; b.setAttribute("aria-label", t === "light" ? "Switch to dark theme" : "Switch to light theme"); }
  };
  let saved = "dark"; try { saved = localStorage.getItem("goldook.adminTheme") || "dark"; } catch { /* storage blocked */ }
  apply(saved);
  document.getElementById("themeBtn")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    apply(next); try { localStorage.setItem("goldook.adminTheme", next); } catch { /* storage blocked */ }
  });
}

// Refuse to run inside a frame (clickjacking): hide the page and break out.
if (window.top !== window.self) { document.documentElement.style.display = "none"; try { window.top.location = window.location.href; } catch (e) {} }

const SUPABASE_URL = "https://lzupbmnpxgdpyrrxaejl.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx6dXBibW5weGdkcHlycnhhZWpsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUzMjYzNTUsImV4cCI6MjExMDkwMjM1NX0.N6bCc-A_V9vi59KCp6VThaFMYPwHpqbyKXbIMCEGCFs";
const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
});

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
const num = (n, d = 0) => (Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: d });
const fmtDay = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";

let users = [], leads = [], daily = [], overview = null, days = 30, kpis = null, monthly = [], npsRows = [], finMonth = null;
let sortKey = "tier";
const TIERS = ["No holdings yet", "Under ₹1 lakh", "₹1 – 5 lakh", "₹5 – 25 lakh", "₹25 lakh – 1 crore", "₹1 crore+"];
let seen = null, started = false; // { users, leads } counts from the previous check, for alerts

// ---------- Sign-in gate ----------
async function start() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) return showSignIn();
  $("who").textContent = session.user.email || session.user.phone || "";
  $("outBtn").hidden = false;
  const { data: ok, error } = await db.rpc("is_admin");
  if (error || !ok) {
    // An admin who hasn't entered their authenticator code yet: ask for it (or set it up).
    const { data: needsCode } = await db.rpc("admin_needs_mfa");
    if (needsCode) return showSecondStep();
    $("gate").innerHTML = `<p>This account (${esc(session.user.email || "")}) isn't an admin.</p><button class="btn" data-signout>Use another account</button>`;
    return;
  }
  if (started) return; started = true;
  $("gate").hidden = true; $("main").hidden = false;
  if ("Notification" in window && Notification.permission === "default") $("notifyBtn").hidden = false;
  await loadAll();
  setInterval(() => loadAll(true), 60_000);
}
// ---------- Two-step sign-in (authenticator app) ----------
// Admin data needs a 6-digit code from an authenticator app as well as the Google sign-in.
// The QR picture arrives as an SVG data address; re-encode it so characters such as # or " can't cut it short.
const qrSrc = (q) => {
  if (!q || !q.startsWith("data:")) return q || "";
  let svg = q.slice(q.indexOf(",") + 1);
  try { svg = decodeURIComponent(svg); } catch { /* not encoded */ }
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
};
let secondStepShown = false;
async function showSecondStep() {
  if (secondStepShown) return; secondStepShown = true; // start() can run twice at load
  const g = $("gate");
  const { data: f } = await db.auth.mfa.listFactors();
  const totp = (f?.totp || []).find((x) => x.status === "verified");
  if (totp) {
    g.innerHTML = `<p style="font:700 20px 'Playfair Display',serif;color:var(--gold);margin:0">Enter your code</p>
      <p class="muted" style="margin:0;max-width:340px;text-align:center">Open your authenticator app and type the 6-digit code for Goldook Admin.</p>
      <input id="mfaCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code" style="font-size:22px;letter-spacing:4px;text-align:center;width:200px;background:var(--surface2);border:1px solid var(--surface3);border-radius:10px;padding:10px;color:inherit">
      <button class="btn gold" id="mfaGo">Continue</button><p class="err" id="mfaErr"></p>
      <button class="btn" data-signout>Use another account</button>`;
    const go = async () => {
      const code = $("mfaCode").value.replace(/\D/g, "");
      if (code.length !== 6) return ($("mfaErr").textContent = "Enter the 6 digits.");
      $("mfaErr").textContent = "";
      const { error } = await db.auth.mfa.challengeAndVerify({ factorId: totp.id, code });
      if (error) { $("mfaErr").textContent = "That code didn't work. Wait for a new one and try again."; return; }
      start();
    };
    $("mfaGo").onclick = go; $("mfaCode").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); // (returning false here would block typing) $("mfaCode").focus();
    return;
  }
  // First time: set it up. Old unfinished set-ups are removed so a new QR code can be made.
  for (const x of (f?.all || []).filter((x) => x.status !== "verified")) await db.auth.mfa.unenroll({ factorId: x.id });
  const { data: en, error } = await db.auth.mfa.enroll({ factorType: "totp", friendlyName: "Goldook Admin" });
  if (error) { g.innerHTML = `<p class="err">Couldn't start two-step sign-in: ${esc(error.message)}</p><button class="btn" data-signout>Sign out</button>`; return; }
  g.innerHTML = `<p style="font:700 20px 'Playfair Display',serif;color:var(--gold);margin:0">Protect admin with two-step sign-in</p>
    <p class="muted" style="margin:0;max-width:380px;text-align:center">Admin can see every customer's details, so it needs a code from your phone as well as your Google sign-in. One-time set-up:</p>
    <ol class="small" style="max-width:380px;margin:0;padding-left:20px;line-height:1.7;text-align:left"><li>Install an authenticator app (Google Authenticator, Microsoft Authenticator or Authy).</li><li>In the app, add an account and scan this QR code.</li><li>Type the 6-digit code it shows.</li></ol>
    <img src="${esc(qrSrc(en.totp.qr_code))}" alt="QR code for your authenticator app" width="190" height="190" style="background:#fff;border-radius:12px;padding:8px">
    <p class="small muted" style="margin:0;max-width:380px;text-align:center;word-break:break-all">Can't scan? Enter this key in the app: <b>${esc(en.totp.secret)}</b></p>
    <input id="mfaCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code" style="font-size:22px;letter-spacing:4px;text-align:center;width:200px;background:var(--surface2);border:1px solid var(--surface3);border-radius:10px;padding:10px;color:inherit">
    <button class="btn gold" id="mfaGo">Turn on and continue</button><p class="err" id="mfaErr"></p>`;
  const go = async () => {
    const code = $("mfaCode").value.replace(/\D/g, "");
    if (code.length !== 6) return ($("mfaErr").textContent = "Enter the 6 digits from the app.");
    const { error: e2 } = await db.auth.mfa.challengeAndVerify({ factorId: en.id, code });
    if (e2) { $("mfaErr").textContent = "That code didn't work. Check the time on your phone and try the newest code."; return; }
    start();
  };
  $("mfaGo").onclick = go; $("mfaCode").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); // (returning false here would block typing)
}

function showSignIn() {
  $("gate").innerHTML = `<p style="font:700 22px 'Playfair Display',serif;color:var(--gold);margin:0">Goldook Admin</p>
    <p class="muted" style="margin:0">Admins only. Sign in with the Google account that runs Goldook.</p>
    <button class="btn gold" id="g">Sign in with Google</button>`;
  $("g").onclick = () => db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
}
async function signOut() { await db.auth.signOut({ scope: "local" }); location.reload(); } // this browser only; other devices stay signed in
$("outBtn").onclick = signOut;
$("notifyBtn").onclick = async () => { const p = await Notification.requestPermission(); if (p !== "default") $("notifyBtn").hidden = true; };

// ---------- Data ----------
async function loadAll(quiet) {
  const [o, d, u, l, k, m, n] = await Promise.all([
    db.rpc("admin_overview"), db.rpc("admin_daily", { p_days: days }), db.rpc("admin_users"), db.rpc("admin_leads", { p_limit: 200 }),
    db.rpc("admin_kpis"), db.rpc("admin_monthly", { p_months: 12 }), db.rpc("admin_nps_comments", { p_limit: 100 }),
  ]);
  const err = [o, d, u, l, k, m, n].find((r) => r.error);
  if (err) { if (!quiet) $("tiles").innerHTML = `<p class="err">Couldn't load: ${esc(err.error.message)}</p>`; return; }
  overview = o.data; daily = d.data; users = u.data; leads = l.data; kpis = k.data; monthly = m.data; npsRows = n.data;
  alertIfNew();
  loadEnquiries();
  loadProviders();
  loadServices();
  loadAgents();
  loadLegal(); // first, so a problem in another section never hides the legal work
  renderTiles(); renderKpis(); renderMonthly(); renderNps(); renderCharts(); renderUsers(); renderLeads();
}
async function loadDaily() {
  const { data, error } = await db.rpc("admin_daily", { p_days: days });
  if (!error) { daily = data; renderCharts(); if (overview && kpis) { renderTiles(); renderKpis(); } }
}

// ---------- Alerts: new applications and new sign-ups ----------
function alertIfNew() {
  const now = { users: overview.total_users, leads: overview.total_leads };
  if (seen) {
    const msgs = [];
    if (now.leads > seen.leads) { const n = now.leads - seen.leads; const x = leads[0]; msgs.push(`${n} new loan application${n > 1 ? "s" : ""}${x ? ` — ${x.name || x.email || ""} · ${x.lender}` : ""}`); }
    if (now.users > seen.users) { const n = now.users - seen.users; msgs.push(`${n} new user${n > 1 ? "s" : ""} signed up`); }
    if (msgs.length) notify(msgs.join("\n"));
  }
  seen = now;
}
function notify(text) {
  const t = $("toast"); t.innerHTML = `<b style="color:var(--gold)">Goldook</b><br>${esc(text).replace(/\n/g, "<br>")}`; t.hidden = false;
  setTimeout(() => (t.hidden = true), 12_000);
  document.title = "● Goldook Admin";
  if ("Notification" in window && Notification.permission === "granted") new Notification("Goldook", { body: text });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) document.title = "Goldook Admin"; });

// ---------- Trend lines in the blocks ----------
// change(values, kind): "total" compares the end of the period with its start; "daily" compares
// the last 7 days' average with the 7 days before (or the two halves of a short period).
function change(vals, kind = "daily") {
  const v = vals.map(Number).filter((x) => Number.isFinite(x));
  if (v.length < 2) return null;
  let a, b;
  if (kind === "total") { a = v[v.length - 1]; b = v[0]; }
  else { const k = Math.min(7, Math.floor(v.length / 2)); const avg = (arr) => arr.reduce((x, y) => x + y, 0) / arr.length; a = avg(v.slice(-k)); b = avg(v.slice(-2 * k, -k)); }
  if (!(b > 0)) return a > 0 ? { dir: "up", pct: null } : { dir: "flat", pct: 0 };
  const ch = (a - b) / b;
  return { dir: ch > 0.005 ? "up" : ch < -0.005 ? "down" : "flat", pct: ch };
}
// A small line in a white chip: green when the number is going up, red when going down.
function spark(vals, kind = "daily") {
  const v = vals.map(Number).filter((x) => Number.isFinite(x));
  const c = change(v, kind);
  if (!c || v.length < 2) return "";
  const min = Math.min(...v), max = Math.max(...v), span = max - min || 1;
  const line = v.map((x, i) => `${((i / (v.length - 1)) * 56 + 2).toFixed(1)},${(18 - ((x - min) / span) * 14).toFixed(1)}`).join(" ");
  const col = c.dir === "up" ? "#0d652d" : c.dir === "down" ? "#a50e0e" : "#3c4043";
  // A thin light edge under the line keeps a red line visible on the red blocks (and green on green).
  return `<svg class="spark" viewBox="0 0 60 20" aria-hidden="true"><polyline points="${line}" style="fill:none;stroke:rgba(255,255,255,.75);stroke-width:3.6;stroke-linejoin:round;stroke-linecap:round"/><polyline points="${line}" style="fill:none;stroke:${col};stroke-width:2;stroke-linejoin:round;stroke-linecap:round"/></svg>`;
}
// The ▲/▼ pill: green up, red down.
function trend(vals, kind = "daily", label = "") {
  const c = change(vals, kind);
  if (!c) return "";
  if (c.pct == null) return `<span class="trend up">▲ new</span>`;
  const p = Math.abs(c.pct * 100), txt = c.dir === "flat" ? "— no change" : `${c.dir === "up" ? "▲" : "▼"} ${p >= 10 ? Math.round(p) : p.toFixed(1)}%`;
  return `<span class="trend ${c.dir}" title="${esc(label)}">${txt}</span>`;
}
const periodWord = () => (days <= 7 ? "this week" : days <= 30 ? "last 30 days" : days <= 90 ? "last 90 days" : "this year");

// ---------- Tiles ----------
function renderTiles() {
  const o = overview;
  const d = daily || [], col = (k) => d.map((r) => Number(r[k] || 0));
  // Running totals for the period, counted back from today's total.
  const backFrom = (total, perDay) => { let left = Number(total || 0) - perDay.reduce((a, b) => a + b, 0); return perDay.map((x) => (left += x)); };
  const leadDays = d.map((r) => (leads || []).filter((l) => new Date(l.created_at).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) === r.day).length);
  const roll7 = col("active_users").map((_, i, a) => a.slice(Math.max(0, i - 6), i + 1).reduce((x, y) => x + y, 0));
  const t = [
    ["Total users", num(o.total_users), `${num(o.new_today)} new today`, col("total_users"), "total"],
    ["Active today", num(o.active_today), "opened the app today", col("active_users"), "daily"],
    ["Repeat today", num(o.repeat_today), "active today and on an earlier day", col("repeat_users"), "daily"],
    ["Active, last 7 days", num(o.active_7d), "different people", roll7, "daily"],
    ["Items held", num(o.total_items), "across all users", backFrom(o.total_items, col("items_added")), "total"],
    ["Loan applications", num(o.total_leads), "all time", backFrom(o.total_leads, leadDays), "total"],
  ];
  $("tiles").innerHTML = t.map(([l, v, s, series, kind]) => `<div class="tile"><div class="l">${l}</div><div class="v">${v} ${spark(series, kind)}${trend(series, kind, periodWord())}</div><div class="s">${s} · ${periodWord()}</div></div>`).join("");
  // How many people in each holding range.
  const counts = TIERS.map((_, i) => Number(o.tiers?.[i] || 0));
  $("tiles").innerHTML += `<div class="tile" style="grid-column:1/-1"><div class="l">People by holding range</div><div style="display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:6px">${TIERS.map((t, i) => `<span class="small"><b style="font-size:16px">${num(counts.at(i))}</b> <span class="muted">${t}</span></span>`).reverse().join("")}</div></div>`;
}

// ---------- Success metrics ----------
const pct = (a, b) => (b > 0 ? Math.round((1000 * a) / b) / 10 + "%" : null);
const monthLabel = (m) => new Date(m + "T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "numeric" });
// Money KPIs for one month row (null where the inputs are missing).
function money(r) {
  if (!r) return {};
  const spend = Number(r.marketing_spend) || 0, rev = Number(r.revenue) || 0, paying = r.paying_customers || 0;
  const churn = r.churn_pct != null ? r.churn_pct / 100 : (kpis && kpis.churn_prev ? kpis.churn_lost / kpis.churn_prev : null);
  const cac = r.new_paying_customers > 0 && spend > 0 ? spend / r.new_paying_customers : null;
  const revPerPaying = paying > 0 ? rev / paying : null;
  const ltv = revPerPaying != null && churn > 0 ? revPerPaying / churn : null;
  return {
    cac, cpi: r.installs > 0 && spend > 0 ? spend / r.installs : null,
    conv: r.mau > 0 && r.paying_customers != null && r.marketing_spend != null ? pct(paying, r.mau) : null,
    arpu: r.mau > 0 && r.revenue != null ? rev / r.mau : null,
    mrr: r.recurring_revenue != null ? Number(r.recurring_revenue) : null,
    ltv, ltvCac: ltv != null && cac ? ltv / cac : null,
    payback: cac && revPerPaying ? cac / revPerPaying : null,
    hasInputs: r.marketing_spend != null,
  };
}
function renderKpis() {
  const k = kpis, o = overview;
  const ret = (n) => { const r = k.retention?.["d" + n]; return r && r.eligible ? [pct(r.kept, r.eligible), `${r.kept} of ${r.eligible} who joined ${n} day${n > 1 ? "s" : ""}+ ago came back on day ${n}`] : [null, `Needs people who joined ${n}+ day${n > 1 ? "s" : ""} ago`]; };
  const npsScore = k.nps_n ? Math.round((100 * (k.nps_promoters - k.nps_detractors)) / k.nps_n) : null;
  const viral = k.users_30_ago > 0 ? (k.referred_30 / k.users_30_ago).toFixed(2) : null;
  const row = monthly.find((r) => r.month === finMonth) || monthly.find((r) => r.marketing_spend != null) || monthly[0];
  const mo = money(row), ml = row ? monthLabel(row.month) : "";
  const need = mo.hasInputs ? "Needs more numbers for " + ml : "Type in " + ml + "'s numbers below";
  const list = [
    ["Acquisition", "Customer Acquisition Cost (CAC)", mo.cac != null ? inr(mo.cac) : null, mo.cac != null ? `${ml}: marketing ÷ new paying customers` : need],
    ["Acquisition", "Cost per Install (CPI)", mo.cpi != null ? inr(mo.cpi) : null, mo.cpi != null ? `${ml}: marketing ÷ installs` : need],
    ["Activation", "Activation rate", pct(k.activated_30, k.signups_30), `${k.activated_30} of ${k.signups_30} new users (30 days) added an item within a week`],
    ["Engagement", "Daily Active Users (DAU)", num(o.active_today), `Today · 30-day average ${num(k.avg_dau_30, 1)}`],
    ["Engagement", "DAU / MAU", k.mau ? pct(k.avg_dau_30, k.mau) : null, `Average DAU ÷ ${num(k.mau)} monthly active users. 20%+ is good`],
    ["Retention", "D1 retention", ...ret(1)],
    ["Retention", "D7 retention", ...ret(7)],
    ["Retention", "D30 retention", ...ret(30)],
    ["Retention", "Churn rate (30 days)", pct(k.churn_lost, k.churn_prev), k.churn_prev ? `${k.churn_lost} of ${k.churn_prev} active 31–60 days ago didn't come back` : "Needs 60 days of activity"],
    ["Monetization", "Paid conversion rate", mo.conv, mo.conv ? `${ml}: paying customers ÷ monthly active users` : need],
    ["Monetization", "ARPU", mo.arpu != null ? inr(mo.arpu) : null, mo.arpu != null ? `${ml}: revenue ÷ monthly active users` : need],
    ["Monetization", "MRR", mo.mrr != null ? inr(mo.mrr) : null, mo.mrr != null ? `${ml}: recurring revenue` : need],
    ["Profitability", "Customer Lifetime Value (LTV)", mo.ltv != null ? inr(mo.ltv) : null, mo.ltv != null ? "Revenue per paying customer a month ÷ monthly churn" : "Needs revenue, paying customers and churn"],
    ["Profitability", "LTV / CAC", mo.ltvCac != null ? mo.ltvCac.toFixed(1) + "×" : null, mo.ltvCac != null ? "3× or more is healthy" : "Needs LTV and CAC"],
    ["Profitability", "CAC payback period", mo.payback != null ? mo.payback.toFixed(1) + " months" : null, mo.payback != null ? "CAC ÷ revenue per paying customer a month" : "Needs CAC and revenue"],
    ["Satisfaction", "Net Promoter Score (NPS)", npsScore != null ? (npsScore > 0 ? "+" : "") + npsScore : null, k.nps_n ? `${k.nps_n} answers (90 days): ${k.nps_promoters} promoters, ${k.nps_detractors} detractors` : "Asked in the app after 7 days and 3 visits"],
    ["Growth", "Referral / viral coefficient", viral, k.users_30_ago > 0 ? `${k.referred_30} joined from invite links (30 days) ÷ ${k.users_30_ago} earlier users` : `${k.referred_30} joined from invite links so far`],
  ];
  // History for the blocks that have it: daily users, and the monthly money numbers (oldest first).
  const months = [...(monthly || [])].reverse().map(money);
  const mser = (f) => months.map((m) => m[f]).filter((x) => x != null && Number.isFinite(Number(x)));
  const HIST = {
    "Daily Active Users (DAU)": [(daily || []).map((r) => r.active_users), "daily", false],
    "Customer Acquisition Cost (CAC)": [mser("cac"), "total", true], "Cost per Install (CPI)": [mser("cpi"), "total", true],
    "ARPU": [mser("arpu"), "total", false], "MRR": [mser("mrr"), "total", false], "Customer Lifetime Value (LTV)": [mser("ltv"), "total", false],
    "LTV / CAC": [mser("ltvCac"), "total", false], "CAC payback period": [mser("payback"), "total", true],
  };
  $("kpis").innerHTML = list.map(([c, n, v, d]) => { const h = HIST[n]; return `<div class="kpi"><div class="cat">${c}</div><div class="name">${n}</div><div class="v ${v == null ? "na" : ""}">${v ?? "—"} ${h && v != null ? spark(h[0], h[1]) + trend(h[0], h[1]) : ""}</div><div class="d">${esc(d)}</div></div>`; }).join("")
    + (k.top_referrers?.length ? `<div class="kpi"><div class="cat">Growth</div><div class="name">Top inviters</div><div class="d" style="margin-top:6px">${k.top_referrers.map((t) => `${esc(t.name || "—")}: <b>${t.n}</b>`).join("<br>")}</div></div>` : "");
}
function renderMonthly() {
  const f = $("finForm");
  if (!f.month.value && monthly[0]) { const r = monthly[0]; f.month.value = r.month.slice(0, 7); fillFin(r); }
  $("monthly").innerHTML = `<thead><tr><th>Month</th><th class="num">New users</th><th class="num">MAU</th><th class="num">Churn</th><th class="num">Marketing</th><th class="num">Installs</th><th class="num">Revenue</th><th class="num">MRR</th><th class="num">Paying</th><th class="num">CAC</th><th class="num">CPI</th><th class="num">ARPU</th><th class="num">Conversion</th></tr></thead><tbody>` +
    monthly.map((r) => { const m = money(r); const v = (x, f = inr) => (x == null ? '<span class="muted">—</span>' : f(x));
      return `<tr style="cursor:pointer" data-m="${r.month}"><td>${monthLabel(r.month)}</td><td class="num">${r.new_users}</td><td class="num">${r.mau}</td><td class="num">${r.churn_pct == null ? "—" : r.churn_pct + "%"}</td><td class="num">${v(r.marketing_spend)}</td><td class="num">${v(r.installs, num)}</td><td class="num">${v(r.revenue)}</td><td class="num">${v(r.recurring_revenue)}</td><td class="num">${v(r.paying_customers, num)}</td><td class="num">${v(m.cac)}</td><td class="num">${v(m.cpi)}</td><td class="num">${v(m.arpu)}</td><td class="num">${m.conv || "—"}</td></tr>`; }).join("") + "</tbody>";
  $("monthly").querySelectorAll("tbody tr").forEach((tr) => tr.onclick = () => { const r = monthly.find((x) => x.month === tr.dataset.m); $("finForm").month.value = r.month.slice(0, 7); fillFin(r); });
}
function fillFin(r) {
  finMonth = r?.month || null;
  for (const k of ["marketing_spend", "installs", "revenue", "recurring_revenue", "paying_customers", "new_paying_customers"]) $("finForm")[k].value = r?.[k] ?? "";
  if (kpis) renderKpis();
}
$("finForm").month.addEventListener("change", (e) => { const m = e.target.value + "-01"; fillFin(monthly.find((x) => x.month === m) || { month: m }); });
$("finSave").onclick = async () => {
  const f = $("finForm"); if (!f.month.value) { $("finMsg").textContent = "Pick a month."; return; }
  const body = { month: f.month.value + "-01" };
  for (const k of ["marketing_spend", "installs", "revenue", "recurring_revenue", "paying_customers", "new_paying_customers"]) body[k] = f[k].value === "" ? null : Number(f[k].value);
  if (Object.entries(body).some(([k, v]) => k !== "month" && v != null && (!isFinite(v) || v < 0))) { $("finMsg").textContent = "Numbers can't be negative."; return; }
  $("finMsg").textContent = "Saving…";
  const { error } = await db.rpc("admin_finance_save", { p: body });
  $("finMsg").innerHTML = error ? `<span class="err">Couldn't save: ${esc(error.message)}</span>` : "Saved.";
  if (!error) { finMonth = body.month; await loadAll(true); }
};
function renderNps() {
  $("npsTable").innerHTML = `<thead><tr><th>When</th><th class="num">Score</th><th>Comment</th><th>Who</th></tr></thead><tbody>` +
    (npsRows.length ? npsRows.map((r) => `<tr><td>${fmtDate(r.created_at)}</td><td class="num"><b style="color:${r.score >= 9 ? "var(--good)" : r.score <= 6 ? "var(--bad)" : "var(--text)"}">${r.score}</b> <span class="muted small">${r.score >= 9 ? "promoter" : r.score <= 6 ? "detractor" : "passive"}</span></td><td style="white-space:normal;min-width:220px">${esc(r.comment || "—")}</td><td>${esc(r.name || "")} <span class="muted small">${esc(r.email || "")}</span></td></tr>`).join("")
      : `<tr><td colspan="4" class="muted">No answers yet. People are asked in the app after they've used it on 3 days and joined at least a week ago.</td></tr>`) + "</tbody>";
}

// ---------- Charts (plain SVG) ----------
// Axis top: 4 equal steps of 1, 2 or 5 × 10ⁿ, so every gridline is a whole number.
function niceMax(v) { const raw = Math.max(1, v / 4); const p = Math.pow(10, Math.floor(Math.log10(raw))); const step = [1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw); return step * 4; }
function chart(el, rows, series, kind) {
  if (!rows?.length) { el.innerHTML = `<p class="muted small" style="padding:20px 0">No data for this period yet.</p>`; return; }
  const W = Math.max(280, el.clientWidth), H = 190, L = 38, R = series.length > 1 ? 52 : 14, T = 10, B = 24;
  const n = rows.length, pw = W - L - R, ph = H - T - B;
  const max = niceMax(Math.max(1, ...rows.flatMap((r) => series.map((s) => r[s.key]))));
  const x = (i) => L + (n === 1 ? pw / 2 : (i * pw) / (n - 1));
  const y = (v) => T + ph - (v / max) * ph;
  let g = "";
  for (let k = 0; k <= 4; k++) { const v = (max * k) / 4, yy = y(v); g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" style="stroke:var(--surface3)" stroke-width="1"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" font-size="10" style="fill:var(--muted)">${num(v)}</text>`; }
  const every = Math.ceil(n / Math.max(2, Math.floor(pw / 70)));
  rows.forEach((r, i) => { if (i % every === 0 || i === n - 1) g += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" font-size="10" style="fill:var(--muted)">${fmtDay(r.day)}</text>`; });
  let marks = "";
  if (kind === "bar") {
    const bw = Math.max(2, Math.min(18, pw / n - 2));
    rows.forEach((r, i) => { const v = r[series[0].key]; if (!v) return; const yy = y(v), h = T + ph - yy;
      marks += `<path d="M${x(i) - bw / 2},${T + ph} v${-(h - Math.min(4, h))} q0,${-Math.min(4, h)} ${Math.min(4, bw / 2)},${-Math.min(4, h)} h${bw - 2 * Math.min(4, bw / 2)} q${Math.min(4, bw / 2)},0 ${Math.min(4, bw / 2)},${Math.min(4, h)} V${T + ph} Z" fill="${series[0].color}"/>`; });
  } else {
    series.forEach((s) => {
      const pts = rows.map((r, i) => `${x(i)},${y(r[s.key])}`).join(" ");
      marks += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      const last = rows[n - 1]; marks += `<circle cx="${x(n - 1)}" cy="${y(last[s.key])}" r="4" fill="${s.color}" style="stroke:var(--surface)" stroke-width="2"/>`;
      if (series.length > 1) marks += `<text x="${x(n - 1) + 8}" y="${y(last[s.key]) + 4}" font-size="11" style="fill:var(--text)">${esc(s.label)}</text>`;
    });
  }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.label).join(", "))} by day">${g}${marks}<line class="cross" x1="0" x2="0" y1="${T}" y2="${T + ph}" style="stroke:var(--muted)" stroke-width="1" visibility="hidden"/><rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/></svg><div class="tip"></div>`;
  const svg = el.querySelector("svg"), tip = el.querySelector(".tip"), cross = el.querySelector(".cross");
  const move = (e) => {
    const b = svg.getBoundingClientRect(); const px = ((e.clientX - b.left) / b.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / pw) * (n - 1))));
    const r = rows[i]; cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${fmtDay(r.day)}</b>` + series.map((s) => `<br><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};margin-right:5px"></span>${s.label}: <b>${num(r[s.key])}</b>`).join("");
    tip.style.display = "block";
    const left = (x(i) / W) * b.width; tip.style.left = Math.min(b.width - tip.offsetWidth, Math.max(0, left - tip.offsetWidth / 2)) + "px"; tip.style.top = "-6px";
  };
  svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); });
}
function renderCharts() {
  chart($("cTotal"), daily, [{ key: "total_users", label: "Total users", color: "var(--gold)" }], "line");
  chart($("cNew"), daily, [{ key: "new_users", label: "New users", color: "var(--gold)" }], "bar");
  chart($("cActive"), daily, [{ key: "active_users", label: "Active", color: "var(--series-1)" }, { key: "repeat_users", label: "Repeat", color: "var(--series-2)" }], "line");
  $("dailyTable").innerHTML = `<thead><tr><th>Day</th><th class="num">New users</th><th class="num">Total users</th><th class="num">Active</th><th class="num">Repeat</th><th class="num">Items added</th></tr></thead><tbody>` +
    [...daily].reverse().map((r) => `<tr><td>${fmtDay(r.day)}</td><td class="num">${r.new_users}</td><td class="num">${r.total_users}</td><td class="num">${r.active_users}</td><td class="num">${r.repeat_users}</td><td class="num">${r.items_added}</td></tr>`).join("") + "</tbody>";
}
let resizeT; addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => daily.length && renderCharts(), 150); });
document.querySelectorAll("#range button").forEach((b) => b.onclick = () => {
  document.querySelectorAll("#range button").forEach((x) => x.classList.toggle("on", x === b)); days = +b.dataset.d; loadDaily();
});

// ---------- Activity colours (same rules as the agent desk in Goldook Pro) ----------
const ACT = { active: "Active", slowing: "Slowing down", inactive: "Inactive", start: "Getting started" };
function istToday() { return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); }
function activityKey(u) {
  if (!Number(u.items)) return "start";
  if (!u.last_active) return "inactive";
  const ago = Math.round((Date.parse(istToday()) - Date.parse(String(u.last_active).slice(0, 10))) / 864e5);
  return ago <= 7 ? "active" : ago <= 30 ? "slowing" : "inactive";
}
const actPill = (k) => `<span class="act ${k}">${ACT[k]}</span>`;

// ---------- Users table ----------
const COLS = [
  ["name", "Name"], ["contact", "Contact", false], ["joined", "Joined"], ["last_active", "Last active"], ["active_days", "Active days", true], ["activity", "Activity"],
  ["tier", "Holding range", true], ["leads", "Loan apps", true],
];
function filtered() {
  const q = $("q").value.trim().toLowerCase(), tf = $("tierFilter").value, af = $("actFilter").value;
  const list = users.filter((u) => (!q || [u.name, u.email, u.phone].some((v) => (v || "").toLowerCase().includes(q)))
    && (tf === "" || (tf === "3+" ? u.tier >= 3 : u.tier === Number(tf)))
    && (af === "" || (af === "nudge" ? activityKey(u) !== "active" : activityKey(u) === af)));
  const k = sortKey;
  return list.sort((a, b) => {
    if (k === "name") return (a.name || "").localeCompare(b.name || "");
    if (k === "activity") { const o = { active: 0, slowing: 1, start: 2, inactive: 3 }; return o[activityKey(a)] - o[activityKey(b)]; }
    if (k === "joined" || k === "last_active") return String(b[k] || "").localeCompare(String(a[k] || ""));
    return (Number(b[k]) || 0) - (Number(a[k]) || 0);
  });
}
function contact(u) {
  const phone = (u.phone || "").replace(/[^\d+]/g, "");
  const wa = phone.replace(/^\+/, "");
  return [u.email && `<a href="mailto:${esc(u.email)}">${esc(u.email)}</a>`,
          phone && `<a href="tel:${esc(phone)}">${esc(u.phone)}</a>`,
          phone && `<a href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>`].filter(Boolean).join(" ") || '<span class="muted">—</span>';
}
function renderUsers() {
  const list = filtered();
  const today = overview?.today;
  const ac = { active: 0, slowing: 0, inactive: 0, start: 0 }; users.forEach((u) => ac[activityKey(u)]++);
  $("userCount").innerHTML = `· ${list.length} of ${users.length} &nbsp; ${Object.keys(ACT).map((k) => `<span class="act ${k}">${ac[k]} ${ACT[k].toLowerCase()}</span>`).join(" &nbsp;")}`;
  $("users").innerHTML = `<thead><tr>${COLS.map(([k, l, isNum]) => `<th data-k="${k}" class="${isNum ? "num" : ""} ${k === sortKey ? "sorted" : ""}">${l}${k === sortKey ? " ↓" : ""}</th>`).join("")}</tr></thead><tbody>` +
    list.map((u) => `<tr>
      <td>${esc(u.name || "—")}${today && String(u.joined).slice(0, 10) === today ? ' <span class="pill new">new</span>' : ""}</td>
      <td class="contact">${contact(u)}</td>
      <td>${fmtDate(u.joined)}</td><td>${u.last_active ? fmtDate(u.last_active) : "—"}</td>
      <td class="num">${u.active_days}</td><td>${actPill(activityKey(u))}</td><td class="num"><span class="pill ${u.tier >= 3 ? "new" : ""}">${TIERS.at(u.tier) || "—"}</span></td><td class="num">${u.leads || "—"}</td>
    </tr>`).join("") + (list.length ? "" : `<tr><td colspan="${COLS.length}" class="muted">No one matches.</td></tr>`) + "</tbody>";
  $("users").querySelectorAll("th").forEach((th) => { if (th.dataset.k !== "contact") th.onclick = () => { sortKey = th.dataset.k; const opt = [...$("sort").options].find((o) => o.value === sortKey); if (opt) $("sort").value = sortKey; renderUsers(); }; });
}
$("q").addEventListener("input", renderUsers); $("tierFilter").addEventListener("change", renderUsers); $("actFilter").addEventListener("change", renderUsers);
$("sort").onchange = () => { sortKey = $("sort").value; renderUsers(); };
$("csvBtn").onclick = () => {
  const head = ["Name", "Email", "Phone", "Joined", "Last active", "Active days", "Activity", "Holding range", "Loan apps"];
  const rows = filtered().map((u) => [u.name, u.email, u.phone, String(u.joined).slice(0, 10), u.last_active, u.active_days, ACT[activityKey(u)], TIERS.at(u.tier), u.leads]);
  const csv = [head, ...rows].map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `goldook-users-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
};

// ---------- Leads table ----------
// ---------- Goldook Legal ----------
let legalRows = [], lawyerRows = [];
const STATUS_LABEL = { requested: "New", assigned: "With lawyer", completed: "Awaiting payment", paid: "Paid · pay lawyer", paid_out: "Done", cancelled: "Cancelled" };
async function loadLegal() {
  const [r, l, f] = await Promise.all([db.rpc("admin_legal", { p_limit: 300 }), db.rpc("admin_lawyers"), db.rpc("legal_fee_pct")]);
  if (r.error || l.error) { $("legal").innerHTML = `<tr><td class="err">Couldn't load: ${esc((r.error || l.error).message)}</td></tr>`; return; }
  legalRows = r.data; lawyerRows = l.data;
  if (document.activeElement !== $("feePct")) $("feePct").value = f.data ?? "";
  renderLegal(); renderLawyers();
}
function party(p) { return p ? `${esc(p.name)}, ${esc(p.relationWord)} ${esc(p.guardianName)}, ${esc(p.age)} · ${esc(p.address)}` : "—"; }
function renderLegal() {
  const approved = lawyerRows.filter((x) => x.status === "approved");
  const open = legalRows.filter((x) => !["paid_out", "cancelled"].includes(x.status)).length;
  $("legalCount").textContent = `· ${open} open of ${legalRows.length}`;
  $("legal").innerHTML = `<thead><tr><th>When</th><th>Status</th><th>Customer</th><th>Deed</th><th>Lawyer</th><th class="num">Fee</th><th class="num">Goldook</th><th class="num">Lawyer gets</th><th>Action</th></tr></thead><tbody>` +
    (legalRows.length ? legalRows.map((r) => {
      const d = r.details || {};
      const deed = r.kind === "will"
        ? `<details><summary><b>Will</b> · ${Array.isArray(d.items) ? d.items.length : 0} items · ${esc(r.state || "")}${d.register ? " · <b>register</b>" : ""}</summary><div class="small">Testator: ${party(d.testator)}<br>Executor: ${d.executor ? esc(d.executor.name) : "—"}<br>Nominees: ${(Array.isArray(d.nominees) ? d.nominees : []).map((n) => `${esc(n.name)} ${esc(n.share)}%`).join(", ") || "—"}${d.wishes ? `<br>Wishes: ${esc(d.wishes)}` : ""}</div></details>`
        : `<details><summary>Gift deed · ${esc(d.item || "item")} · ${esc(r.state || "")}</summary><div class="small">Donor: ${party(d.donor)}<br>Donee: ${party(d.donee)}${d.relationship ? ` (donor's ${esc(d.relationship)})` : ""}<br>Place: ${esc(d.place || "—")}</div></details>`;
      let act = "";
      if (r.status === "requested" || r.status === "assigned") {
        act = `<select data-assign="${r.id}"><option value="">${r.lawyer_id ? "Reassign…" : "Assign lawyer…"}</option>${approved.map((x) => `<option value="${x.user_id}">${esc(x.full_name)}${x.city ? " · " + esc(x.city) : ""}</option>`).join("")}</select> <button class="btn" data-mark="cancelled" data-id="${r.id}">Cancel</button>`;
      } else if (r.status === "completed") {
        act = `<button class="btn" data-mark="paid" data-id="${r.id}">Mark paid</button> <button class="btn" data-mark="cancelled" data-id="${r.id}">Cancel</button>`;
      } else if (r.status === "paid") {
        act = `<button class="btn gold" data-mark="paid_out" data-id="${r.id}">Mark paid out</button><div class="small muted">UPI: ${esc(r.lawyer_upi || "not given")}</div>`;
      } else if (r.status === "paid_out") act = `<span class="small muted">ref ${esc(r.payout_ref || "—")}</span>`;
      return `<tr><td>${fmtDate(r.created_at)}</td><td><span class="pill">${STATUS_LABEL[r.status] || esc(r.status)}</span></td>
        <td>${esc(r.customer_name || "—")}<div class="small muted">${esc(r.contact || "")} ${esc(r.customer_email || "")}</div></td>
        <td>${deed}</td><td>${esc(r.lawyer_name || "—")}</td>
        <td class="num">${r.fee ? inr(r.fee) : "—"}</td><td class="num">${r.platform_fee != null ? inr(r.platform_fee) : "—"}</td><td class="num">${r.payout != null ? inr(r.payout) : "—"}</td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="9" class="muted">No requests yet.</td></tr>`) + "</tbody>";
}
function renderLawyers() {
  const pend = lawyerRows.filter((x) => x.status === "pending").length;
  $("lawyerCount").textContent = `· ${lawyerRows.length}${pend ? ` · ${pend} waiting for approval` : ""}`;
  $("lawyers").innerHTML = `<thead><tr><th>Applied</th><th>Status</th><th>Name</th><th>Enrolment</th><th>Contact</th><th>Serves</th><th>UPI</th><th>Action</th></tr></thead><tbody>` +
    (lawyerRows.length ? lawyerRows.map((x) => {
      const b = (st, label, cls = "") => `<button class="btn ${cls}" data-law="${st}" data-id="${x.user_id}">${label}</button>`;
      const act = x.status === "approved" ? b("suspended", "Suspend") : x.status === "pending" ? b("approved", "Approve", "gold") + " " + b("rejected", "Reject") : b("approved", "Approve");
      return `<tr><td>${fmtDate(x.created_at)}</td><td><span class="pill">${esc(x.status)}</span></td><td>${esc(x.full_name)}</td>
        <td>${esc(x.enrolment_no)}<div class="small muted">${esc(x.bar_council)}</div></td>
        <td class="contact">${esc(x.phone)}<div class="small muted">${esc(x.email)}</div></td><td>${esc([x.city, x.states].filter(Boolean).join(" · ") || "—")}</td>
        <td>${esc(x.upi_id || "—")}</td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="8" class="muted">No lawyers yet. Advocates apply from the app: Settings → Goldook Legal for lawyers.</td></tr>`) + "</tbody>";
}
async function legalNotify(event, id) { try { await db.functions.invoke("legal-notify", { body: { event, id } }); } catch { /* email optional */ } }
document.addEventListener("change", async (e) => {
  const id = e.target.dataset?.assign;
  if (!id || !e.target.value) return;
  const name = e.target.selectedOptions[0].textContent;
  if (!confirm(`Assign this request to ${name}? They'll get an email.`)) { e.target.value = ""; return; }
  const { error } = await db.rpc("admin_legal_assign", { p_req: id, p_lawyer: e.target.value });
  if (error) return alert(error.message);
  await legalNotify("assigned", id); await loadLegal();
});
document.addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset?.mark) {
    const st = t.dataset.mark, id = t.dataset.id;
    let ref = null;
    if (st === "paid") { ref = prompt("Payment reference (how the customer paid):", "manual"); if (ref === null) return; }
    if (st === "paid_out") { ref = prompt("Payout reference (UPI / bank transaction id):"); if (!ref) return; }
    if (st === "cancelled" && !confirm("Cancel this request?")) return;
    const { error } = await db.rpc("admin_legal_mark", { p_req: id, p_status: st, p_ref: ref });
    if (error) return alert(error.message);
    if (st === "paid" || st === "paid_out") await legalNotify(st, id);
    await loadLegal();
  } else if (t.dataset?.law) {
    const st = t.dataset.law, id = t.dataset.id;
    let note = null;
    if (st === "rejected" || st === "suspended") { note = prompt("Note shown to the lawyer (optional):", ""); if (note === null) return; }
    else if (!confirm("Approve this advocate? Check their enrolment first.")) return;
    const { error } = await db.rpc("admin_lawyer_status", { p_user: id, p_status: st, p_note: note || null });
    if (error) return alert(error.message);
    if (st === "approved") await legalNotify("lawyer_approved", id);
    await loadLegal(); loadProviders();
  }
});
$("feeSave").onclick = async () => {
  const v = Number($("feePct").value);
  if (!(v >= 0 && v <= 90)) return alert("Enter a percentage between 0 and 90.");
  const { error } = await db.rpc("admin_legal_fee", { p_pct: v });
  if (error) return alert(error.message);
  alert(`Platform fee set to ${v}%. It applies to fees lawyers submit from now on.`);
};

// ---------- Website enquiries ----------
let enqRows = [], enqSeen = null;
const TOPIC = { general: "General", support: "Account help", partner: "Lawyer / jeweller", business: "Business", press: "Press", privacy: "Privacy / data" };
async function loadEnquiries() {
  const { data, error } = await db.rpc("admin_enquiries", { p_limit: 300 });
  if (error) { $("enquiries").innerHTML = `<tr><td class="err">Couldn't load: ${esc(error.message)}</td></tr>`; return; }
  enqRows = data || [];
  const newest = enqRows.filter((r) => r.status === "new").length;
  if (enqSeen !== null && newest > enqSeen) notify(`${newest - enqSeen} new website enquir${newest - enqSeen > 1 ? "ies" : "y"}`);
  enqSeen = newest; renderEnquiries();
}
function renderEnquiries() {
  const show = $("enqShow").value;
  const rows = enqRows.filter((r) => show === "all" || (show === "new" ? r.status === "new" : r.status !== "closed"));
  const fresh = enqRows.filter((r) => r.status === "new").length;
  $("enqCount").textContent = `· ${enqRows.length}${fresh ? ` · ${fresh} new` : ""}`;
  $("enquiries").innerHTML = `<thead><tr><th>When</th><th>Status</th><th>From</th><th>About</th><th>Message</th><th>Action</th></tr></thead><tbody>` +
    (rows.length ? rows.map((r) => {
      const subject = encodeURIComponent("Re: your message to Goldook");
      const quote = encodeURIComponent(`\n\n---\nOn ${new Date(r.created_at).toLocaleDateString("en-IN")} you wrote:\n${r.message}`);
      const act = `<a class="btn" data-enq-reply="${r.id}" href="mailto:${esc(r.email)}?subject=${subject}&body=${quote}">Reply by email</a> ` +
        (r.status === "closed" ? `<button class="btn" data-enq="new" data-id="${r.id}">Reopen</button>` : `<button class="btn" data-enq="closed" data-id="${r.id}">Close</button>`);
      return `<tr><td>${fmtDate(r.created_at)}</td><td><span class="pill${r.status === "new" ? " new" : ""}">${esc(r.status)}</span></td>
        <td>${esc(r.name)}<div class="small muted">${esc(r.email)}${r.phone ? " · " + esc(r.phone) : ""}</div></td>
        <td>${TOPIC[r.topic] || esc(r.topic)}</td><td style="white-space:pre-wrap;min-width:260px;max-width:520px">${esc(r.message)}</td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="6" class="muted">${enqRows.length ? "Nothing here with this filter." : "No enquiries yet."}</td></tr>`) + "</tbody>";
}
$("enqShow").addEventListener("change", renderEnquiries);
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-enq],[data-enq-reply]"); if (!t) return;
  const id = t.dataset.enqReply || t.dataset.id, st = t.dataset.enqReply ? "replied" : t.dataset.enq;
  const { error } = await db.rpc("admin_enquiry_mark", { p_id: id, p_status: st, p_note: null });
  if (error) return alert(error.message);
  await loadEnquiries();
});

// ---------- Service providers (all professions) ----------
let provRows = [];
const KIND = { lawyer: "⚖️ Lawyer", jeweller: "💍 Jeweller" };
async function loadProviders() {
  const { data, error } = await db.rpc("admin_providers");
  if (error) { $("providers").innerHTML = `<tr><td class="err">Couldn't load: ${esc(error.message)}</td></tr>`; return; }
  provRows = data || []; renderProviders();
}
function renderProviders() {
  const k = $("provKind").value, s = $("provStatus").value, q = $("provQ").value.trim().toLowerCase();
  const rows = provRows.filter((r) => (!k || r.kind === k) && (!s || r.status === s) && (!q || [r.name, r.business, r.city, r.phone, r.email].join(" ").toLowerCase().includes(q)));
  const sum = (f, list = provRows) => list.reduce((a, r) => a + Number(r[f] || 0), 0);
  const appr = (kind) => provRows.filter((r) => r.kind === kind && r.status === "approved").length;
  const pend = provRows.filter((r) => r.status === "pending").length;
  $("provCount").textContent = `· ${provRows.length}${pend ? ` · ${pend} waiting for approval` : ""}`;
  $("provTiles").innerHTML = [
    ["Approved lawyers", num(appr("lawyer")), `${num(provRows.filter((r) => r.kind === "lawyer").length)} signed up`],
    ["Approved jewellers", num(appr("jeweller")), `${num(provRows.filter((r) => r.kind === "jeweller").length)} signed up`],
    ["Open jobs", num(sum("jobs_open")), "deeds to upload + bookings to do"],
    ["Jobs done", num(sum("jobs_done")), "all time"],
    ["Customers paid", inr(sum("customer_paid")), "for provider work"],
    ["Goldook earned", inr(sum("goldook_earned")), "platform fees + booking fees"],
    ["Owed to lawyers", inr(sum("payout_due")), "paid by customers, not yet paid out"],
  ].map(([l, v, sub]) => `<div class="tile"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`).join("");
  $("providers").innerHTML = `<thead><tr><th>Type</th><th>Status</th><th>Name</th><th>Contact</th><th>City</th><th class="num">Open</th><th class="num">Done</th><th class="num">Customers paid</th><th class="num">Goldook earned</th><th class="num">Owed / paid out</th><th>Last job</th><th>Last sign-in</th></tr></thead><tbody>` +
    (rows.length ? rows.map((r) => `<tr><td>${KIND[r.kind] || esc(r.kind)}</td><td><span class="pill${r.status === "pending" ? " new" : ""}">${esc(r.status)}</span></td>
      <td>${esc(r.name)}<div class="small muted">${esc(r.business || "")}</div></td>
      <td class="contact">${esc(r.phone)}<div class="small muted">${esc(r.email)}</div></td><td>${esc(r.city || "—")}</td>
      <td class="num">${num(r.jobs_open)}</td><td class="num">${num(r.jobs_done)}</td><td class="num">${inr(r.customer_paid)}</td><td class="num">${inr(r.goldook_earned)}</td>
      <td class="num">${r.kind === "lawyer" ? `${inr(r.payout_due)} / ${inr(r.paid_out)}` : "—"}</td>
      <td>${r.last_job_at ? fmtDate(r.last_job_at) : "—"}</td><td>${r.last_sign_in ? fmtDate(r.last_sign_in) : "—"}</td></tr>`).join("")
      : `<tr><td colspan="12" class="muted">${provRows.length ? "No one matches these filters." : "No service providers yet. Lawyers and jewellers apply at goldook.com/partners or in the app."}</td></tr>`) + "</tbody>";
}
["provKind", "provStatus"].forEach((id) => $(id).addEventListener("change", renderProviders));
$("provQ").addEventListener("input", renderProviders);

// ---------- Services (jewellers & bookings) ----------
let bookRows = [], partnerRows = [];
const BOOK_LABEL = { requested: "Request · find a jeweller", awaiting_payment: "Not paid yet", confirmed: "Paid · booked", done: "Done", cancelled: "Cancelled" };
const SVC = { polishing: "Polishing", repair: "Repair" };
async function loadServices() {
  const [b, p, f] = await Promise.all([db.rpc("admin_bookings", { p_limit: 300 }), db.rpc("admin_partners"), db.rpc("service_booking_fee")]);
  if (b.error || p.error) { $("bookings").innerHTML = `<tr><td class="err">Couldn't load: ${esc((b.error || p.error).message)}</td></tr>`; return; }
  bookRows = b.data; partnerRows = p.data;
  if (document.activeElement !== $("bookFee")) $("bookFee").value = f.data ?? "";
  renderBookings(); renderPartners();
}
function renderBookings() {
  const paid = bookRows.filter((x) => x.status === "confirmed" || x.status === "done");
  const reqs = bookRows.filter((x) => x.status === "requested").length;
  $("bookCount").textContent = `· ${bookRows.length} · ${inr(paid.reduce((s, x) => s + Number(x.fee || 0), 0))} in fees${reqs ? ` · ${reqs} waiting for a jeweller` : ""}`;
  $("bookings").innerHTML = `<thead><tr><th>When</th><th>Status</th><th>Service</th><th>Customer</th><th>Jeweller</th><th class="num">Fee</th><th>Action</th></tr></thead><tbody>` +
    (bookRows.length ? bookRows.map((r) => {
      let act = "";
      if (r.status === "requested") act = `<button class="btn gold" data-assign="${r.id}">Assign jeweller</button> <button class="btn" data-book="cancelled" data-id="${r.id}">Cancel</button>`;
      else if (r.status === "awaiting_payment") act = `<button class="btn" data-book="confirmed" data-id="${r.id}">Mark paid</button> <button class="btn" data-book="cancelled" data-id="${r.id}">Cancel</button>`;
      else if (r.status === "confirmed") act = `<button class="btn" data-book="cancelled" data-id="${r.id}">Cancel</button><div class="small muted">ref ${esc(r.payment_ref || "—")}</div>`;
      else if (r.payment_ref) act = `<span class="small muted">ref ${esc(r.payment_ref)}</span>`;
      return `<tr><td>${fmtDate(r.created_at)}</td><td><span class="pill">${BOOK_LABEL[r.status] || esc(r.status)}</span></td>
        <td>${SVC[r.service] || esc(r.service)}<div class="small muted">${esc(r.item || "")}${r.preferred_date ? " · " + esc(r.preferred_date) : ""}</div>${r.note ? `<div class="small">${esc(r.note)}</div>` : ""}</td>
        <td>${esc(r.customer_name || "—")}<div class="small muted">${esc(r.contact || "")} ${esc(r.customer_email || "")}</div></td>
        <td>${r.shop_name ? esc(r.shop_name) : `<span class="muted">Not found yet</span>`}${r.offline ? ` <span class="pill">not on Goldook</span>` : ""}<div class="small muted">${esc(r.city || "")}</div></td><td class="num">${inr(r.fee)}</td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="7" class="muted">No bookings yet.</td></tr>`) + "</tbody>";
}
function renderPartners() {
  const pend = partnerRows.filter((x) => x.status === "pending").length;
  $("partnerCount").textContent = `· ${partnerRows.length}${pend ? ` · ${pend} waiting for approval` : ""}`;
  $("partners").innerHTML = `<thead><tr><th>Applied</th><th>Status</th><th>Shop</th><th>Contact</th><th>Address</th><th>Services</th><th>BIS / GSTIN</th><th>Action</th></tr></thead><tbody>` +
    (partnerRows.length ? partnerRows.map((x) => {
      const b = (st, label, cls = "") => `<button class="btn ${cls}" data-partner="${st}" data-id="${x.user_id}">${label}</button>`;
      const act = x.status === "approved" ? b("suspended", "Suspend") : x.status === "pending" ? b("approved", "Approve", "gold") + " " + b("rejected", "Reject") : b("approved", "Approve");
      const price = [x.polish_from != null ? `polish from ${inr(x.polish_from)}` : "", x.repair_from != null ? `repair from ${inr(x.repair_from)}` : ""].filter(Boolean).join(" · ");
      return `<tr><td>${fmtDate(x.created_at)}</td><td><span class="pill">${esc(x.status)}</span></td>
        <td>${esc(x.shop_name)}<div class="small muted">${esc(x.owner_name)}</div></td>
        <td class="contact">${esc(x.phone)}<div class="small muted">${esc(x.email)}</div></td>
        <td>${esc(x.address)}<div class="small muted">${esc([x.area, x.city].filter(Boolean).join(", "))}</div></td>
        <td>${(x.services || []).map((s) => SVC[s] || esc(s)).join(", ")}<div class="small muted">${price}</div>${x.about ? `<details><summary class="small">About</summary><div class="small">${esc(x.about)}</div></details>` : ""}</td>
        <td>${esc(x.bis_reg || "—")}<div class="small muted">${esc(x.gstin || "—")}</div></td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="8" class="muted">No jewellers yet. They apply from the app: Stores → Services → Are you a jeweller?</td></tr>`) + "</tbody>";
}
async function svcNotify(event, id) { try { await db.functions.invoke("services", { body: { action: "notify", event, id } }); } catch { /* email optional */ } }
document.addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset?.book) {
    const st = t.dataset.book, id = t.dataset.id;
    let ref = null;
    if (st === "confirmed") { ref = prompt("Payment reference (how the customer paid):", "manual"); if (ref === null) return; }
    else if (!confirm("Cancel this booking? Refund any fee yourself if it was paid.")) return;
    const { error } = await db.rpc("admin_booking_mark", { p_id: id, p_status: st, p_ref: ref });
    if (error) return alert(error.message);
    if (st === "confirmed") await svcNotify("booking_confirmed", id);
    await loadServices();
  } else if (t.dataset?.assign) {
    // Give a request a jeweller: one of the approved Goldook jewellers, or a shop found offline.
    const r = bookRows.find((x) => x.id === t.dataset.assign);
    if (!r) return;
    const list = partnerRows.filter((x) => x.status === "approved" && (x.services || []).includes(r.service));
    const menu = list.map((x, i) => `${i + 1}. ${x.shop_name} (${[x.area, x.city].filter(Boolean).join(", ")})`).join("\n");
    const pick = prompt(`${SVC[r.service] || r.service} for ${r.customer_name || "the customer"} in ${r.request_city || "?"}.\n\n` +
      (list.length ? `Goldook jewellers for this service:\n${menu}\n\nType a number to pick one, or leave it empty to enter a shop that isn't on Goldook.` : "No Goldook jewellers offer this yet. Press OK to enter the shop you found."), "");
    if (pick === null) return;
    let args = { p_id: r.id };
    if (pick.trim()) {
      const x = list[Number(pick) - 1];
      if (!x) return alert("No jeweller with that number.");
      args.p_partner = x.user_id;
    } else {
      const shop = prompt("Shop name:", ""); if (!shop) return;
      const phone = prompt("Shop phone number:", ""); if (!phone) return;
      const address = prompt("Shop address:", ""); if (!address) return;
      const city = prompt("City:", r.request_city || ""); if (city === null) return;
      Object.assign(args, { p_shop: shop, p_phone: phone, p_address: address, p_city: city });
    }
    const { data: status, error } = await db.rpc("admin_booking_assign", args);
    if (error) return alert(error.message);
    await svcNotify("booking_assigned", r.id);
    alert(status === "confirmed" ? "Assigned. Booking is free, so it's confirmed: the customer has the shop's phone and address." :
      "Assigned. The customer has been told (email and phone) and can now pay the booking fee in the app to get the shop's phone and address." +
      (args.p_partner ? "" : "\n\nThis shop isn't on Goldook: once the customer pays, you'll get an email with their details to pass on to the shop."));
    await loadServices();
  } else if (t.dataset?.partner) {
    const st = t.dataset.partner, id = t.dataset.id;
    let note = null;
    if (st === "rejected" || st === "suspended") { note = prompt("Note shown to the jeweller (optional):", ""); if (note === null) return; }
    else if (!confirm("Approve this shop? It will be listed to customers.")) return;
    const { error } = await db.rpc("admin_partner_status", { p_user: id, p_status: st, p_note: note || null });
    if (error) return alert(error.message);
    if (st === "approved") await svcNotify("partner_approved", id);
    await loadServices(); loadProviders();
  }
});
$("bookFeeSave").onclick = async () => {
  const v = Number($("bookFee").value);
  if (!(v >= 0 && v <= 5000)) return alert("Enter a fee between 0 and 5000.");
  const { error } = await db.rpc("admin_booking_fee", { p_fee: v });
  if (error) return alert(error.message);
  alert(v ? `Booking fee set to ₹${v} for new bookings.` : "Booking is now free: new bookings are confirmed straight away.");
};

// ---------- Agents ----------
let agentRows = [];
const inr2 = (n) => "₹" + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
async function loadAgents() {
  const [a, p] = await Promise.all([db.rpc("admin_agents"), db.rpc("admin_agent_settings")]);
  if (a.error) { $("agents").innerHTML = `<tr><td class="err">Couldn't load: ${esc(a.error.message)}</td></tr>`; return; }
  agentRows = a.data;
  if (document.activeElement !== $("agentPct")) $("agentPct").value = p.data ?? "";
  const pend = agentRows.filter((x) => x.status === "pending").length;
  const owed = agentRows.reduce((s, x) => s + Number(x.pending || 0), 0);
  $("agentCount").textContent = `· ${agentRows.length}${pend ? ` · ${pend} waiting for approval` : ""}${owed ? ` · ${inr2(owed)} to pay` : ""}`;
  $("agents").innerHTML = `<thead><tr><th>Applied</th><th>Status</th><th>Agent</th><th>Contact</th><th>Code</th><th class="num">People</th><th>Their activity</th><th class="num">Paying</th><th class="num">Earned</th><th class="num">To pay</th><th class="num">Paid</th><th>Action</th></tr></thead><tbody>` +
    (agentRows.length ? agentRows.map((x) => {
      const b = (st, label, cls = "") => `<button class="btn ${cls}" data-agent="${st}" data-id="${x.user_id}">${label}</button>`;
      let act = x.status === "approved" ? b("suspended", "Suspend") : x.status === "pending" ? b("approved", "Approve", "gold") + " " + b("rejected", "Reject") : b("approved", "Approve");
      if (Number(x.pending) > 0) act += ` <button class="btn gold" data-agentpay="${x.user_id}" data-amt="${x.pending}" data-upi="${esc(x.upi_id || "")}" data-name="${esc(x.full_name)}">Mark paid</button>`;
      return `<tr><td>${fmtDate(x.created_at)}</td><td><span class="pill">${esc(x.status)}</span></td>
        <td>${esc(x.full_name)}<div class="small muted">${esc(x.city)}</div>${x.about ? `<details><summary class="small">About</summary><div class="small">${esc(x.about)}</div></details>` : ""}${x.admin_note ? `<div class="small muted">Note: ${esc(x.admin_note)}</div>` : ""}</td>
        <td class="contact">${esc(x.phone)}<div class="small muted">${esc(x.email)}</div><div class="small muted">UPI ${esc(x.upi_id || "not given")}</div></td>
        <td>${x.code ? `<b>${esc(x.code)}</b>` : "—"}</td><td class="num">${x.people}</td><td>${x.act_active === undefined ? '<span class="muted">—</span>' : Number(x.people) ? `<div class="actbar">${["active", "slowing", "inactive", "start"].filter((k) => Number(x["act_" + k])).map((k) => `<span class="act ${k}" title="${ACT[k]}">${x["act_" + k]} ${ACT[k].toLowerCase()}</span>`).join("")}</div>` : '<span class="muted">—</span>'}</td><td class="num">${x.paying}</td>
        <td class="num">${inr2(x.earned)}</td><td class="num"><b>${inr2(x.pending)}</b></td><td class="num">${inr2(x.paid)}</td><td>${act}</td></tr>`;
    }).join("") : `<tr><td colspan="12" class="muted">No agents yet. They apply at goldook.com/partners (choose "Agent") or in the app: Settings → Security &amp; Privacy → Goldook agent.</td></tr>`) + "</tbody>";
}
document.addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset?.agent) {
    const st = t.dataset.agent, id = t.dataset.id;
    let note = null;
    if (st === "rejected" || st === "suspended") { note = prompt("Note shown to the agent (optional):", ""); if (note === null) return; }
    else if (!confirm("Approve this agent? They get their code and can start adding people.")) return;
    const { error } = await db.rpc("admin_agent_status", { p_user: id, p_status: st, p_note: note || null });
    if (error) return alert(error.message);
    if (st === "approved") await svcNotify("agent_approved", id);
    await loadAgents();
  } else if (t.dataset?.agentpay) {
    const ref = prompt(`Pay ${inr2(t.dataset.amt)} to ${t.dataset.name}${t.dataset.upi ? ` (UPI ${t.dataset.upi})` : ""} first. Then enter the UPI / bank reference:`, "");
    if (!ref) return;
    const { data, error } = await db.rpc("admin_agent_mark_paid", { p_user: t.dataset.agentpay, p_ref: ref });
    if (error) return alert(error.message);
    alert(`Marked ${inr2(data)} as paid.`);
    await loadAgents();
  }
});
$("agentPctSave").onclick = async () => {
  const v = Number($("agentPct").value);
  if (!(v >= 0 && v <= 50)) return alert("Enter a % between 0 and 50.");
  const { error } = await db.rpc("admin_agent_pct", { p_pct: v });
  if (error) return alert(error.message);
  alert(`Agents now earn ${v}% of Goldook's income on new payments. Earlier commissions keep their old %.`);
};

function renderLeads() {
  $("leadCount").textContent = `· ${leads.length}`;
  $("leads").innerHTML = `<thead><tr><th>When</th><th>Lender</th><th>Status</th><th>Name</th><th>Contact</th><th class="num">Amount asked</th></tr></thead><tbody>` +
    (leads.length ? leads.map((l) => `<tr><td>${new Date(l.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td><td>${esc(l.lender)}</td><td><span class="pill">${esc(l.status)}</span></td><td>${esc(l.name || "—")}</td><td class="contact">${contact(l)}</td><td class="num">${l.payload?.amount ? inr(l.payload.amount) : "—"}</td></tr>`).join("")
      : `<tr><td colspan="6" class="muted">No applications yet. Loans are compare-only in phase 1, so this stays empty until Apply is switched on.</td></tr>`) + "</tbody>";
}

db.auth.onAuthStateChange((event) => { if (event === "SIGNED_IN" && $("main").hidden) start(); });
start();
// Buttons drawn as HTML strings use data-signout instead of inline onclick (the CSP blocks inline handlers).
document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("[data-signout]")) signOut(); });


// Stop the finance form from reloading the page on Enter (was an inline onsubmit).
document.getElementById("finForm")?.addEventListener("submit", (e) => e.preventDefault());


// ---------- Services: four boxes, each opens its list ----------
{
  const boxes = [...document.querySelectorAll(".svcbox")];
  const show = (id) => boxes.forEach((b) => {
    const on = b.dataset.panel === id && b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", on ? "true" : "false");
    document.getElementById("panel-" + b.dataset.panel).hidden = !on;
    if (on) document.getElementById("panel-" + b.dataset.panel).scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  boxes.forEach((b) => b.addEventListener("click", () => show(b.dataset.panel)));
  // Each box shows its section's count line ("· 12 · 3 waiting for approval"), waiting part in red.
  const sync = () => boxes.forEach((b) => {
    const c = b.querySelector(".cnt"), src = document.getElementById(c.dataset.from);
    const parts = (src?.textContent || "").replace(/^\s*·\s*/, "").split(" · ").filter(Boolean);
    const wait = parts.filter((t) => /waiting|^[1-9][0-9]* open/i.test(t)), rest = parts.filter((t) => !wait.includes(t));
    c.innerHTML = rest.map(esc).join(" · ") + wait.map((t) => `<span class="wait">${esc(t)}</span>`).join("");
  });
  const mo = new MutationObserver(sync);
  boxes.forEach((b) => { const src = document.getElementById(b.querySelector(".cnt").dataset.from); if (src) mo.observe(src, { childList: true, characterData: true, subtree: true }); });
  sync();
}
