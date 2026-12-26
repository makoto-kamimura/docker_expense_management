import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';

let inApp = false;

/** 録音中は true にする。ほかのアプリでリンクを開くと、アプリが背面に回って録音が止まるため */
export function openLinksInApp(on: boolean) {
  inApp = on;
}

/** リンクや資料を開く。ふだんは端末の既定のブラウザ、録音中はアプリの中のブラウザを使う */
export async function openUrl(url: string): Promise<void> {
  if (inApp && /^https?:/i.test(url)) await WebBrowser.openBrowserAsync(url);
  else await Linking.openURL(url);
}
