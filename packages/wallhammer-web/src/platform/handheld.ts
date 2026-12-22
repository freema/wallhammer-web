// What a device in the hand can do besides showing a picture: tick under the finger and stay lit.

/** The vibration motor, where the browser lets a page use it (Android; not iOS). Without one every call does nothing. */
export class Haptics {
  /** Off: nothing vibrates. For a setting of the app. */
  enabled = true;

  get available(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  }

  /**
   * Vibrates for `ms`, or in a pattern of on and off times. Returns whether it did: not when switched off, without a
   * motor, or before the first press on the page (the browser refuses it then).
   */
  buzz(ms: number | readonly number[]): boolean {
    if (!this.enabled || !this.available) return false;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return false;
    return navigator.vibrate(typeof ms === 'number' ? ms : [...ms]);
  }

  /** A press was taken. */
  tick(): boolean {
    return this.buzz(10);
  }

  /** Something happened: a hit, a shift that sat right. */
  thud(): boolean {
    return this.buzz(28);
  }
}

/**
 * Keeps the screen lit (Screen Wake Lock) until the returned function is called, also over a switch to another tab and
 * back, which drops the lock. Where the browser has none or refuses (low battery), nothing happens.
 */
export function keepAwake(): () => void {
  if (typeof navigator === 'undefined' || !navigator.wakeLock) return () => {};
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const ask = (): void => {
    if (done || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    navigator.wakeLock.request('screen').then(
      (l) => {
        lock = l;
        if (done) void l.release();
      },
      () => {},
    );
  };
  document.addEventListener('visibilitychange', ask);
  ask();
  return () => {
    done = true;
    document.removeEventListener('visibilitychange', ask);
    void lock?.release();
  };
}
