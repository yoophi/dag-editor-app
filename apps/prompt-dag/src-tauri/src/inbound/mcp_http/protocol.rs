use axum::http::HeaderMap;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

pub const MODERN: &str = "2026-07-28";
pub const VERSIONS: [&str; 4] = [MODERN, "2025-11-25", "2025-06-18", "2025-03-26"];
const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";

pub fn legacy_version(requested: Option<&str>) -> &'static str {
    VERSIONS[1..]
        .iter()
        .find(|version| Some(**version) == requested)
        .unwrap_or(&VERSIONS[1])
}

fn single_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>, Value> {
    let mut values = headers.get_all(name).iter();
    let first = values.next();
    if values.next().is_some() {
        return Err(mismatch(name));
    }
    first
        .map(|value| value.to_str().map_err(|_| mismatch(name)))
        .transpose()
}

fn mismatch(header: &str) -> Value {
    json!({ "code": -32020, "message": format!("Missing, malformed or mismatched {header} header") })
}

fn unsupported(requested: &str) -> Value {
    json!({ "code": -32022, "message": "Unsupported protocol version",
            "data": { "supported": VERSIONS, "requested": requested } })
}

/// Identify the protocol from this message, before dispatching any tool. Legacy clients
/// can omit the version header and know nothing about the modern metadata envelope.
pub fn is_modern(headers: &HeaderMap, req: &Value) -> Result<bool, Value> {
    let version = single_header(headers, "mcp-protocol-version")?;
    let method = req["method"].as_str();
    let meta = &req["params"]["_meta"];
    let body_version = meta.get(VERSION_KEY);
    if body_version.is_none()
        && meta.get(CAPABILITIES_KEY).is_none()
        && method != Some("server/discover")
        && version != Some(MODERN)
        && !headers.contains_key("mcp-method")
        && !headers.contains_key("mcp-name")
    {
        if let Some(version) = version {
            if !VERSIONS.contains(&version) {
                return Err(unsupported(version));
            }
        }
        return Ok(false);
    }

    let requested = body_version.and_then(Value::as_str).ok_or_else(||
        json!({ "code": -32602, "message": "Missing or invalid protocolVersion in params._meta" }))?;
    if version != Some(requested) {
        return Err(mismatch("MCP-Protocol-Version"));
    }
    if requested != MODERN {
        if VERSIONS.contains(&requested) {
            return Err(
                json!({ "code": -32602, "message": "Use initialize for legacy protocol revisions" }),
            );
        }
        return Err(unsupported(requested));
    }
    if !meta[CAPABILITIES_KEY].is_object() {
        return Err(
            json!({ "code": -32602, "message": "Missing or invalid clientCapabilities in params._meta" }),
        );
    }
    if method.is_none() || single_header(headers, "mcp-method")? != method {
        return Err(mismatch("Mcp-Method"));
    }
    let name = single_header(headers, "mcp-name")?;
    let field = match method {
        Some("tools/call" | "prompts/get") => Some("name"),
        Some("resources/read") => Some("uri"),
        _ => None,
    };
    if let Some(field) = field {
        let expected = req["params"][field].as_str().ok_or_else(
            || json!({ "code": -32602, "message": format!("Missing or invalid params.{field}") }),
        )?;
        let value = name.ok_or_else(|| mismatch("Mcp-Name"))?;
        let matches = match value
            .strip_prefix("=?base64?")
            .and_then(|v| v.strip_suffix("?="))
        {
            Some(encoded) => STANDARD
                .decode(encoded)
                .is_ok_and(|bytes| bytes == expected.as_bytes()),
            None => value == expected,
        };
        if !matches {
            return Err(mismatch("Mcp-Name"));
        }
    } else if name.is_some() {
        return Err(mismatch("Mcp-Name"));
    }
    Ok(true)
}
