export class MarketDataError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "MarketDataError";
    this.status = status;
  }
}
