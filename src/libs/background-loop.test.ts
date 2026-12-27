import BackgroundLoop from '@/libs/background-loop';

const INTERVAL = 1000;
const SWEEP = 100_000;

describe('BackgroundLoop', () => {
  let pass: jest.Mock<Promise<boolean>, []>;
  let onError: jest.Mock;
  let loop: BackgroundLoop;

  beforeEach(() => {
    jest.useFakeTimers();
    pass = jest.fn<Promise<boolean>, []>().mockResolvedValue(false);
    onError = jest.fn();
    loop = new BackgroundLoop({ intervalMs: INTERVAL, idleSweepMs: SWEEP, pass, onError });
  });

  afterEach(async () => {
    await loop.stop();
    jest.useRealTimers();
  });

  it('makes one pass after start, then stays quiet until the sweep', async () => {
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL);
    expect(pass).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(SWEEP - 1);
    expect(pass).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('keeps going every interval while work is pending', async () => {
    pass.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL * 10);
    expect(pass).toHaveBeenCalledTimes(3);
  });

  it('wakes within one interval, and repeated wake-ups do not postpone the pass', async () => {
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL * 5);
    loop.wake();
    await jest.advanceTimersByTimeAsync(INTERVAL / 2);
    loop.wake();
    await jest.advanceTimersByTimeAsync(INTERVAL / 2);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('does not lose a wake-up that arrives while a pass is running, and never overlaps', async () => {
    let finish!: (pending: boolean) => void;
    pass.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL);
    loop.wake();
    await jest.advanceTimersByTimeAsync(INTERVAL * 5);
    expect(pass).toHaveBeenCalledTimes(1);
    finish(false);
    await jest.advanceTimersByTimeAsync(INTERVAL);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('retries a failing pass with growing gaps, and recovers', async () => {
    pass.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL);
    expect(onError).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(onError).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(INTERVAL * 4 - 1);
    expect(pass).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(pass).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('stop() waits for the running pass and schedules nothing after it', async () => {
    let finish!: (pending: boolean) => void;
    pass.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    loop.start();
    await jest.advanceTimersByTimeAsync(INTERVAL);
    let stopped = false;
    const stopping = loop.stop().then(() => (stopped = true));
    await jest.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish(true);
    await stopping;
    loop.wake();
    await jest.advanceTimersByTimeAsync(SWEEP * 2);
    expect(pass).toHaveBeenCalledTimes(1);
  });
});
