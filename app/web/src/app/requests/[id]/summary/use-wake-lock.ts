'use client';
import { useEffect, useState } from 'react';

/**
 * active の間、画面が自動で消えないようにする (Screen Wake Lock API)。
 * ほかのタブやアプリに移るとブラウザが外すので、戻ってきたら頼み直す。
 * 使えないブラウザや、断られたとき (電池の節約など) は false を返す。
 */
export function useWakeLock(active: boolean): boolean {
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let lock: WakeLockSentinel | null = null;
    const release = (l: WakeLockSentinel | null) => void l?.release().catch(() => {});
    const request = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const got = await navigator.wakeLock.request('screen');
        if (!live) {
          release(got);
          return;
        }
        release(lock);
        lock = got;
        setAwake(true);
      } catch {
        // 待つ間に画面を離れたための失敗は、戻ったときに頼み直す
        if (live && document.visibilityState === 'visible') setAwake(false);
      }
    };
    void request();
    document.addEventListener('visibilitychange', request);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', request);
      release(lock);
    };
  }, [active]);
  return awake;
}
