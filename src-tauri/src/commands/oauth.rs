use base64::Engine as _;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio::task::{JoinHandle, JoinSet};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OAuthToken {
    pub access_token: String,
    pub token_type: String,
    pub expires_in: Option<u64>,
    pub refresh_token: Option<String>,
    pub scope: Option<String>,
}

fn generate_code_verifier() -> String {
    let bytes: Vec<u8> = (0..32).map(|_| rand::random::<u8>()).collect();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&bytes)
}

fn s256_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

/// Lo que tarda como mucho alguien en iniciar sesion en el navegador.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

/// Espera el codigo que trae el navegador. Las peticiones que no son la vuelta
/// del login (favicon, conexiones que abre el navegador por adelantado, otra
/// pagina probando puertos) se contestan y se sigue esperando.
async fn wait_for_code(
    listener: TcpListener,
    state: Option<&str>,
    timeout: Duration,
) -> Result<String, String> {
    let wait = async {
        // Una tarea por conexion: una que no manda nada no frena a las demas.
        let mut open = JoinSet::new();
        loop {
            tokio::select! {
                conn = listener.accept() => {
                    let (stream, _) = conn.map_err(|e| e.to_string())?;
                    open.spawn(handle_callback(stream, state.map(str::to_string)));
                }
                Some(done) = open.join_next() => {
                    if let Ok(Some(result)) = done {
                        return result;
                    }
                }
            }
        }
    };
    tokio::time::timeout(timeout, wait)
        .await
        .unwrap_or_else(|_| Err("Timed out waiting for the browser. Try again.".into()))
}

async fn handle_callback(
    mut stream: TcpStream,
    state: Option<String>,
) -> Option<Result<String, String>> {
    let mut line = String::new();
    BufReader::new(&mut stream).take(16 * 1024).read_line(&mut line).await.ok()?;
    // "GET /callback?code=xxx&state=yyy HTTP/1.1"
    let result = read_callback(line.split_whitespace().nth(1)?, state.as_deref());

    let (status, title, detail) = match &result {
        Some(Ok(_)) => ("200 OK", "Authentication Successful", "You can close this tab and return to Flux."),
        Some(Err(_)) => ("400 Bad Request", "Authentication Failed", "Return to Flux to see what happened."),
        None => ("404 Not Found", "Nothing here", "This address is only used to finish signing in to Flux."),
    };
    let html = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n\
        <html><body style='font-family:sans-serif;text-align:center;padding:48px;background:#0A0A0A;color:#E4E4E7'>\
        <h2 style='color:#A855F7'>{title}</h2>\
        <p>{detail}</p>\
        </body></html>"
    );
    let _ = stream.write_all(html.as_bytes()).await;
    let _ = stream.shutdown().await;
    result
}

/// `None` si la peticion no es la vuelta de este login.
fn read_callback(target: &str, state: Option<&str>) -> Option<Result<String, String>> {
    let url = reqwest::Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    let param = |name: &str| {
        url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
    };
    let code = param("code");
    let error = param("error");
    if code.is_none() && error.is_none() {
        return None;
    }
    if let Some(expected) = state {
        match param("state") {
            Some(got) if got == expected => {}
            Some(_) => return None,
            None => return Some(Err("The authorization server did not return `state`.".into())),
        }
    }
    if let Some(error) = error {
        let detail = param("error_description").unwrap_or_default();
        return Some(Err(format!("{error}: {detail}").trim_end_matches(": ").to_string()));
    }
    code.map(Ok)
}

