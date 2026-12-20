//! ツールの入力の JSON Schema の検査。ツールで使う範囲 (type・enum・const・長さ・範囲・pattern・format・
//! properties・required・additionalProperties: false・items・個数・uniqueItems) だけを持つ。
//! 依存を増やさないために自前で持つ (README の D30)

use serde_json::Value;

/// 検査の誤り 1 つ (`path` は `/title` のような JSON Pointer。全体は空文字)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaError {
    pub path: String,
    pub message: String,
}

pub fn validate(value: &Value, schema: &Value) -> Vec<SchemaError> {
    let mut errors = Vec::new();
    check(value, schema, "", &mut errors);
    errors
}

fn push(errors: &mut Vec<SchemaError>, path: &str, message: impl Into<String>) {
    errors.push(SchemaError { path: path.to_string(), message: message.into() });
}

fn type_matches(value: &Value, t: &str) -> bool {
    match t {
        "null" => value.is_null(),
        "boolean" => value.is_boolean(),
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "number" => value.is_number(),
        // 1.0 のような整数値の小数も整数として受ける (JSON Schema と同じ)
        "integer" => value.as_i64().is_some() || value.as_u64().is_some() || value.as_f64().is_some_and(|f| f.fract() == 0.0),
        _ => false,
    }
}

