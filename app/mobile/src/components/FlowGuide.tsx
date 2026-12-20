import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { Button, C, s } from './ui';
import { Diagram } from './FlowDiagram';

/** 「次から表示しない」を選んだか (端末に残す) */
const HIDE_KEY = 'ringi.flowGuide.hidden';
/** アプリを起動してから一度出したか (画面を移るたびには出さない) */
let shownThisLaunch = false;

/**
 * 「稟議の流れ」の図。アプリを起動して一覧を開いたとき (起動ごとに 1 回) に出し、「?」からいつでも開ける。
 * 「次から表示しない」を選ぶと、自動では出さない。
 */
export function FlowGuide() {
  const [visible, setVisible] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    SecureStore.getItemAsync(HIDE_KEY)
      .catch(() => null)
      .then((v) => {
        const isHidden = v === '1';
        setHidden(isHidden);
        if (!isHidden && !shownThisLaunch) {
          shownThisLaunch = true;
          setVisible(true);
        }
      });
  }, []);

  const toggleHidden = () => {
    const next = !hidden;
    setHidden(next);
    (next ? SecureStore.setItemAsync(HIDE_KEY, '1') : SecureStore.deleteItemAsync(HIDE_KEY)).catch(() => {});
  };
  const close = () => setVisible(false);

  return (
    <>
      <Button title="?" accessibilityLabel="稟議の流れ" size="sm" style={{ minWidth: 44 }} onPress={() => setVisible(true)} />
      <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(1, 4, 9, 0.5)' }}>
          <View style={{ maxHeight: '92%', backgroundColor: C.card, borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.border }}>
              <Text accessibilityRole="header" style={{ color: C.fg, fontSize: 18, fontWeight: '700' }}>稟議の流れ</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="閉じる" onPress={close} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: C.muted, fontSize: 20 }}>✕</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Diagram />
            </ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 28, borderTopWidth: 1, borderTopColor: C.border, backgroundColor: C.bg }}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: hidden }}
                onPress={toggleHidden}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}
              >
                <Text style={{ color: C.fg, fontSize: 18 }}>{hidden ? '☑' : '☐'}</Text>
                <Text style={s.muted}>次から表示しない</Text>
              </Pressable>
              <Button title="わかった" variant="primary" onPress={close} />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
