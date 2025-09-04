import React, { useMemo, useState } from "react";

/**
 * DCF Valuation App (pure JS, CRA-friendly)
 * - 11 GICS sectors (includes Real Estate)
 * - Tries Yahoo Finance (^TNX for risk-free, sector ETF beta). If blocked → static fallback.
 * - 3-scenario DCF with year-by-year cashflows
 * - Fully guarded math (no TS syntax, no crashes on bad inputs)
 */

export default function ValuationApp() {
  // ---------- Inputs ----------
  const [sector, setSector] = useState("Information Technology");
  const [revenue, setRevenue] = useState(1_000_000);
  const [marginPct, setMarginPct] = useState(20); // %
  const [growthBasePct, setGrowthBasePct] = useState(8); // %
  const [years, setYears] = useState(5);
  const [riskAversion, setRiskAversion] = useState("Medium"); // Low | Medium | High

  // ---------- State ----------
  const [usedRates, setUsedRates] = useState(null); // { beta, rf, erp, discountRate, source }
  const [results, setResults] = useState(null);     // scenario outputs
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // ---------- Config: sectors → representative ETFs (Yahoo tickers) ----------
  // (Keys match dropdown labels exactly to avoid mismatches)
  const sectorETF = {
    "Information Technology": "XLK",
    "Healthcare": "XLV",
    "Consumer Discretionary": "XLY",
    "Consumer Staples": "XLP",
    "Energy": "XLE",
    "Financials": "XLF",
    "Industrials": "XLI",
    "Materials": "XLB",
    "Real Estate": "VNQ",
    "Utilities": "XLU",
    "Communication Services": "XLC",
  };

  // ---------- Fallback assumptions ----------
  const fallback = useMemo(
    () => ({
      erp: 0.055,   // equity risk premium
      rf: 0.042,    // risk-free (approx US 10Y)
      betaByETF: {
        XLK: 1.25, XLV: 0.85, XLY: 1.15, XLP: 0.65, XLE: 1.30,
        XLF: 1.05, XLI: 1.05, XLB: 1.10, VNQ: 1.05, XLU: 0.55, XLC: 1.10,
      },
    }),
    []
  );

  // ---------- Helpers: formatting ----------
  const fmt = (n) =>
    isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "—";

  // ---------- Fetch live inputs (guarded) ----------
  async function fetchLiveAssumptions(etfTicker) {
    async function getRiskFree() {
      // ^TNX is the 10-year yield *10 (e.g., 41.23 ≈ 4.123%)
      const url = "https://query1.finance.yahoo.com/v7/finance/quote?symbols=%5ETNX";
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error("rf fetch failed");
      const data = await res.json();
      const px = data && data.quoteResponse && data.quoteResponse.result &&
                 data.quoteResponse.result[0] && data.quoteResponse.result[0].regularMarketPrice;
      if (typeof px !== "number") throw new Error("rf missing");
      return px / 1000; // 41.23 -> 0.04123 (≈ 4.123%)
    }

    async function getBeta(ticker) {
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${ticker}?modules=defaultKeyStatistics`;
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error("beta fetch failed");
      const data = await res.json();
      const beta = data &&
        data.quoteSummary && data.quoteSummary.result &&
        data.quoteSummary.result[0] &&
        data.quoteSummary.result[0].defaultKeyStatistics &&
        data.quoteSummary.result[0].defaultKeyStatistics.beta &&
        data.quoteSummary.result[0].defaultKeyStatistics.beta.raw;
      if (typeof beta !== "number") throw new Error("beta missing");
      return beta;
    }

    try {
      const [rfLive, betaLive] = await Promise.all([getRiskFree(), getBeta(etfTicker)]);
      return { rf: rfLive, beta: betaLive, erp: fallback.erp, source: "live" };
    } catch (_e) {
      // Fallback to static assumptions (never crash)
      const betaFallback = fallback.betaByETF[etfTicker] != null ? fallback.betaByETF[etfTicker] : 1.0;
      return { rf: fallback.rf, beta: betaFallback, erp: fallback.erp, source: "fallback" };
    }
  }

  function riskAdjustmentDelta(profile) {
    if (profile === "Low") return -0.005; // -0.5%
    if (profile === "High") return 0.005; // +0.5%
    return 0.0;                          // Medium
  }

  // Core DCF (with guards so it never throws)
  function runDCF(discountRate) {
    // Convert % → decimals
    const gBear = Math.max(-0.9, (Number(growthBasePct) - 3) / 100); // clamp to avoid silly negatives
    const gBase = Number(growthBasePct) / 100;
    const gBull = (Number(growthBasePct) + 3) / 100;

    const scenarios = [
      { name: "Conservative", g: gBear },
      { name: "Base", g: gBase },
      { name: "Aggressive", g: gBull },
    ];

    const margin = Number(marginPct) / 100;
    const horizon = Math.max(1, Math.min(30, Number(years) || 5)); // 1..30 yrs
    const startRev = Math.max(0, Number(revenue) || 0);

    return scenarios.map((s) => {
      let rev = startRev;
      const rows = [];
      let pvSum = 0;

      for (let t = 1; t <= horizon; t++) {
        rev = rev * (1 + s.g);
        const fcf = rev * margin;
        const pv = fcf / Math.pow(1 + discountRate, t);
        pvSum += isFinite(pv) ? pv : 0;
        rows.push({
          year: t,
          revenue: isFinite(rev) ? rev : 0,
          fcf: isFinite(fcf) ? fcf : 0,
          pv: isFinite(pv) ? pv : 0,
        });
      }

      // Terminal value with guard: if discountRate <= g, cap spread to small positive to avoid /0 or negative
      const lastFCF = rows.length ? rows[rows.length - 1].fcf : startRev * margin;
      // Cap growth to 5% max
      const gCapped = Math.min(s.g, 0.05);
      // Ensure spread is at least 0.5% to avoid divide-by-zero
      const spread = Math.max(0.005, discountRate - gCapped);
      const tv = (lastFCF * (1 + gCapped)) / spread;
      const pvTV = tv / Math.pow(1 + discountRate, horizon);
      const ev = pvSum + (isFinite(pvTV) ? pvTV : 0);

      return { ...s, rows, tv, pvTV, ev };
    });
  }

  async function handleCalculate() {
    setErrorMsg("");
    setResults(null);
    setUsedRates(null);

    try {
      const etf = sectorETF[sector] || "SPY";
      const live = await fetchLiveAssumptions(etf);
      const adj = riskAdjustmentDelta(riskAversion);
      const discountRate = Math.max(0.001, (live.rf || 0) + (live.beta || 1) * (live.erp || 0.05) + adj);

      const dcf = runDCF(discountRate);

      setUsedRates({
        beta: live.beta,
        rf: live.rf,
        erp: live.erp,
        discountRate,
        source: live.source,
      });
      setResults(dcf);
    } catch (e) {
      setErrorMsg("Unexpected error during valuation. Please try again.");
    }
  }

  const sectors = Object.keys(sectorETF);

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <h1 className="text-2xl font-bold">DCF Valuation App</h1>

      {/* Inputs */}
      <div className="grid md:grid-cols-2 gap-4 bg-white p-4 rounded-2xl shadow">
        <div>
          <label className="block text-sm font-semibold mb-1">Industry (GICS Sector)</label>
          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="w-full border rounded p-2"
          >
            {sectors.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <p className="text-xs text-gray-500 mt-1">ETF used for beta: {sectorETF[sector]}</p>
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1">Starting Revenue ($)</label>
          <input
            type="number"
            value={revenue}
            onChange={(e) => setRevenue(Number(e.target.value))}
            className="w-full border rounded p-2"
          />
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1">Profit Margin (%)</label>
          <input
            type="number"
            value={marginPct}
            onChange={(e) => setMarginPct(Number(e.target.value))}
            className="w-full border rounded p-2"
          />
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1">Base Growth Rate (%)</label>
          <input
            type="number"
            value={growthBasePct}
            onChange={(e) => setGrowthBasePct(Number(e.target.value))}
            className="w-full border rounded p-2"
          />
          <p className="text-xs text-gray-500 mt-1">Scenarios: Base ± 3 percentage points.</p>
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1">Forecast Horizon (Years)</label>
          <input
            type="number"
            value={years}
            onChange={(e) => setYears(Number(e.target.value))}
            className="w-full border rounded p-2"
          />
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1">Risk Aversion</label>
          <select
            value={riskAversion}
            onChange={(e) => setRiskAversion(e.target.value)}
            className="w-full border rounded p-2"
          >
            <option>Low</option>
            <option>Medium</option>
            <option>High</option>
          </select>
          <p className="text-xs text-gray-500 mt-1">Adjusts discount rate by -0.5% / 0% / +0.5%.</p>
        </div>

        <div className="md:col-span-2">
          <button
            onClick={handleCalculate}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 rounded-xl"
          >
            Calculate Valuation
          </button>
        </div>
      </div>

      {/* Errors */}
      {errorMsg && (
        <div className="bg-red-50 text-red-700 p-3 rounded-xl border border-red-200">
          {errorMsg}
        </div>
      )}

      {/* Results */}
      {usedRates && results && (
        <div className="bg-white p-4 rounded-2xl shadow space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-semibold">Valuation Results</h2>
            <span
              className={`text-xs px-2 py-1 rounded-full ${
                usedRates.source === "live"
                  ? "bg-green-100 text-green-700"
                  : "bg-amber-100 text-amber-700"
              }`}
            >
              {usedRates.source === "live" ? "Live market inputs" : "Fallback assumptions"}
            </span>
          </div>

          {/* Discount rate summary */}
          <div className="text-sm">
            r = R<sub>f</sub> + β × ERP {`→ `}
            {(usedRates.rf * 100).toFixed(2)}% + {usedRates.beta.toFixed(2)} ×{" "}
            {(usedRates.erp * 100).toFixed(2)}% &nbsp; | &nbsp;
            Risk adj: {(riskAdjustmentDelta(riskAversion) * 100).toFixed(1)}% &nbsp; | &nbsp;
            <strong>Discount rate: {(usedRates.discountRate * 100).toFixed(2)}%</strong>
          </div>

          {/* Quick cards */}
          <div className="grid md:grid-cols-3 gap-3">
            {results.map((s) => (
              <div key={s.name} className="border rounded-xl p-3">
                <div className="text-sm text-gray-500">{s.name} Case</div>
                <div className="text-lg font-bold">${fmt(s.ev)}</div>
              </div>
            ))}
          </div>

          {/* Full breakdown */}
          <button
            className="text-blue-600 underline"
            onClick={() => setShowBreakdown((v) => !v)}
          >
            {showBreakdown ? "Hide Full Breakdown" : "Show Full Breakdown"}
          </button>

          {showBreakdown && (
            <div className="space-y-6">
              {results.map((s) => (
                <section key={s.name} className="border rounded-xl overflow-hidden">
                  <div className="px-3 py-2 bg-gray-50 font-semibold">{s.name} Case</div>
                  <div className="p-3">
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-sm border">
                        <thead>
                          <tr>
                            <th className="border px-2 py-1 text-left">Year</th>
                            <th className="border px-2 py-1 text-right">Revenue ($)</th>
                            <th className="border px-2 py-1 text-right">FCF ($)</th>
                            <th className="border px-2 py-1 text-right">Present Value ($)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {s.rows.map((r) => (
                            <tr key={r.year}>
                              <td className="border px-2 py-1">{r.year}</td>
                              <td className="border px-2 py-1 text-right">{fmt(r.revenue)}</td>
                              <td className="border px-2 py-1 text-right">{fmt(r.fcf)}</td>
                              <td className="border px-2 py-1 text-right">{fmt(r.pv)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="mt-2 text-sm">
                      <div>Terminal Value (TV): ${fmt(s.tv)}</div>
                      <div>Discounted TV: ${fmt(s.pvTV)}</div>
                      <div className="font-semibold">Enterprise Value (EV): ${fmt(s.ev)}</div>
                    </div>
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
