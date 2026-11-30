/** Simple token bucket used by the outbox drain so one worker never exceeds the configured messages per second. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(private readonly ratePerSecond: number, private readonly burst = ratePerSecond, private readonly now: () => number = Date.now) {
    this.tokens = burst;
    this.last = now();
  }
  private refill() {
    const current = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((current - this.last) / 1000) * this.ratePerSecond);
    this.last = current;
  }
  tryTake() { this.refill(); if (this.tokens >= 1) { this.tokens -= 1; return true; } return false; }
  /** Milliseconds until one token is available. */
  waitMs() { this.refill(); return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.ratePerSecond) * 1000); }
}
