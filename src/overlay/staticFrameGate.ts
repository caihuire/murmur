/**
 * Gates the paused/halted Stage static frame so it is drawn once per change
 * (entering the halted state, config change, resize) instead of on every
 * audio frame that pokes the halted render loop.
 */
export class StaticFrameGate {
  private dirty = true;

  public markDirty(): void {
    this.dirty = true;
  }

  /** Returns true (and clears the flag) when a static frame should be rendered. */
  public consume(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    return true;
  }
}
