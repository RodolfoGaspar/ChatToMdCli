export interface ScrollOptions {
  /** Quantidade de itens carregados até agora. */
  count: () => Promise<number>;
  /** Rola uma vez na direção em que chegam mais itens. */
  scroll: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  /** Para ao chegar nesta quantidade. */
  target?: number;
  /** Tentativas seguidas sem crescer até considerar que acabou. */
  stallLimit?: number;
  /** Quanto esperar por itens novos depois de cada rolagem. */
  stepTimeoutMs?: number;
  maxMs?: number;
}

export interface ScrollResult {
  count: number;
  /** true se o tempo máximo estourou antes de a lista parar de crescer. */
  timedOut: boolean;
}

const POLL_MS = 250;

/** Rola repetidamente até a quantidade de itens parar de crescer. */
export async function scrollUntilStable(opts: ScrollOptions): Promise<ScrollResult> {
  const { count, scroll, sleep, now = Date.now, target = Infinity } = opts;
  const { stallLimit = 2, stepTimeoutMs = 3000, maxMs = 60_000 } = opts;
  const start = now();
  let total = await count();
  let stalls = 0;

  while (total < target && stalls < stallLimit) {
    if (now() - start >= maxMs) return { count: total, timedOut: true };
    await scroll();
    const stepStart = now();
    let current = total;
    do {
      await sleep(POLL_MS);
      current = await count();
    } while (current <= total && now() - stepStart < stepTimeoutMs);
    stalls = current > total ? 0 : stalls + 1;
    total = Math.max(total, current);
  }
  return { count: total, timedOut: false };
}
