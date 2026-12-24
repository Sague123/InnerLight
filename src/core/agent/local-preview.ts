/** Serializes renderer work and discards responses belonging to older requests or projects.
 * The host supplies a local renderer; no frame is transmitted to a provider here. */
export class LocalPreview<T> {
  #generation = 0;
  #controller: AbortController | null = null;
  #tail: Promise<void> = Promise.resolve();
  constructor(private readonly project: () => object | null, private readonly render: (signal: AbortSignal) => Promise<T>) {}
  request(): Promise<{ status: 'ready'; frame: T } | { status: 'stale' } | { status: 'error'; message: string }> {
    const project = this.project(), generation = ++this.#generation;
    this.#controller?.abort();
    const controller = new AbortController(); this.#controller = controller;
    const obsolete = () => controller.signal.aborted || generation !== this.#generation || project === null || project !== this.project();
    const run = async (): Promise<{ status: 'ready'; frame: T } | { status: 'stale' } | { status: 'error'; message: string }> => {
      if (obsolete()) return { status: 'stale' };
      try {
        const frame = await this.render(controller.signal);
        return obsolete() ? { status: 'stale' } : { status: 'ready', frame };
      } catch (e) {
        return obsolete() ? { status: 'stale' } : { status: 'error', message: e instanceof Error ? e.message : String(e) };
      }
    };
    const result = this.#tail.then(run);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
  cancel(): void { this.#generation++; this.#controller?.abort(); this.#controller = null; }
}
