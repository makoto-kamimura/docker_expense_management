import { useState } from 'react';
import { Alert, Share, Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { claudePrompt, markdownFileName } from '@/claude-prompt';
import type { RequestDetail } from '@/types';
import { Button, s } from './ui';

/** 文章を一時フォルダのファイルに書き、その場所を返す (一時フォルダは、容量が足りなくなると OS が消す) */
async function writeFile(name: string, text: string): Promise<string> {
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  await file.write(text);
  return file.uri;
}

/**
 * 保存してある下書きを、Claude に渡して相談できる文章 (Markdown) のファイルで出すボタン (README 8.10 節)。
 * 共有の画面で、端末への保存か、Claude などのアプリに渡すかを選ぶ。貼り付けでも使えるように、同じ文章をコピーもする。
 */
export default function ExportMarkdown({ detail, typeName }: { detail: RequestDetail; typeName: string }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const output = async () => {
    setBusy(true);
    const text = claudePrompt(detail, typeName);
    setCopied(await Clipboard.setStringAsync(text).catch(() => false));
    try {
      if (await Sharing.isAvailableAsync()) {
        const uri = await writeFile(markdownFileName(detail.request.title), text);
        await Sharing.shareAsync(uri, { mimeType: 'text/markdown', UTI: 'net.daringfireball.markdown', dialogTitle: 'mdファイル出力' });
      } else {
        // ファイルの共有が使えない端末では、文章のまま渡す
        await Share.share({ message: text });
      }
    } catch (e) {
      Alert.alert('ファイルを出力できませんでした', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button title="mdファイル出力" busy={busy} onPress={output} />
      {copied && <Text style={[s.muted, { fontSize: 12, textAlign: 'center' }]}>同じ文章をコピーもしました。Claude に貼り付けても使えます。</Text>}
    </>
  );
}
