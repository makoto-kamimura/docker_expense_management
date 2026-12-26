import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { apiFetch, getToken } from '@/api';
import type { ChoresResp } from '@/types';

/** 家事の一覧と、見本の画像を読むためのトークン。画面を開くたびに読み直す */
export function useChores() {
  const [d, setD] = useState<ChoresResp | null>(null);
  const [token, setToken] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    getToken().then(setToken);
    apiFetch<ChoresResp>('/chores').then(setD).catch((e) => Alert.alert('読み込めませんでした', (e as Error).message));
  }, []));

  return { d, setD, token };
}
