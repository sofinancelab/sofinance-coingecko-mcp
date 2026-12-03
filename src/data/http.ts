import { MarketDataError } from "../errors.js";

export interface FetchJsonDeps {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(attempt: number, retryAfter: string | null): number {
  if (retryAfter !== null && retryAfter.trim() !== "") {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 8_000);
  }
  return Math.min(400 * 2 ** attempt, 8_000);
}

export async function fetchJson(url: string, headers: Record<string, string>, deps: FetchJsonDeps = {}): Promise<unknown> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? sleep;
  const maxAttempts = deps.maxAttempts ?? 4;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchFn(url, { headers });
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === maxAttempts - 1) break;
      await sleepFn(retryDelayMs(attempt, null));
      continue;
    }

    if (response.status === 429 || response.status >= 500) {
      lastError = new MarketDataError(`HTTP ${response.status} from market data`, response.status);
      if (attempt === maxAttempts - 1) break;
      await sleepFn(retryDelayMs(attempt, response.headers.get("retry-after")));
      continue;
    }

    if (!response.ok) {
      throw new MarketDataError(`HTTP ${response.status} from market data`, response.status);
    }

    try {
      return await response.json();
    } catch {
      throw new MarketDataError("Market data response was not JSON", response.status);
    }
  }

  throw lastError ?? new MarketDataError("Market data request failed");
}
