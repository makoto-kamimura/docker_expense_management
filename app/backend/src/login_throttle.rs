//! パスワードでのログインの失敗の回数の制限 (README 18 章)。
//!
//! 失敗だけを数える。利用者がいないメールアドレスも、いるときと同じように数えて同じ応答を返す。

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::mcp::limits;

const WINDOW_SECS: u64 = 15 * 60;
/// 同じ接続元から同じアカウントへの失敗。こちらを先に止め、1 か所の打ち間違いでほかの場所のログインを止めない
const PER_SOURCE: u32 = 10;
/// 接続元を問わない、同じアカウントへの失敗の合計
const PER_ACCOUNT: u32 = 30;

pub struct LoginThrottle {
    account_key: String,
    /// 接続元が分からないときは、アカウントの合計だけで数える
    source_key: Option<String>,
}

impl LoginThrottle {
    pub fn new(user_id: Option<Uuid>, email: &str, ip: Option<&str>) -> Self {
        // メールアドレスの書き方の違いで別々に数えないよう、利用者がいれば ID で数える
        let account_key = match user_id {
            Some(id) => format!("login:user:{id}"),
            None => format!("login:email:{:x}", Sha256::digest(email.trim().to_lowercase())),
        };
        let source_key = ip.map(|ip| format!("{account_key}:{ip}"));
        Self { account_key, source_key }
    }

    /// 止めているなら、あと何秒待つか
    pub fn retry_after(&self) -> Option<u64> {
        let source = self.source_key.as_deref().and_then(|k| limits::exceeded(k, PER_SOURCE, WINDOW_SECS));
        source.max(limits::exceeded(&self.account_key, PER_ACCOUNT, WINDOW_SECS))
    }

    pub fn fail(&self) {
        if let Some(key) = &self.source_key {
            limits::hit(key, WINDOW_SECS);
        }
        limits::hit(&self.account_key, WINDOW_SECS);
    }

    /// ログインできたら、その接続元の分だけ数え直す
    pub fn succeed(&self) {
        if let Some(key) = &self.source_key {
            limits::clear(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_the_source_first_then_the_account() {
        let id = Some(Uuid::new_v4());
        let a = LoginThrottle::new(id, "a@example.com", Some("192.0.2.1"));
        for _ in 0..PER_SOURCE {
            assert_eq!(a.retry_after(), None);
            a.fail();
        }
        assert!(a.retry_after().is_some());
        // ほかの接続元からは、まだログインできる
        let b = LoginThrottle::new(id, "a@example.com", Some("192.0.2.2"));
        assert_eq!(b.retry_after(), None);
        // 合計が上限に届いたら、どの接続元からも止める
        for n in 0..(PER_ACCOUNT - PER_SOURCE) {
            LoginThrottle::new(id, "a@example.com", Some(&format!("198.51.100.{n}"))).fail();
        }
        assert!(b.retry_after().is_some());
        // ほかのアカウントには影響しない
        assert_eq!(LoginThrottle::new(Some(Uuid::new_v4()), "b@example.com", Some("192.0.2.1")).retry_after(), None);
    }

    #[test]
    fn success_clears_only_the_source() {
        let id = Some(Uuid::new_v4());
        let t = LoginThrottle::new(id, "", Some("192.0.2.1"));
        (0..PER_SOURCE).for_each(|_| t.fail());
        t.succeed();
        assert_eq!(t.retry_after(), None);
        (0..PER_ACCOUNT - PER_SOURCE).for_each(|_| t.fail());
        assert!(LoginThrottle::new(id, "", None).retry_after().is_some());
    }

    #[test]
    fn unknown_accounts_are_counted_regardless_of_case() {
        let email = format!("{}@example.com", Uuid::new_v4());
        let t = LoginThrottle::new(None, &email, None);
        (0..PER_ACCOUNT).for_each(|_| t.fail());
        assert!(LoginThrottle::new(None, &format!(" {} ", email.to_uppercase()), None).retry_after().is_some());
    }
}