/// La URL la escribe la coleccion, que puede ser ajena: solo se abre en el
/// navegador si es una pagina web, no un programa ni un fichero local.
fn build_auth_url(
    auth_url: &str,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    scopes: &str,
) -> Result<String, String> {
    let mut url = reqwest::Url::parse(auth_url.trim()).map_err(|e| format!("Invalid Auth URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("The Auth URL must start with http:// or https://".into());
    }
    let mut query = match url.query() {
        Some(q) if !q.is_empty() => format!("{q}&"),
        _ => String::new(),
    };
    query.push_str(&format!(
        "response_type=code&client_id={}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state={}",
        urlencoding::encode(client_id),
        urlencoding::encode(redirect_uri),
        urlencoding::encode(challenge),
        urlencoding::encode(state),
    ));
    if !scopes.trim().is_empty() {
        query.push_str(&format!("&scope={}", urlencoding::encode(scopes)));
    }
    url.set_query(Some(&query));
    url.set_fragment(None);
    Ok(url.into())
}

/// El login en curso de cada tipo. Empezar otro corta el anterior, que si no
/// seguiria ocupando el puerto y avisaria de su error encima del nuevo.
type Pending = Mutex<Option<JoinHandle<()>>>;
static REQUEST_LOGIN: Pending = Mutex::const_new(None);
static ACCOUNT_LOGIN: Pending = Mutex::const_new(None);

async fn cancel_previous(slot: &mut Option<JoinHandle<()>>) {
    if let Some(task) = slot.take() {
        task.abort();
        let _ = task.await;
    }
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

fn token_from_json(json: &serde_json::Value) -> Result<OAuthToken, String> {
    if let Some(err) = json.get("error") {
        let desc = json.get("error_description").and_then(|d| d.as_str()).unwrap_or("");
        return Err(format!("{}: {}", err.as_str().unwrap_or("oauth_error"), desc));
    }
    let text = |key: &str| json[key].as_str().map(|s| s.to_string());
    Ok(OAuthToken {
        access_token: text("access_token")
            .filter(|t| !t.is_empty())
            .ok_or("The token endpoint did not return an access_token")?,
        token_type: text("token_type").unwrap_or_else(|| "Bearer".into()),
        expires_in: json["expires_in"].as_u64(),
        refresh_token: text("refresh_token"),
        scope: text("scope"),
    })
}

async fn exchange_code(
    code: &str,
    client_id: &str,
    client_secret: Option<&str>,
    verifier: &str,
    redirect_uri: &str,
    token_url: &str,
) -> Result<OAuthToken, String> {
    let client = http_client()?;

    let mut params: Vec<(&str, &str)> = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("code_verifier", verifier),
    ];

    let secret_buf;
    if let Some(s) = client_secret {
        secret_buf = s.to_string();
        params.push(("client_secret", &secret_buf));
    }

    let resp = client
        .post(token_url)
        .form(&params)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    token_from_json(&json)
}

/// Starts Authorization Code + PKCE flow. Opens browser, waits for callback,
/// exchanges code for token, emits "oauth-token" or "oauth-error" event.
/// Returns the local redirect port so the frontend knows the flow started.
#[tauri::command]
pub async fn oauth_auth_code(
    app: tauri::AppHandle,
    client_id: String,
    client_secret: Option<String>,
    auth_url: String,
    token_url: String,
    scopes: String,
) -> Result<u16, String> {
    use tauri_plugin_opener::OpenerExt;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{}/callback", port);

    let verifier = generate_code_verifier();
    let challenge = s256_challenge(&verifier);

    let state = generate_code_verifier();
    let auth_uri = build_auth_url(&auth_url, &client_id, &redirect_uri, &challenge, &state, &scopes)?;

    let mut pending = REQUEST_LOGIN.lock().await;
    cancel_previous(&mut pending).await;

    app.opener()
        .open_url(&auth_uri, None::<&str>)
        .map_err(|e| e.to_string())?;

    let app_handle = app.clone();
    *pending = Some(tokio::spawn(async move {
        match wait_for_code(listener, Some(&state), LOGIN_TIMEOUT).await {
            Ok(code) => {
                match exchange_code(
                    &code,
                    &client_id,
                    client_secret.as_deref(),
                    &verifier,
                    &redirect_uri,
                    &token_url,
                )
                .await
                {
                    Ok(token) => { let _ = app_handle.emit("oauth-token", token); }
                    Err(e) => { let _ = app_handle.emit("oauth-error", e); }
                }
            }
            Err(e) => { let _ = app_handle.emit("oauth-error", e); }
        }
    }));

    Ok(port)
}

/// Starts a local callback server on a fixed port for Supabase GitHub OAuth.
/// Emits "supabase-oauth-code" with the code when the redirect arrives.
#[tauri::command]
pub async fn start_oauth_callback(app: tauri::AppHandle) -> Result<u16, String> {
    let mut pending = ACCOUNT_LOGIN.lock().await;
    cancel_previous(&mut pending).await;

    let listener = TcpListener::bind("127.0.0.1:42813")
        .await
        .map_err(|e| format!("Port 42813 in use: {}", e))?;

    // Supabase no devuelve `state` aqui; el codigo solo sirve con el
    // verificador PKCE que guarda el cliente.
    *pending = Some(tokio::spawn(async move {
        match wait_for_code(listener, None, LOGIN_TIMEOUT).await {
            Ok(code) => { let _ = app.emit("supabase-oauth-code", code); }
            Err(e)   => { let _ = app.emit("supabase-oauth-error", e); }
        }
    }));

    Ok(42813)
}

/// Client Credentials flow. No browser needed, returns token directly.
#[tauri::command]
pub async fn oauth_client_credentials(
    client_id: String,
    client_secret: String,
    token_url: String,
    scopes: String,
) -> Result<OAuthToken, String> {
    let client = http_client()?;
    let mut params: Vec<(&str, &str)> = vec![
        ("grant_type", "client_credentials"),
        ("client_id", &client_id),
        ("client_secret", &client_secret),
    ];
    if !scopes.trim().is_empty() {
        params.push(("scope", &scopes));
    }

    let resp = client
        .post(&token_url)
        .form(&params)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    token_from_json(&json)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn run(state: Option<&'static str>, requests: &[&str]) -> Result<String, String> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        // Una conexion muda, como las que abre Chrome por adelantado.
        let _idle = TcpStream::connect(addr).await.unwrap();
        let task = tokio::spawn(wait_for_code(listener, state, Duration::from_secs(3)));
        for target in requests {
            let mut s = TcpStream::connect(addr).await.unwrap();
            s.write_all(format!("GET {target} HTTP/1.1\r\n\r\n").as_bytes()).await.unwrap();
            let _ = s.read_to_end(&mut Vec::new()).await;
        }
        task.await.unwrap()
    }

    #[tokio::test]
    async fn code_is_decoded() {
        assert_eq!(run(None, &["/callback?code=4%2F0Abc"]).await, Ok("4/0Abc".into()));
    }

    #[tokio::test]
    async fn unrelated_requests_do_not_end_the_login() {
        assert_eq!(run(None, &["/favicon.ico", "/", "/?code=ok"]).await, Ok("ok".into()));
    }

    #[tokio::test]
    async fn a_code_from_another_login_is_ignored() {
        let got = run(Some("mine"), &["/callback?code=bad&state=other", "/callback?code=ok&state=mine"]).await;
        assert_eq!(got, Ok("ok".into()));
        assert!(run(Some("mine"), &["/callback?code=ok"]).await.unwrap_err().contains("state"));
    }

    #[tokio::test]
    async fn a_denied_login_reports_why() {
        let got = run(None, &["/?error=access_denied&error_description=User+said+no"]).await;
        assert_eq!(got, Err("access_denied: User said no".into()));
    }

    #[tokio::test]
    async fn an_abandoned_login_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let got = wait_for_code(listener, None, Duration::from_millis(50)).await;
        assert!(got.unwrap_err().contains("Timed out"));
    }

    #[tokio::test]
    async fn cancelling_a_login_frees_its_port() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mut slot = Some(tokio::spawn(async move {
            let _ = wait_for_code(listener, None, LOGIN_TIMEOUT).await;
        }));
        tokio::task::yield_now().await;
        cancel_previous(&mut slot).await;
        assert!(TcpListener::bind(addr).await.is_ok());
    }

    fn auth_url(base: &str) -> Result<String, String> {
        build_auth_url(base, "id", "http://127.0.0.1:1/callback", "ch", "st", "read write")
    }

    #[test]
    fn only_web_pages_are_opened() {
        for bad in ["file:///C:/Windows/System32/calc.exe", "some-app:run", "javascript:alert(1)", "calc.exe"] {
            assert!(auth_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn existing_query_is_kept() {
        let url = auth_url("https://login.test/authorize?tenant=a#x").unwrap();
        assert!(url.starts_with("https://login.test/authorize?tenant=a&response_type=code&"), "{url}");
        assert!(url.ends_with("&state=st&scope=read%20write"), "{url}");
        assert!(auth_url("https://login.test/authorize").unwrap().contains("authorize?response_type"));
    }

    #[test]
    fn a_reply_without_token_is_an_error() {
        assert!(token_from_json(&serde_json::json!({ "message": "hi" })).is_err());
        assert_eq!(token_from_json(&serde_json::json!({ "access_token": "t" })).unwrap().token_type, "Bearer");
    }
}
