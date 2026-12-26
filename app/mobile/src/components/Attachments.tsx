import { Alert, Image, Pressable, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { attachmentLink, attachmentUrl, uploadAttachment } from '@/api';
import { isImage } from '@/format';
import { openUrl } from '@/openUrl';
import type { Attachment } from '@/types';
import { C, s } from './ui';

/** 添付の一覧。画像はサムネイル、PDF 等はタップでブラウザで開く。 */
export function AttachmentList({ files, token, height = 72 }: { files: Attachment[]; token: string | null; height?: number }) {
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  const open = (id: string) => attachmentLink(id).then(openUrl).catch((e) => Alert.alert('開けませんでした', (e as Error).message));
  return (
    <View style={{ gap: 8 }}>
      {files.map((f) => (
        <Pressable key={f.id} onPress={() => open(f.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessibilityLabel={`${f.file_name} を開く`}>
          {isImage(f.content_type) ? (
            <Image source={{ uri: attachmentUrl(f.id), headers }} style={{ width: height, height, borderRadius: 6, backgroundColor: C.bg }} resizeMode="cover" />
          ) : (
            <View style={{ width: height, height, borderRadius: 6, backgroundColor: C.dangerSubtle, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: C.red, fontWeight: '800' }}>{f.content_type === 'application/pdf' ? 'PDF' : 'ファイル'}</Text>
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '600', color: C.accent }} numberOfLines={1}>{f.file_name}</Text>
            <Text style={s.muted}>{Math.max(1, Math.round(f.byte_size / 1024))} KB · タップで開く</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

export interface PickedFile {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
}

/** カメラ / 写真 / ファイル (PDF) から選んでアップロードする。成功したら true。 */
export async function pickAndUpload(requestId: string, kind: 'evidence' | 'receipt'): Promise<boolean> {
  const file = await pickFile(kind === 'receipt' ? 'レシートを添付' : '資料を添付');
  if (!file) return false;
  try {
    await uploadAttachment(requestId, kind, file);
    return true;
  } catch (e) {
    Alert.alert('アップロードに失敗しました', (e as Error).message);
    return false;
  }
}

/** カメラ / 写真 / ファイル (PDF) から 1 つ選ぶ。やめたら null。 */
export function pickFile(title: string): Promise<PickedFile | null> {
  return new Promise((resolve) => {
    const fromImage = async (camera: boolean) => {
      const perm = camera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('権限が必要です');
        return resolve(null);
      }
      const r = camera
        ? await ImagePicker.launchCameraAsync({ quality: 0.6 })
        : await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
      resolve(r.canceled ? null : { uri: r.assets[0].uri, name: r.assets[0].fileName, mimeType: r.assets[0].mimeType });
    };
    const fromFile = async () => {
      const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true });
      resolve(r.canceled ? null : { uri: r.assets[0].uri, name: r.assets[0].name, mimeType: r.assets[0].mimeType });
    };
    Alert.alert(title, undefined, [
      { text: '写真を撮る', onPress: () => fromImage(true) },
      { text: '写真を選ぶ', onPress: () => fromImage(false) },
      { text: 'ファイルを選ぶ (PDF)', onPress: fromFile },
      { text: 'キャンセル', style: 'cancel', onPress: () => resolve(null) },
    ]);
  });
}
