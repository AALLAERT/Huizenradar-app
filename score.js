/* Huizenradar – filter en score. Zelfde regels als scraper/store.py (evaluate) en scraper/score.py.
   Werkt in de browser (window.HR) en in node (module.exports) voor de controle-test. */
(function (root) {
  const EPC_IDX = { "A+": 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 };
  const ONDERDELEN = ["prijs", "waarde", "ligging", "ruimte", "perceel", "energie", "slaapkamers", "kenmerken"];
  const HUISTYPES = [undefined, null, "huis", "villa", "bungalow"];
  const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));

  // voorkeuren.json + beoordelingen.json + gemeenten → profiel (zoals prefs.build_profiel)
  function profiel(vk, beo, gemeenten) {
    const f = vk.filters, w = vk.wensen, prio = {};
    for (const g of Object.keys(gemeenten || {})) prio[g] = (vk.gemeenten || {})[g] || "goed";
    for (const g of Object.keys(vk.extra_gemeenten || {})) prio[g] = (vk.gemeenten || {})[g] || "goed";
    return {
      max_prijs: f.max_prijs, min_prijs: f.min_prijs, budget: w.budget, min_slaapkamers: f.min_slaapkamers,
      bebouwing: f.bebouwing, onbekende_bebouwing_tonen: f.onbekende_bebouwing_tonen,
      min_perceel_onbekende_bebouwing: f.min_perceel_onbekende_bebouwing, min_bewoonbaar: f.min_bewoonbaar,
      min_perceel: f.min_perceel, epc_slechtst: f.epc_slechtst, optie_tonen: f.optie_tonen,
      prijs_onbekend_tonen: f.prijs_onbekend_tonen, wensen: w, gewichten: vk.gewichten,
      kenmerken: vk.kenmerken || {}, prioriteit: prio, meldingen: vk.meldingen,
      verborgen: new Set(Object.keys((beo && beo.verborgen) || {})),
      favorieten: new Set(Object.keys((beo && beo.favorieten) || {})),
    };
  }

  function filter(r, P) {
    const labels = [], reasons = [];
    if (P.verborgen.has(r.id)) reasons.push("door jou verborgen");
    if (r.dubbel_van) reasons.push("dubbele advertentie");
    if (!HUISTYPES.includes(r.type)) reasons.push(r.type);
    if (r.in_zone === false) reasons.push("buiten zoekzone");
    else if (r.in_zone == null) labels.push("check locatie");
    else if (P.prioriteit[r.gemeente] === "uit") reasons.push(`${r.gemeente} staat uit`);
    const p = r.prijs;
    if (p && p > P.max_prijs) reasons.push("te duur");
    else if (p && p < P.min_prijs) reasons.push("te goedkoop voor een huis (grond?)");
    else if (p && p > P.budget) labels.push("boven budget");
    else if (!p) { if (P.prijs_onbekend_tonen) labels.push("prijs onbekend"); else reasons.push("prijs onbekend"); }
    const b = r.bebouwing, allowed = P.bebouwing || [];
    if (b && allowed.length && !allowed.includes(b)) reasons.push(b);
    else if (!b) {
      const perc = r.perceel;
      if (!P.onbekende_bebouwing_tonen) reasons.push("bebouwing onbekend");
      else if (perc && allowed.includes("open") && perc < P.min_perceel_onbekende_bebouwing)
        reasons.push(`perceel ${perc} m² (wellicht rij- of halfopen)`);
      else labels.push("check bebouwing");
    }
    if (!(r.slpk || r.bewoonbaar || r.perceel) && r.detail) reasons.push("te weinig gegevens (project of geen woning?)");
    if (r.slpk && r.slpk < P.min_slaapkamers) reasons.push(`${r.slpk} slaapkamer(s)`);
    if (r.bewoonbaar && r.bewoonbaar < P.min_bewoonbaar) reasons.push(`${r.bewoonbaar} m² bewoonbaar`);
    if (r.perceel && r.perceel < P.min_perceel) reasons.push(`perceel ${r.perceel} m²`);
    if (r.epc_label in EPC_IDX && EPC_IDX[r.epc_label] > (EPC_IDX[P.epc_slechtst] ?? 6)) reasons.push(`EPC ${r.epc_label}`);
    if (Array.isArray(r.kenmerken))
      for (const [k, v] of Object.entries(P.kenmerken)) if (v === "moet" && !r.kenmerken.includes(k)) reasons.push(`${k} niet vermeld`);
    if (r.status === "verkocht") reasons.push("verkocht");
    else if (r.status === "optie") { if (P.optie_tonen) labels.push("in optie"); else reasons.push("in optie"); }
    if (P.favorieten.has(r.id)) labels.push("favoriet");
    return { ok: reasons.length === 0, labels, reasons };
  }

  function kenmerkenScore(r, P) {
    const want = Object.entries(P.kenmerken).filter(([, v]) => v === "plus" || v === "moet").map(([k]) => k);
    const avoid = Object.entries(P.kenmerken).filter(([, v]) => v === "min").map(([k]) => k);
    if (!Array.isArray(r.kenmerken)) {
      const have = new Set(r.kenmerken_titel || []);
      return clamp(0.5 + 0.15 * want.filter(k => have.has(k)).length - 0.25 * avoid.filter(k => have.has(k)).length);
    }
    const have = new Set(r.kenmerken);
    const pos = want.length ? want.filter(k => have.has(k)).length / want.length : 0.5;
    const neg = avoid.filter(k => have.has(k)).length;
    return clamp(0.3 + 0.7 * pos - 0.35 * neg);
  }

  function onderdelen(r, P) {
    const w = P.wensen, o = {};
    const p = r.prijs;
    if (!p) o.prijs = 0.4;
    else if (p <= w.ideale_prijs) o.prijs = 1;
    else if (p <= w.budget) o.prijs = 1 - 0.4 * (p - w.ideale_prijs) / Math.max(1, w.budget - w.ideale_prijs);
    else o.prijs = clamp(0.6 - 0.5 * (p - w.budget) / Math.max(1, P.max_prijs - w.budget), 0.05);
    const wa = r.waarde || {};
    if (wa.verschil != null) o.waarde = clamp(0.5 + (wa.zeker ? wa.verschil : wa.verschil * 0.5) / 0.30);
    else o.waarde = 0.5;
    o.ligging = { favoriet: 1, goed: 0.65, minder: 0.3, uit: 0 }[P.prioriteit[r.gemeente || ""]] ?? 0.4;
    if (r.bewoonbaar && w.bewoonbaar) {
      const q = r.bewoonbaar / w.bewoonbaar;
      o.ruimte = q >= 1 ? 1 : (q >= 0.6 ? 0.2 + 0.8 * (q - 0.6) / 0.4 : 0.1);
    } else o.ruimte = 0.5;
    if (r.perceel && w.perceel) {
      const q = r.perceel / w.perceel;
      o.perceel = q >= 1 ? 1 : (q >= 0.4 ? 0.3 + 0.7 * (q - 0.4) / 0.6 : 0.15);
    } else o.perceel = 0.5;
    if (r.epc_label in EPC_IDX) o.energie = clamp(1 - 0.2 * Math.max(0, EPC_IDX[r.epc_label] - (EPC_IDX[w.epc] ?? 3)));
    else o.energie = 0.5;
    if (r.slpk) o.slaapkamers = r.slpk >= w.slaapkamers ? 1 : (r.slpk === w.slaapkamers - 1 ? 0.6 : 0.2);
    else o.slaapkamers = 0.5;
    o.kenmerken = kenmerkenScore(r, P);
    return o;
  }

  function score(r, P) {
    const o = onderdelen(r, P), g = P.gewichten;
    const tot = ONDERDELEN.reduce((s, k) => s + (g[k] || 0), 0);
    // zelfde afronding als Python (bankiers-afronding is hier niet nodig: .5 komt quasi nooit voor)
    const sc = tot ? Math.round(100 * ONDERDELEN.reduce((s, k) => s + (g[k] || 0) * o[k], 0) / tot) : 50;
    return { score: sc, onderdelen: o };
  }

  const api = { profiel, filter, score, onderdelen, EPC_IDX, ONDERDELEN };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HR = api;
})(typeof window !== "undefined" ? window : globalThis);
