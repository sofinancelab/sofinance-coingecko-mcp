import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, sourceLabel } from "./config.js";
import { createMarketData } from "./data/client.js";
import { loadEnvFile } from "./env.js";
import { SoFinanceClient } from "./sofinance/client.js";
import type { MarketData } from "./types.js";

export interface Runtime {
  client: MarketData;
  source: string;
  now: () => Date;
  env: NodeJS.ProcessEnv;
  sofinance: SoFinanceClient;
}

export function createRuntime(): Runtime {
  const moduleDir = fileURLToPath(new URL(".", import.meta.url));
  loadEnvFile(resolve(process.cwd(), ".env"));
  loadEnvFile(resolve(moduleDir, "..", ".env"));
  const config = loadConfig();
  return {
    client: createMarketData(),
    source: sourceLabel(config),
    now: () => new Date(),
    env: process.env,
    sofinance: SoFinanceClient.fromEnv(process.env),
  };
}
