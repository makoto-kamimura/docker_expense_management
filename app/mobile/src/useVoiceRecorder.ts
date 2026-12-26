import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioQuality, IOSOutputFormat, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type RecordingOptions } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { openLinksInApp } from './openUrl';

/** 録音の大きさの上限。API の上限 (10MB) の手前で止める */
const MAX_BYTES = 9.5 * 1024 * 1024;
const MIN_SECONDS = 3;
/** 話し声には足りる音質 (Web と同じ 24kbps・モノラル)。45 分で約 8MB になる */
const OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 24_000,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.MEDIUM,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: { mimeType: 'audio/webm', bitsPerSecond: 24_000 },
};
/** 部品が録音を置く、一時フォルダの中のフォルダ (iOS / Android) */
const DIRS = ['ExpoAudio', 'Audio'];
const KEEP_AWAKE = 'voice';

export type Recording = { uri: string; seconds: number };

/** 端末に残っている録音をすべて消す (前にアプリごと閉じられて残ったものも含む) */
function purge() {
  for (const name of DIRS) {
    try {
      const dir = new Directory(Paths.cache, name);
      if (dir.exists) dir.list().forEach((f) => f.delete());
    } catch {
      // 消せなかったものは、次に開いたときにまた消す
    }
  }
}

function sizeOf(uri: string | null): number {
  try {
    return uri ? new File(uri).size : 0;
  } catch {
    return 0;
  }
}

const releaseMic = () => void setAudioModeAsync({ allowsRecording: false }).catch(() => {});

/**
 * マイクの録音。音声は端末の一時フォルダにだけ置き、送るか捨てるか画面を離れたら消す。
 * 時間か大きさの上限に届いたら自分で止まる。録音中は画面を消さない。
 * アプリを離れている間は部品が録音を止め、戻ると続きから録る。リンクで離れないよう、録音中はアプリの中で開く。
 */
export function useVoiceRecorder(maxSeconds: number) {
  const [phase, setPhase] = useState<'idle' | 'asking' | 'recording'>('idle');
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [nearLimit, setNearLimit] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 終わりは、止めた側と部品からの知らせの両方から来る。先に来た方だけを使う
  const live = useRef(false);
  const seconds = useRef(0);

  const finish = useCallback((uri: string | null) => {
    if (!live.current) return;
    live.current = false;
    releaseMic();
    setPhase('idle');
    setPaused(false);
    const s = Math.round(seconds.current);
    if (s >= MIN_SECONDS && uri && sizeOf(uri) > 0) {
      setRecording({ uri, seconds: s });
      return;
    }
    purge();
    setError(s < MIN_SECONDS ? `録音が短すぎました（${MIN_SECONDS}秒以上）` : '録音が途中で切れました。もう一度録音してください');
  }, []);

  const recorder = useAudioRecorder(OPTIONS, (st) => {
    if (st.isFinished) finish(st.hasError ? null : st.url);
  });

  // 止めたあとの長さは部品が 0 に戻すので、いちばん長かった値を持つ
  const measure = useCallback(() => {
    seconds.current = Math.max(seconds.current, recorder.currentTime || 0);
  }, [recorder]);

  const stop = useCallback(async () => {
    if (!live.current) return;
    try {
      measure();
      await recorder.stop();
      finish(recorder.uri);
    } catch {
      finish(null);
    }
  }, [finish, measure, recorder]);

  const start = async () => {
    if (phase !== 'idle' || live.current) return;
    setError(null);
    setPhase('asking');
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setPhase('idle');
        setError('マイクの使用が許可されていません。端末の設定で許可してください');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      purge();
      await recorder.prepareToRecordAsync();
      seconds.current = 0;
      live.current = true;
      recorder.record({ forDuration: maxSeconds });
      setElapsed(0);
      setNearLimit(false);
      setPhase('recording');
    } catch {
      live.current = false;
      await recorder.stop().catch(() => {});
      releaseMic();
      setPhase('idle');
      setError('録音を始められませんでした。ほかのアプリがマイクを使っていないか確かめてください');
    }
  };

  /** 電話などで止まったままになった録音を、続きから録る */
  const resume = () => {
    try {
      recorder.record();
    } catch {
      setError('録音を続けられませんでした。録音を止めると、ここまでの分を使えます');
    }
  };

  const clear = useCallback(() => {
    purge();
    setRecording(null);
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => {
      if (!live.current) return;
      measure();
      const bytes = recorder.getStatus().fileSize;
      setElapsed(Math.floor(seconds.current));
      setPaused(!recorder.isRecording);
      setNearLimit(seconds.current >= maxSeconds - 60 || bytes >= MAX_BYTES * 0.97);
      if (bytes >= MAX_BYTES) void stop();
    }, 1000);
    return () => clearInterval(timer);
  }, [maxSeconds, measure, phase, recorder, stop]);

  useEffect(() => {
    if (phase !== 'recording') return;
    activateKeepAwakeAsync(KEEP_AWAKE).catch(() => {});
    openLinksInApp(true);
    return () => {
      deactivateKeepAwake(KEEP_AWAKE).catch(() => {});
      openLinksInApp(false);
    };
  }, [phase]);

  // 画面を離れたら、マイクを放して録音を消す
  useEffect(() => {
    purge();
    return () => {
      if (live.current) releaseMic();
      live.current = false;
      purge();
    };
  }, []);

  return { phase, paused, elapsed, nearLimit, recording, error, start, stop, resume, clear };
}
