import { resolve } from "node:path";
import { loadConfig, sourceLabel } from "./config.js";
import { createMarketData } from "./data/client.js";
import { loadEnvFile } from "./env.js";
import type { MarketData } from "./types.js";

export interface Runtime {
  client: MarketData;
  source: string;
  now: () => Date;
  env: NodeJS.ProcessEnv;
}

export function createRuntime(): Runtime {
  loadEnvFile(resolve(process.cwd(), ".env"));
  const config = loadConfig();
  return {
    client: createMarketData(),
    source: sourceLabel(config),
    now: () => new Date(),
    env: process.env,
  };
}
