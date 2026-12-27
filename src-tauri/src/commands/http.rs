use base64::Engine as _;
use futures_util::StreamExt;
use reqwest::{header::{HeaderMap, HeaderName, HeaderValue, SET_COOKIE}, Client, Method, Proxy};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::time::Instant;
use super::history::Db;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultipartField {
    pub key: String,
    pub value: Option<String>,
    pub file_base64: Option<String>,
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub body_base64: Option<String>,
    pub multipart_fields: Option<Vec<MultipartField>>,
    pub timeout_ms: Option<u64>,
    pub follow_redirects: Option<bool>,
    pub ssl_verify: Option<bool>,
    pub proxy_http: Option<String>,
    pub proxy_https: Option<String>,
    pub no_proxy: Option<String>,
    pub proxy_ssl_verify: Option<bool>,
    pub client_cert_pem: Option<String>,
    pub client_key_pem: Option<String>,
    pub use_cookies: Option<bool>,
    pub connect_timeout_ms: Option<u64>,
    pub read_timeout_ms: Option<u64>,
    pub max_response_bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub duration_ms: u64,
    pub ttfb_ms: u64,
    pub download_ms: u64,
    pub size: usize,
    pub body_encoding: String, // "text" | "base64"
    pub set_cookies: Vec<String>,
    pub sent_cookies: Vec<String>,
}

/// Cliente con los ajustes de red de la peticion. Lo comparten Send y el load
/// test: cuando cada uno armaba el suyo, el load test ignoraba proxy y mTLS.
pub(super) fn build_client(request: &HttpRequest) -> Result<Client, String> {
    let ssl_verify = request.ssl_verify.unwrap_or(true);
    let proxy_ssl_verify = request.proxy_ssl_verify.unwrap_or(true);

    let has_proxy = request.proxy_http.as_ref().map(|s| !s.is_empty()).unwrap_or(false)
        || request.proxy_https.as_ref().map(|s| !s.is_empty()).unwrap_or(false);

    // When a proxy is in use, also consider proxy_ssl_verify for cert validation
    let effective_ssl_verify = ssl_verify && (!has_proxy || proxy_ssl_verify);

    // Always disable auto-redirect so we can manually follow and capture Set-Cookie from each hop
    let redirect_policy = reqwest::redirect::Policy::none();

    let mut builder = Client::builder()
        .danger_accept_invalid_certs(!effective_ssl_verify)
        .redirect(redirect_policy);

    if let Some(ms) = request.connect_timeout_ms {
        builder = builder.connect_timeout(std::time::Duration::from_millis(ms));
    }
    if let Some(ms) = request.read_timeout_ms {
        builder = builder.read_timeout(std::time::Duration::from_millis(ms));
    }

    if let Some(ref proxy_url) = request.proxy_http {
        if !proxy_url.is_empty() {
            let mut proxy = Proxy::http(proxy_url).map_err(|e| e.to_string())?;
            if let Some(ref no_proxy) = request.no_proxy {
                if !no_proxy.is_empty() {
                    proxy = proxy.no_proxy(reqwest::NoProxy::from_string(no_proxy));
                }
            }
            builder = builder.proxy(proxy);
        }
    }

    if let Some(ref proxy_url) = request.proxy_https {
        if !proxy_url.is_empty() {
            let mut proxy = Proxy::https(proxy_url).map_err(|e| e.to_string())?;
            if let Some(ref no_proxy) = request.no_proxy {
                if !no_proxy.is_empty() {
                    proxy = proxy.no_proxy(reqwest::NoProxy::from_string(no_proxy));
                }
            }
            builder = builder.proxy(proxy);
        }
    }

    // Client certificate for mutual TLS (mTLS)
    if let Some(ref cert_pem) = request.client_cert_pem {
        if !cert_pem.is_empty() {
            let key_pem = request.client_key_pem.as_deref().unwrap_or("");
            let mut combined = cert_pem.clone();
            if !key_pem.is_empty() {
                combined.push('\n');
                combined.push_str(key_pem);
            }
            let identity = reqwest::Identity::from_pem(combined.as_bytes())
                .map_err(|e| format!("Invalid client certificate: {e}"))?;
            builder = builder.identity(identity);
        }
    }

    builder.build().map_err(|e| e.to_string())
}

