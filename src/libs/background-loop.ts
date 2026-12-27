/** A pass that found nothing left to do is followed by silence for this long, unless `wake()` is called. */
export const IDLE_SWEEP_MS = 6 * 60 * 60 * 1000;
const MAX_ERROR_DELAY_MS = 60_000;

export interface BackgroundLoopOptions {
  /** Time between passes while work is pending. */
  intervalMs: number;
  /** Does what is due; resolves to true while there is work a later pass has to look at. */
  pass: () => Promise<boolean>;
  onError: (error: Error) => void;
  idleSweepMs?: number;
}

/**
 * Runs `pass` at an interval only while there is work (GRD-131). An idle Core must
 * not query the database: on Neon, a query every few seconds keeps the compute from
 * scaling to zero and uses up its monthly hours. So the loop makes one pass after
 * `start()` (work left by an earlier process), goes on while passes report pending
 * work, and then sleeps until `wake()`, which whoever creates work calls after
 * committing it. A rare sweep still runs when idle, for retention and anything missed.
 *
 * Passes never overlap. A failing pass is retried with exponential backoff.
 */
export default class BackgroundLoop {
  private timer: NodeJS.Timeout | undefined;
  private dueAt = 0;
  private started = false;
  private running: Promise<void> | undefined;
  private wokenWhileRunning = false;
  private failures = 0;

  constructor(private readonly options: BackgroundLoopOptions) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.arm(this.options.intervalMs);
  }

  /** New work exists: look at it within one interval. Does nothing before `start()`. */
  wake(): void {
    if (!this.started) return;
    if (this.running) {
      // The pass may have looked before the work was there.
      this.wokenWhileRunning = true;
      return;
    }
    // An earlier pass stays where it is, or steady wake-ups would postpone it for ever.
    if (this.dueAt > Date.now() + this.options.intervalMs) this.arm(this.options.intervalMs);
  }

  /** Resolves when the pass that is running, if any, has finished. */
  async stop(): Promise<void> {
    this.started = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private arm(delayMs: number): void {
    clearTimeout(this.timer);
    this.dueAt = Date.now() + delayMs;
    this.timer = setTimeout(() => {
      this.running = this.run().finally(() => {
        this.running = undefined;
      });
    }, delayMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    const { intervalMs, idleSweepMs = IDLE_SWEEP_MS, pass, onError } = this.options;
    this.wokenWhileRunning = false;
    let delay: number;
    try {
      delay = (await pass()) ? intervalMs : idleSweepMs;
      this.failures = 0;
    } catch (error) {
      onError(error as Error);
      this.failures += 1;
      delay = Math.min(intervalMs * 2 ** this.failures, MAX_ERROR_DELAY_MS);
    }
    if (this.wokenWhileRunning) delay = Math.min(delay, intervalMs);
    if (this.started) this.arm(delay);
  }
}
