use super::history::Db;
use super::http::{build_client, build_headers, HttpRequest, Payload};
use reqwest::{header::{HeaderMap, LOCATION}, Client, Method};
use serde::Serialize;
use std::collections::BTreeMap;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::Emitter;

const MAX_REDIRECTS: u32 = 10;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LoadTestProgress {
    pub completed: u32,
    pub errors: u32,
    pub total: u32,
    pub rps: f64,
    pub avg_ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadTestResult {
    pub total: u32,
    pub completed: u32,
    /// Respuestas 4xx y 5xx, timeouts y errores de red.
    pub errors: u32,
    pub min_ms: u64,
    pub max_ms: u64,
    pub avg_ms: f64,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub p99_ms: u64,
    pub throughput: f64,
    pub error_rate: f64,
    pub duration_secs: f64,
    /// De toda respuesta recibida, tambien 4xx y 5xx. Un timeout o un fallo de
    /// red no tiene latencia que medir.
    pub latencies: Vec<u64>,
    pub status_counts: BTreeMap<u16, u32>,
    pub timeouts: u32,
    pub network_errors: u32,
}

/// Lo que se repite en cada peticion, ya validado.
struct Target {
    client: Client,
    method: Method,
    url: String,
    headers: HeaderMap,
    payload: Payload,
    follow_redirects: bool,
    timeout: Option<Duration>,
}

enum Outcome {
    Response(u16),
    Timeout,
    Network,
}

#[derive(Default)]
struct Tally {
    latencies: Vec<u64>,
    status_counts: BTreeMap<u16, u32>,
    timeouts: u32,
    network_errors: u32,
}

/// Una peticion completa. Lee el cuerpo hasta el final: `send()` vuelve con las
/// cabeceras, y parar ahi mediria el TTFB y daria por buena una respuesta que
/// se corta a la mitad.
async fn exchange(target: &Target) -> Result<u16, Outcome> {
    let failed = |e: reqwest::Error| if e.is_timeout() { Outcome::Timeout } else { Outcome::Network };

    let req = target
        .payload
        .apply(target.client.request(target.method.clone(), &target.url).headers(target.headers.clone()))
        .map_err(|_| Outcome::Network)?;
    let mut resp = req.send().await.map_err(failed)?;

    // Mismo criterio que Send: cada salto se sigue con un GET sin headers.
    let mut hops = 0;
    while target.follow_redirects && resp.status().is_redirection() && hops < MAX_REDIRECTS {
        let Some(next) = resp
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|loc| resp.url().join(loc).ok())
        else {
            break;
        };
        resp = target.client.get(next).send().await.map_err(failed)?;
        hops += 1;
    }

    let status = resp.status().as_u16();
    while resp.chunk().await.map_err(failed)?.is_some() {}
    Ok(status)
}

async fn attempt(target: &Target) -> Outcome {
    let result = match target.timeout {
        // Envuelve el intercambio entero, redirecciones y cuerpo incluidos.
        Some(limit) => match tokio::time::timeout(limit, exchange(target)).await {
            Ok(r) => r,
            Err(_) => return Outcome::Timeout,
        },
        None => exchange(target).await,
    };
    result.map_or_else(|failure| failure, Outcome::Response)
}