/// Headers de la peticion mas las cookies guardadas para esa URL. Devuelve
/// tambien las cookies enviadas, que la UI enseña.
pub(super) fn build_headers(
    db: &Db,
    request: &HttpRequest,
) -> Result<(HeaderMap, Vec<String>), String> {
    let mut header_map = HeaderMap::new();
    for (k, v) in &request.headers {
        let name = HeaderName::from_str(k).map_err(|e| e.to_string())?;
        let value = HeaderValue::from_str(v).map_err(|e| e.to_string())?;
        header_map.insert(name, value);
    }

    // Inject stored cookies for this URL when cookie jar is enabled
    let mut sent_cookies: Vec<String> = Vec::new();
    if request.use_cookies.unwrap_or(false) {
        if let Ok(conn) = db.0.lock() {
            if let Ok(cookie_header) = super::cookies::get_cookie_header_for_url(&conn, &request.url) {
                if !cookie_header.is_empty() && !header_map.contains_key(reqwest::header::COOKIE) {
                    if let Ok(val) = HeaderValue::from_str(&cookie_header) {
                        header_map.insert(reqwest::header::COOKIE, val);
                    }
                }
                sent_cookies = cookie_header
                    .split(';')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }
    }

    Ok((header_map, sent_cookies))
}

/// Cuerpo ya decodificado, para poder mandarlo muchas veces sin repetir el
/// base64 en cada envio.
pub(super) enum Payload {
    Empty,
    Raw(bytes::Bytes),
    Multipart(Vec<PayloadPart>),
}

pub(super) enum PayloadPart {
    Text { key: String, value: String },
    File { key: String, data: Vec<u8>, name: String, mime: String },
}

impl Payload {
    pub(super) fn from_request(request: &HttpRequest) -> Result<Self, String> {
        let decode = |b64: &str| {
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| e.to_string())
        };

        if let Some(fields) = &request.multipart_fields {
            let mut parts = Vec::new();
            for field in fields.iter().filter(|f| f.enabled && !f.key.is_empty()) {
                if let Some(b64) = &field.file_base64 {
                    parts.push(PayloadPart::File {
                        key: field.key.clone(),
                        data: decode(b64)?,
                        name: field.file_name.clone().unwrap_or_default(),
                        mime: field
                            .mime_type
                            .clone()
                            .unwrap_or_else(|| "application/octet-stream".into()),
                    });
                } else if let Some(value) = &field.value {
                    parts.push(PayloadPart::Text { key: field.key.clone(), value: value.clone() });
                }
            }
            return Ok(Self::Multipart(parts));
        }
        if let Some(b64) = &request.body_base64 {
            return Ok(Self::Raw(decode(b64)?.into()));
        }
        Ok(match &request.body {
            Some(body) => Self::Raw(body.clone().into()),
            None => Self::Empty,
        })
    }

    pub(super) fn apply(
        &self,
        req: reqwest::RequestBuilder,
    ) -> Result<reqwest::RequestBuilder, String> {
        Ok(match self {
            Self::Empty => req,
            Self::Raw(data) => req.body(data.clone()),
            Self::Multipart(parts) => {
                let mut form = reqwest::multipart::Form::new();
                for part in parts {
                    form = match part {
                        PayloadPart::Text { key, value } => form.text(key.clone(), value.clone()),
                        PayloadPart::File { key, data, name, mime } => form.part(
                            key.clone(),
                            reqwest::multipart::Part::bytes(data.clone())
                                .file_name(name.clone())
                                .mime_str(mime)
                                .map_err(|e| e.to_string())?,
                        ),
                    };
                }
                req.multipart(form)
            }
        })
    }
}

