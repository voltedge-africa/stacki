// The sync check runs on a timer, so a standing failure must not raise a toast at every tick. A person's own button press is a new
// question, though, and its answer is said even when it is the same as the last one.
export class RepeatFailure {
  private last = '';

  /** A new action, or a check that answered without failing: the next failure is news again. */
  reset(): void {
    this.last = '';
  }

  /** True when `message` has not just been said; remembers it. */
  isNews(message: string): boolean {
    if (message === this.last) {
      return false;
    }
    this.last = message;
    return true;
  }
}
