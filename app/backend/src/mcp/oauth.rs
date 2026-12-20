//! 認証サーバーが MCP クライアントに発行したアクセストークン (JWT) の検証 (README の 18.2 節)。
//! SSO のログイン (oidc.rs) とは別に、`MCP_OAUTH_ISSUER` の OIDC ディスカバリーで公開鍵を取る

use std::time::{Duration, Instant};

use anyhow::{bail, Context};
use jsonwebtoken::{decode, decode_header, jwk::Jwk, DecodingKey, Validation};
use serde::Deserialize;
use tokio::sync::RwLock;

use crate::oidc::{parse_jwks, ALLOWED_ALGS};

/// 公開鍵を持っておく時間
const KEYS_TTL: Duration = Duration::from_secs(60 * 60);
/// 知らない `kid` のときに取り直してよい最短の間隔
const FORCE_REFRESH_MIN: Duration = Duration::from_secs(60);
const LEEWAY_SECONDS: u64 = 60;

#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
    azp: Option<String>,
    client_id: Option<String>,
}

/// 確かめたアクセストークンのうち、使うもの
#[derive(Debug, PartialEq, Eq)]
pub struct AccessClaims {
    pub sub: String,
    /// MCP クライアント (`azp` か `client_id`)
    pub client_id: Option<String>,
}

/// アクセストークンの署名と中身を確かめる。`iss` は完全一致 (末尾の / も含めて)、`aud` に `resource` を含むこと
pub fn verify_access_token(token: &str, keys: &[Jwk], issuer: &str, resource: &str) -> Result<AccessClaims, &'static str> {
    let header = decode_header(token).map_err(|_| "header")?;
    if !ALLOWED_ALGS.contains(&header.alg) {
        return Err("alg");
    }
    let kid = header.kid.as_deref().ok_or("kid")?;
    let jwk = keys.iter().find(|k| k.common.key_id.as_deref() == Some(kid)).ok_or("unknown_kid")?;
    if let Some(key_alg) = jwk.common.key_algorithm {
        if format!("{key_alg:?}") != format!("{:?}", header.alg) {
            return Err("alg_mismatch");
        }
    }
    let key = DecodingKey::from_jwk(jwk).map_err(|_| "key")?;
    let mut validation = Validation::new(header.alg);
    validation.set_issuer(&[issuer]);
    validation.set_audience(&[resource]);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    validation.validate_nbf = true;
    validation.leeway = LEEWAY_SECONDS;
    let claims = decode::<Claims>(token, &key, &validation)
        .map_err(|e| match e.kind() {
            jsonwebtoken::errors::ErrorKind::InvalidSignature => "signature",
            jsonwebtoken::errors::ErrorKind::ExpiredSignature => "exp",
            jsonwebtoken::errors::ErrorKind::ImmatureSignature => "nbf",
            jsonwebtoken::errors::ErrorKind::InvalidIssuer => "iss",
            jsonwebtoken::errors::ErrorKind::InvalidAudience => "aud",
            _ => "claims",
        })?
        .claims;
    if claims.sub.is_empty() || claims.sub.len() > 255 {
        return Err("sub");
    }
    Ok(AccessClaims { sub: claims.sub, client_id: claims.azp.or(claims.client_id) })
}

#[derive(Default)]
struct Cache {
    keys: Option<(Vec<Jwk>, Instant)>,
}

/// 認証サーバーの公開鍵を取り、アクセストークンを確かめる
pub struct OAuthVerifier {
    pub issuer: String,
    pub resource: String,
    http: reqwest::Client,
    cache: RwLock<Cache>,
}

