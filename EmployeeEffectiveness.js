// ==UserScript==
// @name         Torn Company Role Recommender (API v2, Manual Key)
// @namespace    https://www.torn.com/
// @version      2.0.0
// @description  Torn company helper: recommends best job position for each employee using API v2 company/employees + company/positions and the official effectiveness formula.
// @match        https://www.torn.com/*
// @icon         https://www.torn.com/images/v2/favicon.ico
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.torn.com
// ==/UserScript==

/*****************************************************************
 *  Author: Vade717
 *
 * USER: PUT YOUR API KEY BELOW
 *
 * Paste your LIMITED ACCESS Torn API key between the quotes below.
 *
 * - Never share your API key.
 ******************************************************************/
const TORN_API_KEY = ""; //  <====== PASTE YOUR KEY HERE BETWEEN QUOTES

(() => {
  "use strict";

  /**********************
   * SETTINGS
   **********************/
  const STORE = {
    uiPos: "tcrr_uiPos_v2_r2",
    minimized: "tcrr_min_v2_r2",
  };

  const API_V2_BASE = "https://api.torn.com/v2";
  const DEFAULT_POS = { top: 120, left: 20 };

  /**********************
   * HELPERS
   **********************/
  function safeJsonParse(raw, fallback) {
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function loadPos() {
    const raw = GM_getValue(STORE.uiPos, "");
    if (!raw) return DEFAULT_POS;
    const p = safeJsonParse(raw, DEFAULT_POS);
    if (p && typeof p.top === "number" && typeof p.left === "number") return p;
    return DEFAULT_POS;
  }

  function savePos(p) {
    GM_setValue(STORE.uiPos, JSON.stringify(p));
  }

  function setStatus(msg, isError = false) {
    statusEl.textContent = msg;
    statusEl.style.color = isError ? "#ff6b6b" : "#86efac";
  }

  function log2(x) {
    return Math.log(x) / Math.log(2);
  }

  // Official formula (as used widely in Torn tooling):
  // efficiency = floor( min(45, (45/req) * stat) + max(0, 5 * log2(stat/req)) )
  function efficiencyForOneStat(stat, req) {
    if (!req || req <= 0) return 0;
    if (!stat || stat <= 0) return 0;

    const linear = Math.min(45, (45 / req) * stat);
    const ratio = stat / req;
    const bonus = ratio > 1 ? 5 * log2(ratio) : 0;
    return Math.floor(linear + Math.max(0, bonus));
  }

  function normalizeStatName(x) {
    const s = String(x || "").toLowerCase().trim();

    // v2 employee fields: manual_labor, intelligence, endurance
    if (s === "manual_labor" || s === "manual" || s === "man" || s === "ml") return "manual_labor";
    if (s === "intelligence" || s === "intel" || s === "int" || s === "iq") return "intelligence";
    if (s === "endurance" || s === "endur" || s === "end") return "endurance";

    // sometimes APIs use spaces/case
    if (s.includes("manual")) return "manual_labor";
    if (s.includes("intel")) return "intelligence";
    if (s.includes("endur")) return "endurance";

    return null;
  }

  function employeeStats(emp) {
    // v2 employees endpoint (per your screenshot) includes these directly
    return {
      manual_labor: Number(emp.manual_labor || 0),
      intelligence: Number(emp.intelligence || 0),
      endurance: Number(emp.endurance || 0),
    };
  }

  function statsString(s) {
    return `MAN ${Math.round(s.manual_labor)} / INT ${Math.round(s.intelligence)} / END ${Math.round(s.endurance)}`;
  }

  // Parse position requirements from the v2 /company/{id}/positions payload.
  // Different tools expose slightly different shapes, so we support several.
  function positionRequirements(pos) {
    // Goal return:
    // { primary: { stat: "manual_labor", required: 123 }, secondary: { stat: "intelligence", required: 456 } }

    // Shape A: primary_stat + primary_required, secondary_stat + secondary_required
    if (pos.primary_stat || pos.secondary_stat) {
      const pStat = normalizeStatName(pos.primary_stat);
      const sStat = normalizeStatName(pos.secondary_stat);
      const pReq = Number(pos.primary_required ?? pos.primary_req ?? 0);
      const sReq = Number(pos.secondary_required ?? pos.secondary_req ?? 0);
      if (pStat && sStat && pReq > 0 && sReq > 0) {
        return { primary: { stat: pStat, required: pReq }, secondary: { stat: sStat, required: sReq } };
      }
    }

    // Shape B: primary { stat, required }, secondary { stat, required }
    if (pos.primary && pos.secondary) {
      const pStat = normalizeStatName(pos.primary.stat ?? pos.primary.name ?? pos.primary.type);
      const sStat = normalizeStatName(pos.secondary.stat ?? pos.secondary.name ?? pos.secondary.type);
      const pReq = Number(pos.primary.required ?? pos.primary.req ?? pos.primary.value ?? 0);
      const sReq = Number(pos.secondary.required ?? pos.secondary.req ?? pos.secondary.value ?? 0);
      if (pStat && sStat && pReq > 0 && sReq > 0) {
        return { primary: { stat: pStat, required: pReq }, secondary: { stat: sStat, required: sReq } };
      }
    }

    // Shape C: required_stats object with two entries
    if (pos.required_stats && typeof pos.required_stats === "object") {
      const entries = Object.entries(pos.required_stats)
        .map(([k, v]) => ({ stat: normalizeStatName(k), required: Number(v) || 0 }))
        .filter((x) => x.stat && x.required > 0);

      if (entries.length >= 2) {
        return { primary: entries[0], secondary: entries[1] };
      }
    }

    // Shape D: "requirements" array like [{type:"manual_labor", value:123}, ...]
    if (Array.isArray(pos.requirements)) {
      const entries = pos.requirements
        .map((r) => ({
          stat: normalizeStatName(r.stat ?? r.type ?? r.name),
          required: Number(r.required ?? r.value ?? r.amount ?? 0),
        }))
        .filter((x) => x.stat && x.required > 0);

      if (entries.length >= 2) return { primary: entries[0], secondary: entries[1] };
    }

    return null;
  }

  function computeEffectivenessForPosition(empStats, posReq) {
    const p = efficiencyForOneStat(empStats[posReq.primary.stat], posReq.primary.required);
    const s = efficiencyForOneStat(empStats[posReq.secondary.stat], posReq.secondary.required);
    return p + s;
  }

  function asObjectValues(maybeObj) {
    if (!maybeObj) return [];
    if (Array.isArray(maybeObj)) return maybeObj;
    if (typeof maybeObj === "object") return Object.values(maybeObj);
    return [];
  }

  async function apiV2(path, key) {
    // path is everything after /v2/, WITHOUT leading slash
    const url = `${API_V2_BASE}/${path}${path.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}&comment=${encodeURIComponent("TM-RoleRec-v2")}`;
    const res = await fetch(url, { credentials: "omit" });
    const data = await res.json();
    if (data?.error) throw new Error(`API error ${data.error.code}: ${data.error.error}`);
    return data;
  }

  /**********************
   * UI
   **********************/
  const ui = document.createElement("div");
  ui.id = "tcrr_v2_box";
  ui.style.position = "fixed";
  ui.style.zIndex = "999999";
  ui.style.width = "480px";
  ui.style.maxWidth = "96vw";
  ui.style.background = "rgba(17, 24, 39, 0.92)";
  ui.style.border = "1px solid rgba(148, 163, 184, 0.35)";
  ui.style.borderRadius = "12px";
  ui.style.boxShadow = "0 10px 25px rgba(0,0,0,0.35)";
  ui.style.color = "#e5e7eb";
  ui.style.fontFamily = "system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif";
  ui.style.backdropFilter = "blur(6px)";

  const initialPos = loadPos();
  ui.style.top = `${initialPos.top}px`;
  ui.style.left = `${initialPos.left}px`;

  const header = document.createElement("div");
  header.style.padding = "10px 12px";
  header.style.cursor = "move";
  header.style.display = "flex";
  header.style.alignItems = "center";
  header.style.justifyContent = "space-between";
  header.style.borderBottom = "1px solid rgba(148, 163, 184, 0.25)";
  header.style.gap = "10px";

  const titleEl = document.createElement("div");
  titleEl.textContent = "Company Role Recommender (v2)";
  titleEl.style.fontWeight = "700";
  titleEl.style.fontSize = "14px";

  const btnWrap = document.createElement("div");
  btnWrap.style.display = "flex";
  btnWrap.style.gap = "6px";

  const mkBtn = (txt) => {
    const b = document.createElement("button");
    b.textContent = txt;
    b.style.border = "1px solid rgba(148, 163, 184, 0.35)";
    b.style.background = "rgba(31, 41, 55, 0.9)";
    b.style.color = "#e5e7eb";
    b.style.borderRadius = "10px";
    b.style.padding = "6px 8px";
    b.style.fontSize = "12px";
    b.style.cursor = "pointer";
    return b;
  };

  const btnMin = mkBtn("–");
  const btnRefresh = mkBtn("Refresh");
  const btnClose = mkBtn("x");
  btnWrap.appendChild(btnMin);
  btnWrap.appendChild(btnRefresh);
  btnWrap.appendChild(btnClose);

  header.appendChild(titleEl);
  header.appendChild(btnWrap);

  const body = document.createElement("div");
  body.style.padding = "10px 12px";

  const statusEl = document.createElement("div");
  statusEl.style.fontSize = "12px";
  statusEl.style.marginBottom = "10px";

  const hintEl = document.createElement("div");
  hintEl.style.fontSize = "11px";
  hintEl.style.opacity = "0.9";
  hintEl.style.marginBottom = "10px";
  hintEl.innerHTML =
    `API key is set in the script at <b>TORN_API_KEY</b> (top of file).<br>` +
    `This uses <b>API v2</b> endpoints: <code>/v2/company/{id}/employees</code> and <code>/v2/company/{id}/positions</code>.`;

  const toolsEl = document.createElement("div");
  toolsEl.style.display = "flex";
  toolsEl.style.gap = "8px";
  toolsEl.style.flexWrap = "wrap";
  toolsEl.style.marginBottom = "10px";

  const chkOnlyMismatches = document.createElement("input");
  chkOnlyMismatches.type = "checkbox";
  chkOnlyMismatches.checked = true;
  chkOnlyMismatches.id = "tcrr_only_mismatch";

  const lblOnly = document.createElement("label");
  lblOnly.htmlFor = chkOnlyMismatches.id;
  lblOnly.style.fontSize = "12px";
  lblOnly.style.cursor = "pointer";
  lblOnly.style.userSelect = "none";
  lblOnly.textContent = "Show only employees whose best role differs from current";

  toolsEl.appendChild(chkOnlyMismatches);
  toolsEl.appendChild(lblOnly);

  const resultsEl = document.createElement("div");
  resultsEl.style.fontSize = "12px";
  resultsEl.style.maxHeight = "56vh";
  resultsEl.style.overflow = "auto";
  resultsEl.style.borderTop = "1px solid rgba(148, 163, 184, 0.25)";
  resultsEl.style.paddingTop = "10px";

  body.appendChild(statusEl);
  body.appendChild(hintEl);
  body.appendChild(toolsEl);
  body.appendChild(resultsEl);

  ui.appendChild(header);
  ui.appendChild(body);
  document.body.appendChild(ui);

  // Minimize state
  const wasMin = GM_getValue(STORE.minimized, false);
  if (wasMin) {
    hintEl.style.display = "none";
    toolsEl.style.display = "none";
    statusEl.style.display = "none";
    resultsEl.style.display = "none";
  }

  btnMin.addEventListener("click", () => {
    const nowMin = hintEl.style.display !== "none";
    hintEl.style.display = nowMin ? "none" : "block";
    toolsEl.style.display = nowMin ? "none" : "flex";
    statusEl.style.display = nowMin ? "none" : "block";
    resultsEl.style.display = nowMin ? "none" : "block";
    GM_setValue(STORE.minimized, nowMin);
  });

  btnClose.addEventListener("click", () => ui.remove());

  // Dragging
  let dragging = false;
  let sx = 0, sy = 0, sl = 0, st = 0;

  header.addEventListener("mousedown", (e) => {
    dragging = true;
    sx = e.clientX;
    sy = e.clientY;
    sl = ui.offsetLeft;
    st = ui.offsetTop;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    const left = Math.max(0, Math.min(window.innerWidth - ui.offsetWidth, sl + dx));
    const top = Math.max(0, Math.min(window.innerHeight - 40, st + dy));
    ui.style.left = `${left}px`;
    ui.style.top = `${top}px`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    savePos({ left: ui.offsetLeft, top: ui.offsetTop });
  });

  /**********************
   * RENDERING
   **********************/
  function renderTable(rows) {
    const table = document.createElement("table");
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";

    const thead = document.createElement("thead");
    const trh = document.createElement("tr");

    const headers = ["Employee", "Current", "Best", "Best Eff", "Δ Eff", "Work Stats"];
    for (const h of headers) {
      const th = document.createElement("th");
      th.textContent = h;
      th.style.textAlign = "left";
      th.style.padding = "6px 4px";
      th.style.fontSize = "11px";
      th.style.opacity = "0.85";
      th.style.borderBottom = "1px solid rgba(148, 163, 184, 0.25)";
      trh.appendChild(th);
    }

    thead.appendChild(trh);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");

    for (const r of rows) {
      const tr = document.createElement("tr");
      tr.style.borderBottom = "1px solid rgba(148, 163, 184, 0.12)";

      const td = (t) => {
        const c = document.createElement("td");
        c.textContent = t ?? "-";
        c.style.padding = "6px 4px";
        return c;
      };

      tr.appendChild(td(r.name));
      tr.appendChild(td(r.current || "-"));
      tr.appendChild(td(r.best || "-"));
      tr.appendChild(td(r.bestEff != null ? String(r.bestEff) : "-"));
      tr.appendChild(td(r.deltaEff != null ? String(r.deltaEff) : "-"));
      tr.appendChild(td(r.statsStr || "-"));

      tbody.appendChild(tr);
    }

    table.appendChild(tbody);

    resultsEl.innerHTML = "";
    resultsEl.appendChild(table);
  }

  /**********************
   * MAIN
   **********************/
  async function refresh() {
    const key = String(TORN_API_KEY || "").trim();

    if (!key) {
      resultsEl.innerHTML = "";
      setStatus('No API key set. Edit script: const TORN_API_KEY = "..."', true);
      return;
    }

    try {
      setStatus("Loading your company info (v2)…", false);

      // 1) Get company ID from /v2/user?selections=job
      const user = await apiV2("user?selections=job", key);
      const companyId =
        user?.job?.company_id ??
        user?.job?.companyID ??
        user?.job?.company ??
        user?.job?.id;

      if (!companyId) throw new Error("Could not find company_id in /v2/user job response.");

      // 2) Fetch employees & positions via v2 endpoints
      setStatus("Loading employees…", false);
      const employeesResp = await apiV2(`company/${companyId}/employees`, key);

      setStatus("Loading positions…", false);
      const positionsResp = await apiV2(`company/${companyId}/positions`, key);

      const employees = asObjectValues(employeesResp.employees);
      const positions = asObjectValues(positionsResp.positions);

      if (!employees.length) throw new Error("No employees returned by /v2/company/{id}/employees.");
      if (!positions.length) throw new Error("No positions returned by /v2/company/{id}/positions.");

      // Build position requirement map
      const positionReqs = [];
      for (const pos of positions) {
        const req = positionRequirements(pos);
        if (!req) continue;
        positionReqs.push({
          name: pos.name || pos.position || pos.title || "Unknown Position",
          req,
        });
      }

      if (!positionReqs.length) {
        throw new Error(
          "Could not parse position requirements from /positions. The endpoint format may differ for your company type."
        );
      }

      // Score each employee across all positions
      const rows = [];
      for (const emp of employees) {
        const name = emp.name || emp.username || emp.playername || `User ${emp.id || ""}`.trim();
        const current = emp.position || emp.position_name || emp.role || emp.job || "";

        const s = employeeStats(emp);
        const hasStats = (s.manual_labor + s.intelligence + s.endurance) > 0;
        const sStr = hasStats ? statsString(s) : "(No work stats in employees payload)";

        let bestName = null;
        let bestEff = null;

        // If employees endpoint already provides an effectiveness object for their CURRENT position, capture it
        // (Not required for recommendations, but useful for Δ Eff)
        let curEff = null;
        if (emp.effectiveness && typeof emp.effectiveness === "object") {
          // common field possibilities
          curEff = Number(emp.effectiveness.total ?? emp.effectiveness.effectiveness ?? emp.effectiveness.value);
          if (!Number.isFinite(curEff)) curEff = null;
        }

        if (hasStats) {
          for (const pr of positionReqs) {
            const eff = computeEffectivenessForPosition(s, pr.req);
            if (bestEff == null || eff > bestEff) {
              bestEff = eff;
              bestName = pr.name;
            }
          }
        }

        // If we couldn't read current effectiveness from payload, compute it if we can match current position name
        if (curEff == null && hasStats && current) {
          const match = positionReqs.find((p) => String(p.name).toLowerCase() === String(current).toLowerCase());
          if (match) curEff = computeEffectivenessForPosition(s, match.req);
        }

        const deltaEff = bestEff != null && curEff != null ? bestEff - curEff : null;

        rows.push({
          name,
          current,
          best: bestName,
          bestEff,
          deltaEff,
          statsStr: sStr,
          mismatch: bestName && current ? String(bestName).toLowerCase() !== String(current).toLowerCase() : true,
        });
      }

      // Filter if requested
      const onlyMismatch = chkOnlyMismatches.checked;
      const shown = onlyMismatch ? rows.filter((r) => r.mismatch) : rows;

      // Sort by biggest improvement first, then bestEff
      shown.sort((a, b) => (b.deltaEff ?? b.bestEff ?? -1) - (a.deltaEff ?? a.bestEff ?? -1));

      renderTable(shown);

      setStatus(
        `Done. Showing ${shown.length} / ${rows.length} employees. (Toggle mismatch filter to show all.)`,
        false
      );
    } catch (e) {
      resultsEl.innerHTML = "";
      setStatus(String(e?.message || e), true);
    }
  }

  btnRefresh.addEventListener("click", refresh);
  chkOnlyMismatches.addEventListener("change", refresh);

  // Run once on load (won't do anything without a key)
  refresh();
})();