fn set_cookies_of(resp: &reqwest::Response) -> Vec<String> {
    resp.headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .collect()
}

/// Sigue las redirecciones a mano para no perder las cookies de cada salto, y
/// las apunta con la URL que las envio: guardarlas todas a nombre de la primera
/// dejaba que el destino de una redireccion escribiera cookies en el origen.
async fn follow(
    client: &reqwest::Client,
    mut resp: reqwest::Response,
    cookies_by_url: &mut Vec<(String, Vec<String>)>,
) -> Result<reqwest::Response, String> {
    let mut hops = 0u32;
    while resp.status().is_redirection() && hops < 10 {
        let Some(location) = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
        else {
            break;
        };
        // Use the response URL to correctly resolve relative redirects
        let next_url = resp
            .url()
            .join(location)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| location.to_string());
        cookies_by_url.push((resp.url().to_string(), set_cookies_of(&resp)));
        resp = client.get(&next_url).send().await.map_err(|e| e.to_string())?;
        hops += 1;
    }
    Ok(resp)
}

#[tauri::command]
pub async fn send_request(
    db: tauri::State<'_, Db>,
    request: HttpRequest,
) -> Result<HttpResponse, String> {
    let follow_redirects = request.follow_redirects.unwrap_or(true);
    let client = build_client(&request)?;
    let method = Method::from_str(&request.method).map_err(|e| e.to_string())?;
    let (header_map, sent_cookies) = build_headers(&db, &request)?;

    let mut req = Payload::from_request(&request)?
        .apply(client.request(method, &request.url).headers(header_map))?;

    if let Some(ms) = request.timeout_ms {
        req = req.timeout(std::time::Duration::from_millis(ms));
    }

    let start = Instant::now();
    let mut resp = req.send().await.map_err(|e| e.to_string())?;

    // TTFB: time to first byte of the *initial* request (before any redirect hops)
    let ttfb_ms = start.elapsed().as_millis() as u64;

    // Por cada respuesta, quien la mando y sus cookies, en orden de llegada.
    let mut cookies_by_url: Vec<(String, Vec<String>)> = Vec::new();
    if follow_redirects {
        resp = follow(&client, resp, &mut cookies_by_url).await?;
    }
    cookies_by_url.push((resp.url().to_string(), set_cookies_of(&resp)));

    let status = resp.status();
    let status_text = status.canonical_reason().unwrap_or("Unknown").to_string();

    let set_cookies: Vec<String> =
        cookies_by_url.iter().flat_map(|(_, cookies)| cookies.clone()).collect();

    let mut resp_headers = HashMap::new();
    for (k, v) in resp.headers() {
        resp_headers.insert(
            k.to_string(),
            v.to_str().unwrap_or("").to_string(),
        );
    }

    // Persist cookies to SQLite when cookie jar is enabled
    if request.use_cookies.unwrap_or(false) && !set_cookies.is_empty() {
        if let Ok(conn) = db.0.lock() {
            for (url, cookies) in &cookies_by_url {
                let _ = super::cookies::save_cookies_from_headers(&conn, url, cookies);
            }
        }
    }

    let ct = resp_headers
        .get("content-type")
        .map(|s| s.as_str())
        .unwrap_or("")
        .to_lowercase();

    let is_binary = ct.starts_with("image/")
        || ct.contains("application/octet-stream")
        || ct.contains("application/pdf");

    let bytes = collect_body(resp, request.max_response_bytes).await?;
    let (body, body_encoding, size) = if is_binary {
        let sz = bytes.len();
        (base64::engine::general_purpose::STANDARD.encode(&bytes), "base64".to_string(), sz)
    } else {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let sz = text.len();
        (text, "text".to_string(), sz)
    };

    let duration_ms = start.elapsed().as_millis() as u64;
    let download_ms = duration_ms.saturating_sub(ttfb_ms);

    Ok(HttpResponse {
        status: status.as_u16(),
        status_text,
        headers: resp_headers,
        set_cookies,
        sent_cookies,
        body,
        duration_ms,
        ttfb_ms,
        download_ms,
        size,
        body_encoding,
    })
}

