// Only abandon application callbacks. USB transfers must finish before cleanup
// or a subsequent operation may overlap a command still in flight.
export async function waitForCallback<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T | void> {
  if (!signal) return pending;
  let stopWaiting!: () => void;
  const aborted = new Promise<void>((resolve) => { stopWaiting = resolve; });
  if (signal.aborted) stopWaiting();
  else signal.addEventListener("abort", stopWaiting, { once: true });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", stopWaiting);
  }
}
