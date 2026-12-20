import type { RequestStatus } from '@/lib/types';
import { STATUS_GROUP, statusHint, statusLabel } from '@/lib/types';
import Octicon, { statusIcon } from './Octicon';

/**
 * 状態のラベル (下書き = 灰 / 申請/確認 = 緑 / 承認 = 青 / マージ = 紫 / 完了 = 濃い紫 / 見送り = 赤)。hint で説明を添える。
 * myTurn なら「あなたの番」、asked なら「返事のお願い」を添える。
 */
export default function StatusBadge({
  status,
  small,
  hint,
  myTurn,
  asked,
}: {
  status: RequestStatus;
  small?: boolean;
  hint?: boolean;
  myTurn?: boolean;
  asked?: boolean;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span className={`state state-${STATUS_GROUP[status]}${small ? ' state-sm' : ''}`}>
        <Octicon name={statusIcon(status)} />
        {statusLabel(status)}
      </span>
      {myTurn && <TurnChip />}
      {asked && <AskChip />}
      {hint && <span className="muted">{statusHint(status)}</span>}
    </span>
  );
}

/** 自分宛ての返事のお願いがあることの印 */
export function AskChip() {
  return (
    <span className="turn-chip" title="コメントで返事をお願いされています">
      <Octicon name="reply" size={12} />
      返事のお願い
    </span>
  );
}

/** 次に動くのが自分であることの印 */
export function TurnChip() {
  return (
    <span className="turn-chip" title="次はあなたが対応する番です">
      <Octicon name="arrow" size={12} />
      あなたの番
    </span>
  );
}
