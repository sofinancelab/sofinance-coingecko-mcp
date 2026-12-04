import { FEE_DISCLAIMER } from "../constants.js";
import { buildHandoff } from "../engine/handoff.js";
import { optimizeRanges } from "../engine/optimizer.js";
import { sessionSnapshot } from "../engine/session.js";
import { createRuntime } from "../runtime.js";

async function main(): Promise<void> {
  const runtime = createRuntime();
  const session = sessionSnapshot(runtime.now());
  console.log(`source ${runtime.source}`);
  console.log(`session ${session.session} ${session.label} at ${session.at}`);

  const listed = await runtime.client.listSameStockPools("SPCX", 8);
  if (listed.dataSource === "fixture") throw new Error("Smoke must read live market data");
  if (listed.pools.length === 0) throw new Error(listed.note);
  console.log(`SPCX same-stock pools ${listed.pools.length} (scanned ${listed.scanned})`);
  for (const pool of listed.pools) {
    console.log(
      `  ${pool.dexLabel} ${pool.poolAddress} price=${pool.price ?? "n/a"} vol24h=${pool.volume24hUsd ?? "n/a"} depth=${pool.reserveUsd ?? "n/a"} fee=${pool.feeTierPct ?? "n/a"}`,
    );
  }

  const top = listed.pools[0];
  if (!top) throw new Error("Missing SPCX pool");
  const series = await runtime.client.getOhlcv(top.poolAddress, "hour", 48);
  if (series.candles.length < 5) throw new Error(`OHLCV returned ${series.candles.length} candles`);
  const last = series.candles[series.candles.length - 1];
  if (!last) throw new Error("Missing last candle");
  console.log(
    `ohlcv ${series.priceBasis} ${series.volumeBasis} candles=${series.candles.length} lastClose=${last.close} lastTs=${last.timestamp}`,
  );

  const optimization = optimizeRanges({
    candles: series.candles,
    spotPrice: top.price,
    now: runtime.now(),
    timeframe: "hour",
    poolAddress: top.poolAddress,
    dataSource: series.dataSource,
    volumeBasis: series.volumeBasis,
  });
  const recommendation = optimization.recommendation;
  if (!recommendation) throw new Error("No range recommendation");
  if (recommendation.rationale.includes(FEE_DISCLAIMER) === false) throw new Error("Missing disclaimer");
  console.log(
    `range ${recommendation.label} ${recommendation.lowerPrice.toFixed(6)}–${recommendation.upperPrice.toFixed(6)} coverage=${(recommendation.timeInRange * 100).toFixed(1)}% score=${recommendation.sessionAwareScore.toFixed(3)}`,
  );

  const handoff = buildHandoff({
    poolAddress: top.poolAddress,
    dexId: top.dexId,
    dexLabel: top.dexLabel,
    symbol: top.rootSymbol,
    poolName: top.name,
    lowerPrice: recommendation.lowerPrice,
    upperPrice: recommendation.upperPrice,
    rangeWidthPct: recommendation.widthPct,
    session: optimization.currentSession,
    rationale: recommendation.rationale,
  });
  console.log(`link ${handoff.deepLink}`);

  try {
    const nvda = await runtime.client.listSameStockPools("NVDA", 6);
    console.log(`NVDA same-stock pools ${nvda.pools.length}`);
    for (const pool of nvda.pools) console.log(`  ${pool.name} ${pool.dexLabel} ${pool.poolAddress}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "NVDA lookup failed";
    console.log(`NVDA lookup skipped after the SPCX read: ${message}`);
  }

  const remote = await runtime.sofinance.listTools();
  const remoteNames = new Set(remote.map((tool) => tool.name));
  for (const name of ["positions_list", "position_get_range_status", "lp_open_prepare", "lp_add_prepare", "lp_withdraw_prepare", "tx_status"]) {
    if (!remoteNames.has(name)) throw new Error(`SoFinance MCP is missing ${name}`);
  }
  console.log(`sofinance mcp tools ${remote.length} (read-only tools/list, no transaction sent)`);

  console.log(`SMOKE OK. ${FEE_DISCLAIMER}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Smoke failed";
  console.error(`SMOKE FAILED: ${message}`);
  process.exitCode = 1;
});
