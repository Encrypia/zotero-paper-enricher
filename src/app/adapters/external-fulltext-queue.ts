/** External work occupies a slot until PDF completion or explicit cancellation. */
export class ExternalFulltextQueue {
  private readonly waiting: Array<{ key: string; open: () => void }> = [];
  private readonly active = new Set<string>();
  private readonly known = new Set<string>();
  private stopped = false;

  constructor(private readonly limit = 3) {}

  enqueue(key: string, open: () => void): void {
    if (this.stopped || this.known.has(key)) return;
    this.known.add(key);
    this.waiting.push({ key, open });
    this.pump();
  }

  finish(key: string): void {
    this.active.delete(key);
    const index = this.waiting.findIndex(entry => entry.key === key);
    if (index >= 0) this.waiting.splice(index, 1);
    this.known.delete(key);
    this.pump();
  }

  cancelAll(): void {
    this.stopped = true;
    this.waiting.length = 0;
    this.active.clear();
    this.known.clear();
  }

  stop(): void {
    this.cancelAll();
  }

  private pump(): void {
    while (!this.stopped && this.active.size < this.limit && this.waiting.length) {
      const entry = this.waiting.shift()!;
      this.active.add(entry.key);
      try { entry.open(); }
      catch { this.active.delete(entry.key); this.known.delete(entry.key); }
    }
  }
}