fn check(value: &Value, schema: &Value, path: &str, errors: &mut Vec<SchemaError>) {
    let Some(schema) = schema.as_object() else {
        return;
    };
    if let Some(t) = schema.get("type") {
        let types: Vec<&str> = match t {
            Value::String(s) => vec![s.as_str()],
            Value::Array(a) => a.iter().filter_map(|v| v.as_str()).collect(),
            _ => vec![],
        };
        if !types.is_empty() && !types.iter().any(|t| type_matches(value, t)) {
            push(errors, path, format!("型が違います ({} が必要です)", types.join(" か ")));
            return;
        }
    }
    if value.is_null() {
        return;
    }
    if let Some(allowed) = schema.get("enum").and_then(|e| e.as_array()) {
        if !allowed.iter().any(|a| same(a, value)) {
            let list: Vec<String> = allowed.iter().map(|a| a.to_string()).collect();
            push(errors, path, format!("次のどれかにしてください: {}", list.join(", ")));
        }
    }
    if let Some(c) = schema.get("const") {
        if !same(c, value) {
            push(errors, path, format!("{c} にしてください"));
        }
    }
    match value {
        Value::String(s) => check_string(s, schema, path, errors),
        Value::Number(_) => check_number(value, schema, path, errors),
        Value::Array(items) => check_array(items, schema, path, errors),
        Value::Object(obj) => {
            let props = schema.get("properties").and_then(|p| p.as_object());
            if let Some(required) = schema.get("required").and_then(|r| r.as_array()) {
                for name in required.iter().filter_map(|n| n.as_str()) {
                    if !obj.contains_key(name) {
                        push(errors, &format!("{path}/{name}"), "必須です");
                    }
                }
            }
            for (k, v) in obj {
                match props.and_then(|p| p.get(k)) {
                    Some(sub) => check(v, sub, &format!("{path}/{k}"), errors),
                    None => {
                        if schema.get("additionalProperties") == Some(&Value::Bool(false)) {
                            push(errors, &format!("{path}/{k}"), "知らない項目です");
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

/// 数は値で比べる (1 と 1.0 は同じ)
fn same(a: &Value, b: &Value) -> bool {
    match (a.as_f64(), b.as_f64()) {
        (Some(x), Some(y)) if a.is_number() && b.is_number() => x == y,
        _ => a == b,
    }
}

fn check_string(s: &str, schema: &serde_json::Map<String, Value>, path: &str, errors: &mut Vec<SchemaError>) {
    let len = s.chars().count() as u64;
    if let Some(min) = schema.get("minLength").and_then(|v| v.as_u64()) {
        if len < min {
            push(errors, path, format!("{min} 文字以上にしてください"));
        }
    }
    if let Some(max) = schema.get("maxLength").and_then(|v| v.as_u64()) {
        if len > max {
            push(errors, path, format!("{max} 文字以内にしてください (今は {len} 文字)"));
        }
    }
    if let Some(pattern) = schema.get("pattern").and_then(|v| v.as_str()) {
        if regex::Regex::new(pattern).map(|re| !re.is_match(s)).unwrap_or(true) {
            push(errors, path, "形式が違います");
        }
    }
    if let Some(format) = schema.get("format").and_then(|v| v.as_str()) {
        let ok = match format {
            "date" => chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() && s.len() == 10,
            "date-time" => chrono::DateTime::parse_from_rfc3339(s).is_ok(),
            "uuid" => uuid::Uuid::parse_str(s).is_ok() && s.len() == 36,
            "uri" => url::Url::parse(s).is_ok_and(|u| matches!(u.scheme(), "http" | "https")),
            _ => true,
        };
        if !ok {
            let label = match format {
                "date" => "YYYY-MM-DD の日付",
                "date-time" => "オフセット付きの ISO 8601 の日時",
                "uuid" => "UUID",
                "uri" => "http:// か https:// の URL",
                other => other,
            };
            push(errors, path, format!("{label}にしてください"));
        }
    }
}

fn check_number(value: &Value, schema: &serde_json::Map<String, Value>, path: &str, errors: &mut Vec<SchemaError>) {
    let Some(n) = value.as_f64() else {
        return;
    };
    if let Some(min) = schema.get("minimum").and_then(|v| v.as_f64()) {
        if n < min {
            push(errors, path, format!("{min} 以上にしてください"));
        }
    }
    if let Some(max) = schema.get("maximum").and_then(|v| v.as_f64()) {
        if n > max {
            push(errors, path, format!("{max} 以下にしてください"));
        }
    }
}

fn check_array(items: &[Value], schema: &serde_json::Map<String, Value>, path: &str, errors: &mut Vec<SchemaError>) {
    let n = items.len() as u64;
    if let Some(min) = schema.get("minItems").and_then(|v| v.as_u64()) {
        if n < min {
            push(errors, path, format!("{min} 個以上にしてください"));
        }
    }
    if let Some(max) = schema.get("maxItems").and_then(|v| v.as_u64()) {
        if n > max {
            push(errors, path, format!("{max} 個以内にしてください"));
        }
    }
    if schema.get("uniqueItems") == Some(&Value::Bool(true)) {
        for (i, a) in items.iter().enumerate() {
            if items[..i].iter().any(|b| same(a, b)) {
                push(errors, path, "同じものが重なっています");
                break;
            }
        }
    }
    if let Some(item_schema) = schema.get("items") {
        for (i, item) in items.iter().enumerate() {
            check(item, item_schema, &format!("{path}/{i}"), errors);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema() -> Value {
        json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "minLength": 1, "maxLength": 5 },
                "price": { "type": "integer", "minimum": 0, "maximum": 100 },
                "filter": { "type": "string", "enum": ["all", "mine"] },
                "id": { "type": "string", "format": "uuid" },
                "date": { "type": ["string", "null"], "format": "date" },
                "url": { "type": "string", "format": "uri" },
                "ids": { "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 2, "uniqueItems": true },
                "ok": { "type": "boolean", "const": true }
            },
            "required": ["title"],
            "additionalProperties": false
        })
    }

    fn paths(v: Value) -> Vec<String> {
        validate(&v, &schema()).into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn valid_input_passes() {
        let id = "3f1c2a7e-8a3b-4c55-9d1e-0a2b3c4d5e6f";
        assert!(paths(json!({ "title": "あいうえお", "price": 100, "filter": "mine", "id": id, "date": null,
            "url": "https://example.test/x", "ids": [id], "ok": true })).is_empty());
        // 1.0 は整数として受ける
        assert!(paths(json!({ "title": "a", "price": 1.0 })).is_empty());
    }

    #[test]
    fn errors_point_to_the_field() {
        assert_eq!(paths(json!({})), vec!["/title"]);
        assert_eq!(paths(json!({ "title": "あいうえおか" })), vec!["/title"]);
        assert_eq!(paths(json!({ "title": "a", "price": -1 })), vec!["/price"]);
        assert_eq!(paths(json!({ "title": "a", "price": 1.5 })), vec!["/price"]);
        assert_eq!(paths(json!({ "title": "a", "filter": "x" })), vec!["/filter"]);
        assert_eq!(paths(json!({ "title": "a", "id": "nope" })), vec!["/id"]);
        assert_eq!(paths(json!({ "title": "a", "date": "2026-02-30" })), vec!["/date"]);
        assert_eq!(paths(json!({ "title": "a", "url": "javascript:alert(1)" })), vec!["/url"]);
        assert_eq!(paths(json!({ "title": "a", "extra": 1 })), vec!["/extra"]);
        assert_eq!(paths(json!({ "title": "a", "ok": false })), vec!["/ok"]);
        assert_eq!(paths(json!({ "title": 1 })), vec!["/title"]);
    }

    #[test]
    fn arrays_are_checked() {
        let id = "3f1c2a7e-8a3b-4c55-9d1e-0a2b3c4d5e6f";
        assert_eq!(paths(json!({ "title": "a", "ids": [id, id] })), vec!["/ids"]);
        assert_eq!(paths(json!({ "title": "a", "ids": ["x"] })), vec!["/ids/0"]);
        assert_eq!(paths(json!({ "title": "a", "ids": [id, id, id] })).len(), 2);
    }
}