async fn run<F>(target: Target, total: u32, concurrency: u32, on_progress: F) -> Result<LoadTestResult, String>
where
    F: Fn(LoadTestProgress) + Send + Sync + 'static,
{
    let total = total.max(1);
    let concurrency = concurrency.clamp(1, total);
    let step = (total / 20).max(1);

    let target = Arc::new(target);
    let on_progress = Arc::new(on_progress);
    let started = Arc::new(AtomicU32::new(0));
    let done = Arc::new(AtomicU32::new(0));
    let errors = Arc::new(AtomicU32::new(0));
    let responses = Arc::new(AtomicU32::new(0));
    let latency_sum = Arc::new(AtomicU64::new(0));
    let start = Instant::now();

    let mut workers = Vec::with_capacity(concurrency as usize);
    for _ in 0..concurrency {
        let (target, on_progress) = (target.clone(), on_progress.clone());
        let (started, done, errors) = (started.clone(), done.clone(), errors.clone());
        let (responses, latency_sum) = (responses.clone(), latency_sum.clone());

        workers.push(tokio::spawn(async move {
            let mut tally = Tally::default();
            while started.fetch_add(1, Ordering::Relaxed) < total {
                let req_start = Instant::now();
                let outcome = attempt(&target).await;
                let elapsed = req_start.elapsed().as_millis() as u64;

                let failed = match outcome {
                    Outcome::Response(status) => {
                        tally.latencies.push(elapsed);
                        *tally.status_counts.entry(status).or_default() += 1;
                        responses.fetch_add(1, Ordering::Relaxed);
                        latency_sum.fetch_add(elapsed, Ordering::Relaxed);
                        status >= 400
                    }
                    Outcome::Timeout => {
                        tally.timeouts += 1;
                        true
                    }
                    Outcome::Network => {
                        tally.network_errors += 1;
                        true
                    }
                };
                if failed {
                    errors.fetch_add(1, Ordering::Relaxed);
                }

                let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                if completed.is_multiple_of(step) || completed == total {
                    let n = responses.load(Ordering::Relaxed).max(1);
                    on_progress(LoadTestProgress {
                        completed,
                        errors: errors.load(Ordering::Relaxed),
                        total,
                        rps: completed as f64 / start.elapsed().as_secs_f64().max(0.001),
                        avg_ms: latency_sum.load(Ordering::Relaxed) as f64 / n as f64,
                    });
                }
            }
            tally
        }));
    }

    let mut all = Tally::default();
    for worker in workers {
        let tally = worker.await.map_err(|e| e.to_string())?;
        all.latencies.extend(tally.latencies);
        for (status, n) in tally.status_counts {
            *all.status_counts.entry(status).or_default() += n;
        }
        all.timeouts += tally.timeouts;
        all.network_errors += tally.network_errors;
    }

    let duration_secs = start.elapsed().as_secs_f64();
    let completed = done.load(Ordering::Relaxed);
    let errors = errors.load(Ordering::Relaxed);
    let mut lats = all.latencies;
    lats.sort_unstable();

    let n = lats.len();
    // Nearest-rank percentile: index = ceil(p/100 * n) - 1, clamped to [0, n-1]
    let pct = |p: usize| -> u64 {
        if n == 0 { return 0; }
        let idx = (n * p).div_ceil(100).saturating_sub(1).min(n - 1);
        lats[idx]
    };

    Ok(LoadTestResult {
        total,
        completed,
        errors,
        min_ms: lats.first().copied().unwrap_or(0),
        max_ms: lats.last().copied().unwrap_or(0),
        avg_ms: if n > 0 { lats.iter().sum::<u64>() as f64 / n as f64 } else { 0.0 },
        p50_ms: pct(50),
        p95_ms: pct(95),
        p99_ms: pct(99),
        throughput: completed as f64 / duration_secs.max(0.001),
        error_rate: errors as f64 / total as f64 * 100.0,
        duration_secs,
        latencies: lats,
        status_counts: all.status_counts,
        timeouts: all.timeouts,
        network_errors: all.network_errors,
    })
}

fn target_from(request: &HttpRequest, headers: HeaderMap) -> Result<Target, String> {
    Ok(Target {
        client: build_client(request)?,
        method: Method::from_str(&request.method).map_err(|e| e.to_string())?,
        // Validada aqui: si no, una url mal escrita saldria como N errores de red.
        url: reqwest::Url::parse(&request.url)
            .map_err(|e| format!("Invalid URL: {e}"))?
            .to_string(),
        headers,
        payload: Payload::from_request(request)?,
        follow_redirects: request.follow_redirects.unwrap_or(true),
        timeout: request.timeout_ms.map(Duration::from_millis),
    })
}

