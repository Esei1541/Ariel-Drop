export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => fn());
    // The queue only tracks settlement, so a rejected task cannot poison it.
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
