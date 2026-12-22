import type { RequestStatus } from '@/lib/types';
import { STATUS_GROUP, statusHint, statusLabel } from '@/lib/types';
import Octicon, { statusIcon } from './Octicon';

/**
 * 状態のラベル (下書き = 灰 / 申請/確認 = 緑 / 承認 = 青 / マージ = 紫 / 完了 = 濃い紫 / 見送り = 赤)。hint で説明を添える。
 * myTurn なら「あなた待ち」を添える。
 */
export default function StatusBadge({
  status,
  small,
  hint,
  myTurn,
}: {
  status: RequestStatus;
  small?: boolean;
  hint?: boolean;
  myTurn?: boolean;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span className={`state state-${STATUS_GROUP[status]}${small ? ' state-sm' : ''}`}>
        <Octicon name={statusIcon(status)} />
        {statusLabel(status)}
      </span>
      {myTurn && <TurnChip />}
      {hint && <span className="muted">{statusHint(status)}</span>}
    </span>
  );
}

/** 次に動くのが自分であることの印 */
export function TurnChip() {
  return (
    <span className="turn-chip" title="あなたの対応を待っています">
      <Octicon name="arrow" size={12} />
      あなた待ち
    </span>
  );
}
