//! 回数の制限 (固定の時間窓)。API は 1 プロセスなので、メモリに持つ (再起動で数え直しになる)

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

/// キーごとの (時間窓の終わり, 回数)。終わりを持つので、長さの違う時間窓を一緒に数えられる
fn store() -> &'static Mutex<HashMap<String, (u64, u32)>> {
    static STORE: OnceLock<Mutex<HashMap<String, (u64, u32)>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// 上限に達していれば、次の時間窓までの秒数
pub fn exceeded(key: &str, max: u32, window_secs: u64) -> Option<u64> {
    exceeded_at(key, max, window_secs, now())
}

fn window_end(now: u64, window_secs: u64) -> u64 {
    (now / window_secs + 1) * window_secs
}

fn exceeded_at(key: &str, max: u32, window_secs: u64, now: u64) -> Option<u64> {
    let map = store().lock().unwrap_or_else(|e| e.into_inner());
    match map.get(key) {
        Some((end, count)) if *end == window_end(now, window_secs) && *count >= max => Some(end - now),
        _ => None,
    }
}

/// 1 回数える
pub fn hit(key: &str, window_secs: u64) {
    hit_at(key, window_secs, now());
}

fn hit_at(key: &str, window_secs: u64, now: u64) {
    let end = window_end(now, window_secs);
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    // 終わった時間窓のキーが溜まらないよう、ときどき捨てる
    if map.len() > 10_000 {
        map.retain(|_, (e, _)| *e > now);
    }
    let entry = map.entry(key.to_string()).or_insert((end, 0));
    if entry.0 != end {
        *entry = (end, 0);
    }
    entry.1 += 1;
}

/// 数えた回数を消す
pub fn clear(key: &str) {
    store().lock().unwrap_or_else(|e| e.into_inner()).remove(key);
}

/// 上限を確かめてから、すべての規則を 1 回ずつ数える。上限なら数えずに、待つ秒数を返す
pub fn check_and_hit(rules: &[(String, u32, u64)]) -> Result<(), u64> {
    for (key, max, window) in rules {
        if let Some(retry) = exceeded(key, *max, *window) {
            return Err(retry.max(1));
        }
    }
    for (key, _, window) in rules {
        hit(key, *window);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_within_a_window_and_resets() {
        let key = format!("test:{}", uuid::Uuid::new_v4());
        for _ in 0..3 {
            assert_eq!(exceeded_at(&key, 3, 60, 120), None);
            hit_at(&key, 60, 120);
        }
        assert_eq!(exceeded_at(&key, 3, 60, 130), Some(50));
        // 次の時間窓では数え直す
        assert_eq!(exceeded_at(&key, 3, 60, 180), None);
        hit_at(&key, 60, 180);
        assert_eq!(exceeded_at(&key, 1, 60, 181), Some(59));
    }
}