impl OAuthVerifier {
    pub fn new(issuer: String, resource: String) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { issuer, resource, http, cache: RwLock::new(Cache::default()) })
    }

    async fn get_json(&self, url: &str) -> anyhow::Result<serde_json::Value> {
        let res = self.http.get(url).send().await.with_context(|| format!("GET {url}"))?;
        if !res.status().is_success() {
            bail!("GET {url} returned {}", res.status());
        }
        serde_json::from_str(&res.text().await?).with_context(|| format!("GET {url}: not JSON"))
    }

    async fn keys(&self, force: bool) -> anyhow::Result<Vec<Jwk>> {
        if let Some((keys, at)) = &self.cache.read().await.keys {
            if (!force && at.elapsed() < KEYS_TTL) || (force && at.elapsed() < FORCE_REFRESH_MIN) {
                return Ok(keys.clone());
            }
        }
        let discovery = self
            .get_json(&format!("{}/.well-known/openid-configuration", self.issuer.trim_end_matches('/')))
            .await?;
        let jwks_uri = discovery.get("jwks_uri").and_then(|v| v.as_str()).context("jwks_uri")?;
        // 公開鍵は発行元と同じオリジンからだけ取る
        if crate::config::origin_of(jwks_uri) != crate::config::origin_of(&self.issuer) {
            bail!("jwks_uri {jwks_uri} is not on the issuer's origin");
        }
        let keys = parse_jwks(&self.get_json(jwks_uri).await?);
        if keys.is_empty() {
            bail!("JWKS has no usable keys");
        }
        self.cache.write().await.keys = Some((keys.clone(), Instant::now()));
        Ok(keys)
    }

    /// 確かめる。公開鍵を取れないときも Err (理由はログに残す)
    pub async fn verify(&self, token: &str) -> Result<AccessClaims, &'static str> {
        let keys = self.keys(false).await.map_err(|e| {
            tracing::warn!("mcp oauth: cannot load keys: {e:#}");
            "keys"
        })?;
        match verify_access_token(token, &keys, &self.issuer, &self.resource) {
            Err("unknown_kid") => {
                // 鍵の入れ替えに追従する
                let keys = self.keys(true).await.map_err(|_| "keys")?;
                verify_access_token(token, &keys, &self.issuer, &self.resource)
            }
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};

    const ISS: &str = "https://auth.example.test/auth/v1/";
    const RESOURCE: &str = "https://expense.example.test/api/mcp";
    // テスト専用の使い捨ての鍵 (oidc.rs のテストと同じ)
    const TEST_ED25519_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIBvqoW/QP4MBC+L/tYRTbBTMXlNUi15Mil4h95kRvf1M\n-----END PRIVATE KEY-----";
    const TEST_ED25519_X: &str = "rGMjfKjoe6-imhfy38qJ20e5gzzjTEQ2Bi9xMS87r2s";
    const OTHER_ED25519_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIGe9Ut1pEsntlXcVByT3VUCA9dxbwBcwUvZspPo57sBq\n-----END PRIVATE KEY-----";

    fn keys() -> Vec<Jwk> {
        parse_jwks(&serde_json::json!({ "keys": [
            { "kty": "OKP", "crv": "Ed25519", "alg": "EdDSA", "use": "sig", "kid": "k1", "x": TEST_ED25519_X }
        ]}))
    }

    fn now() -> i64 {
        chrono::Utc::now().timestamp()
    }

    fn claims() -> serde_json::Value {
        serde_json::json!({
            "iss": ISS, "aud": ["claude-client", RESOURCE], "sub": "user-1", "azp": "https://claude.ai/oauth/client.json",
            "exp": now() + 300, "iat": now()
        })
    }

    fn sign(claims: &serde_json::Value, pem: &str) -> String {
        let mut header = Header::new(Algorithm::EdDSA);
        header.kid = Some("k1".into());
        encode(&header, claims, &EncodingKey::from_ed_pem(pem.as_bytes()).unwrap()).unwrap()
    }

    fn check(token: &str) -> Result<AccessClaims, &'static str> {
        verify_access_token(token, &keys(), ISS, RESOURCE)
    }

    fn with(key: &str, value: serde_json::Value) -> String {
        let mut c = claims();
        c[key] = value;
        sign(&c, TEST_ED25519_PEM)
    }

    #[test]
    fn valid_token_passes() {
        assert_eq!(
            check(&sign(&claims(), TEST_ED25519_PEM)),
            Ok(AccessClaims { sub: "user-1".into(), client_id: Some("https://claude.ai/oauth/client.json".into()) })
        );
        // aud が文字列 1 つでもよい
        assert!(check(&with("aud", serde_json::json!(RESOURCE))).is_ok());
    }

    #[test]
    fn tokens_for_other_audiences_are_rejected() {
        // ほかのアプリの MCP・SSO の ID トークン
        assert_eq!(check(&with("aud", serde_json::json!("https://task.example.test/api/v1/mcp"))), Err("aud"));
        assert_eq!(check(&with("aud", serde_json::json!("expense"))), Err("aud"));
    }

    #[test]
    fn issuer_must_match_exactly() {
        assert_eq!(check(&with("iss", serde_json::json!(ISS.trim_end_matches('/')))), Err("iss"));
    }

    #[test]
    fn time_claims_are_checked() {
        assert_eq!(check(&with("exp", serde_json::json!(now() - 120))), Err("exp"));
        assert_eq!(check(&with("nbf", serde_json::json!(now() + 600))), Err("nbf"));
    }

    #[test]
    fn signatures_and_algs_are_checked() {
        assert_eq!(check(&sign(&claims(), OTHER_ED25519_PEM)), Err("signature"));
        let mut header = Header::new(Algorithm::HS256);
        header.kid = Some("k1".into());
        let hs = encode(&header, &claims(), &EncodingKey::from_secret(b"secret")).unwrap();
        assert_eq!(check(&hs), Err("alg"));
        let b64 = |v: &str| base64ct::Base64UrlUnpadded::encode_string(v.as_bytes());
        let none = format!("{}.{}.", b64(r#"{"alg":"none","kid":"k1"}"#), b64(&claims().to_string()));
        assert!(check(&none).is_err());
        assert_eq!(check("not-a-jwt"), Err("header"));
    }

    use base64ct::Encoding;
}