#[tauri::command]
pub async fn run_load_test(
    window: tauri::Window,
    db: tauri::State<'_, Db>,
    request: HttpRequest,
    total: u32,
    concurrency: u32,
) -> Result<LoadTestResult, String> {
    let (headers, _) = build_headers(&db, &request)?;
    let target = target_from(&request, headers)?;
    run(target, total, concurrency, move |p| {
        let _ = window.emit("load-test-progress", p);
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Request, response::IntoResponse, Router};
    use serde_json::json;

    /// `/echo` solo responde 200 si llegan el header, el metodo y el cuerpo.
    async fn handler(req: Request) -> axum::response::Response {
        let path = req.uri().path().to_string();
        let authed = req.headers().get("authorization").is_some_and(|v| v == "Bearer t");
        let post = req.method() == "POST";
        let body = axum::body::to_bytes(req.into_body(), 1024).await.unwrap();
        let status = match path.as_str() {
            "/echo" if authed && post && &body[..] == b"hola" => 200,
            "/echo" => 401,
            "/missing" => 404,
            "/broken" => 500,
            "/redirect" => return (http::StatusCode::FOUND, [("location", "/broken")]).into_response(),
            "/slow" => {
                tokio::time::sleep(Duration::from_secs(5)).await;
                200
            }
            _ => 200,
        };
        http::StatusCode::from_u16(status).unwrap().into_response()
    }

    async fn serve() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            axum::serve(listener, Router::new().fallback(handler)).await.unwrap();
        });
        base
    }

    async fn load(request: serde_json::Value, total: u32, concurrency: u32) -> LoadTestResult {
        let request: HttpRequest = serde_json::from_value(request).unwrap();
        let mut headers = HeaderMap::new();
        for (k, v) in &request.headers {
            headers.insert(reqwest::header::HeaderName::from_str(k).unwrap(), v.parse().unwrap());
        }
        run(target_from(&request, headers).unwrap(), total, concurrency, |_| {}).await.unwrap()
    }

    #[tokio::test]
    async fn http_errors_count_as_errors() {
        let base = serve().await;
        for (path, status) in [("/missing", 404), ("/broken", 500)] {
            let r = load(json!({"method": "GET", "url": format!("{base}{path}"), "headers": {}}), 10, 3).await;
            assert_eq!((r.completed, r.errors), (10, 10));
            assert_eq!(r.error_rate, 100.0);
            assert_eq!(r.status_counts, BTreeMap::from([(status, 10)]));
            assert_eq!(r.latencies.len(), 10, "una respuesta con error tambien tiene latencia");
        }
    }

    #[tokio::test]
    async fn sends_method_headers_and_body_every_time() {
        let base = serve().await;
        let r = load(json!({
            "method": "POST", "url": format!("{base}/echo"),
            "headers": {"Authorization": "Bearer t"}, "body": "hola",
        }), 25, 4).await;
        assert_eq!(r.status_counts, BTreeMap::from([(200, 25)]));
        assert_eq!(r.errors, 0);
    }

    #[tokio::test]
    async fn redirects_are_judged_by_the_final_status() {
        let base = serve().await;
        let url = format!("{base}/redirect");
        let followed = load(json!({"method": "GET", "url": url, "headers": {}}), 2, 1).await;
        assert_eq!(followed.status_counts, BTreeMap::from([(500, 2)]));
        let kept = load(json!({"method": "GET", "url": url, "headers": {}, "followRedirects": false}), 2, 1).await;
        assert_eq!((kept.status_counts, kept.errors), (BTreeMap::from([(302, 2)]), 0));
    }

    #[tokio::test]
    async fn timeouts_and_network_errors_are_told_apart() {
        let base = serve().await;
        let slow = load(json!({"method": "GET", "url": format!("{base}/slow"), "headers": {}, "timeoutMs": 200}), 3, 3).await;
        assert_eq!((slow.timeouts, slow.network_errors, slow.errors), (3, 0, 3));

        // Puerto recien liberado: nadie escucha.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let dead = load(json!({"method": "GET", "url": format!("http://127.0.0.1:{port}"), "headers": {}, "timeoutMs": 20000}), 2, 2).await;
        assert_eq!((dead.network_errors, dead.errors), (2, 2));
        assert!(dead.latencies.is_empty());
    }

    #[test]
    fn a_malformed_url_is_rejected_up_front() {
        let request: HttpRequest =
            serde_json::from_value(json!({"method": "GET", "url": "api.test/x", "headers": {}})).unwrap();
        assert!(target_from(&request, HeaderMap::new()).is_err());
    }
}