fn human_mb(bytes: u64) -> String {
    format!("{:.1} MB", bytes as f64 / 1_048_576.0)
}

/// Devuelve `true` si añadir `incoming` a lo ya recibido pasa del tope.
fn exceeds(received: u64, incoming: u64, max: u64) -> bool {
    received.saturating_add(incoming) > max
}

/// Lee el cuerpo respetando el tope de tamaño. Sin tope se lee de una vez.
/// Con tope, se corta antes de descargar si el Content-Length ya lo supera, y
/// si no viene declarado se corta durante el streaming.
async fn collect_body(
    resp: reqwest::Response,
    max_bytes: Option<u64>,
) -> Result<Vec<u8>, String> {
    let Some(max) = max_bytes else {
        return resp.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string());
    };

    if let Some(declared) = resp.content_length() {
        if declared > max {
            return Err(format!(
                "Response is {} but the limit is {}. Raise 'Max response size' in Settings → Proxy & Network.",
                human_mb(declared), human_mb(max),
            ));
        }
    }

    let mut out: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        if exceeds(out.len() as u64, chunk.len() as u64, max) {
            return Err(format!(
                "Response exceeded the {} limit. Raise 'Max response size' in Settings → Proxy & Network.",
                human_mb(max),
            ));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exceeds_only_past_the_limit() {
        assert!(!exceeds(0, 100, 100), "justo en el tope cabe");
        assert!(exceeds(0, 101, 100));
        assert!(!exceeds(90, 10, 100));
        assert!(exceeds(90, 11, 100));
    }

    #[test]
    fn exceeds_does_not_overflow() {
        assert!(exceeds(u64::MAX, 1, 100));
    }

    #[test]
    fn human_mb_reads_as_megabytes() {
        assert_eq!(human_mb(1_048_576), "1.0 MB");
        assert_eq!(human_mb(52_428_800), "50.0 MB");
    }
    async fn serve_once(host: &str, response: String) -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind((host, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = s.read(&mut [0u8; 2048]).await;
            let _ = s.write_all(response.as_bytes()).await;
        });
        port
    }

    #[tokio::test]
    async fn redirect_cookies_belong_to_the_host_that_sent_them() {
        use super::super::cookies::{get_cookie_header_for_url, init_cookie_table, save_cookies_from_headers};

        let end = "Content-Length: 0\r\nConnection: close\r\n\r\n";
        let target = serve_once(
            "localhost",
            format!("HTTP/1.1 200 OK\r\nSet-Cookie: sid=planted\r\n{end}"),
        )
        .await;
        let first = serve_once(
            "127.0.0.1",
            format!("HTTP/1.1 302 Found\r\nSet-Cookie: own=1\r\nLocation: http://localhost:{target}/\r\n{end}"),
        )
        .await;

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap();
        let resp = client.get(format!("http://127.0.0.1:{first}/")).send().await.unwrap();
        let mut hops = Vec::new();
        let resp = follow(&client, resp, &mut hops).await.unwrap();
        hops.push((resp.url().to_string(), set_cookies_of(&resp)));

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        init_cookie_table(&conn).unwrap();
        for (url, cookies) in &hops {
            save_cookies_from_headers(&conn, url, cookies).unwrap();
        }
        let sent = |url: &str| get_cookie_header_for_url(&conn, url).unwrap();
        assert_eq!(sent("http://127.0.0.1/"), "own=1");
        assert_eq!(sent("http://localhost/"), "sid=planted");
    }
}
