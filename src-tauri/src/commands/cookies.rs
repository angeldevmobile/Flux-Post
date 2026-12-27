use rusqlite::{Connection, Result as SqlResult};
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};
use super::history::Db;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CookieEntry {
    pub domain:    String,
    pub path:      String,
    pub name:      String,
    pub value:     String,
    pub expires:   Option<i64>,
    pub secure:    bool,
    pub http_only: bool,
    pub same_site: String,
    pub host_only: bool,
}

struct ParsedCookie {
    domain:    String,
    host_only: bool,
    path:      String,
    name:      String,
    value:     String,
    expires:   Option<i64>,
    secure:    bool,
    http_only: bool,
    same_site: String,
}

pub fn init_cookie_table(conn: &Connection) -> SqlResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS cookies (
            domain     TEXT    NOT NULL,
            path       TEXT    NOT NULL DEFAULT '/',
            name       TEXT    NOT NULL,
            value      TEXT    NOT NULL,
            expires    INTEGER,
            secure     INTEGER NOT NULL DEFAULT 0,
            http_only  INTEGER NOT NULL DEFAULT 0,
            same_site  TEXT    NOT NULL DEFAULT 'Lax',
            host_only  INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (domain, name, path)
        );",
    )
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

struct Origin {
    host: String,
    path: String,
    /// https, o esta misma maquina: los navegadores tambien mandan las cookies
    /// `Secure` a `http://localhost`, y es donde se desarrolla.
    secure: bool,
}

/// La URL la interpreta el mismo parser que hace la peticion. Cortarla a mano
/// tomaba `https://banco.com:443@otro.com/` por una peticion a banco.com y le
/// mandaba a otro.com las cookies del banco.
fn parse_origin(url: &str) -> Option<Origin> {
    let url = reqwest::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.').to_lowercase();
    let loopback = host == "localhost"
        || host.ends_with(".localhost")
        || host_ip(&host).is_some_and(|ip| ip.is_loopback());
    Some(Origin {
        secure: url.scheme() == "https" || loopback,
        path: url.path().to_string(),
        host,
    })
}

fn host_ip(host: &str) -> Option<std::net::IpAddr> {
    host.trim_start_matches('[').trim_end_matches(']').parse().ok()
}

fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain
        || (host_ip(host).is_none()
            && host.strip_suffix(domain).is_some_and(|rest| rest.ends_with('.')))
}

/// `com`, `co.uk`, `github.io`: dominios bajo los que se registra gente que no
/// tiene nada que ver entre si.
fn is_public_suffix(domain: &str) -> bool {
    psl::suffix(domain.as_bytes()).is_some_and(|s| s.as_bytes() == domain.as_bytes())
}

fn path_matches(request: &str, cookie: &str) -> bool {
    request
        .strip_prefix(cookie)
        .is_some_and(|rest| rest.is_empty() || cookie.ends_with('/') || rest.starts_with('/'))
}

/// `Wed, 21 Oct 2026 07:28:00 GMT`, y la forma antigua con guiones.
fn parse_expires(value: &str) -> Option<i64> {
    // Sin el dia de la semana: chrono rechaza la fecha entera si no cuadra.
    let date = value.split_once(',').map_or(value, |(_, d)| d).trim().replace('-', " ");
    chrono::DateTime::parse_from_rfc2822(&date).ok().map(|d| d.timestamp())
}

fn parse_set_cookie_header(header: &str, origin: &Origin) -> Option<ParsedCookie> {
    let mut parts = header.split(';');
    let nv_part = parts.next()?.trim();
    let eq = nv_part.find('=')?;
    let name = nv_part[..eq].trim().to_string();
    let value = nv_part[eq + 1..].to_string();
    if name.is_empty() {
        return None;
    }

    let mut domain: Option<String> = None;
    let mut path = "/".to_string();
    let mut expires: Option<i64> = None;
    let mut max_age: Option<i64> = None;
    let mut secure = false;
    let mut http_only = false;
    let mut same_site = "Lax".to_string();

    for attr in parts {
        let attr = attr.trim();
        let lower = attr.to_lowercase();
        if lower.starts_with("domain=") {
            let d = attr[7..].trim().trim_start_matches('.').to_lowercase();
            if !d.is_empty() {
                domain = Some(d);
            }
        } else if lower.starts_with("path=") {
            let p = attr[5..].trim().to_string();
            if p.starts_with('/') {
                path = p;
            }
        } else if let Some(rest) = lower.strip_prefix("max-age=") {
            if let Ok(secs) = rest.trim().parse::<i64>() {
                max_age = Some(now_secs().saturating_add(secs));
            }
        } else if lower.starts_with("expires=") {
            expires = parse_expires(&attr[8..]);
        } else if lower == "secure" {
            secure = true;
        } else if lower == "httponly" {
            http_only = true;
        } else if let Some(rest) = lower.strip_prefix("samesite=") {
            same_site = match rest.trim() {
                "strict" => "Strict",
                "none"   => "None",
                _        => "Lax",
            }
            .to_string();
        }
    }

    // Un servidor solo puede guardar cookies para si mismo o para un dominio
    // suyo por encima. Si no, otro.com deja una sesion elegida por el en banco.com.
    let (domain, host_only) = match domain {
        None => (origin.host.clone(), true),
        Some(d) if !domain_matches(&origin.host, &d) => return None,
        Some(d) if is_public_suffix(&d) => {
            if d != origin.host {
                return None;
            }
            (d, true)
        }
        Some(d) => (d, false),
    };
    if secure && !origin.secure {
        return None;
    }

    Some(ParsedCookie {
        domain,
        host_only,
        path,
        name,
        value,
        // Max-Age manda sobre Expires cuando vienen los dos.
        expires: max_age.or(expires),
        secure,
        http_only,
        same_site,
    })
}

// Called from http.rs after a response is received.
pub fn save_cookies_from_headers(
    conn: &Connection,
    request_url: &str,
    set_cookie_headers: &[String],
) -> SqlResult<()> {
    let Some(origin) = parse_origin(request_url) else { return Ok(()) };
    let now = now_secs();

    for header in set_cookie_headers {
        let Some(c) = parse_set_cookie_header(header, &origin) else { continue };

        // Expired or max-age=0 → delete
        if let Some(exp) = c.expires {
            if exp <= now {
                conn.execute(
                    "DELETE FROM cookies WHERE domain=?1 AND name=?2 AND path=?3",
                    rusqlite::params![c.domain, c.name, c.path],
                )?;
                continue;
            }
        }

        conn.execute(
            "INSERT INTO cookies
               (domain, path, name, value, expires, secure, http_only, same_site, host_only, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(domain, name, path) DO UPDATE SET
               value=excluded.value, expires=excluded.expires,
               secure=excluded.secure, http_only=excluded.http_only,
               same_site=excluded.same_site, host_only=excluded.host_only",
            rusqlite::params![
                c.domain, c.path, c.name, c.value,
                c.expires, c.secure as i32, c.http_only as i32,
                c.same_site, c.host_only as i32, now,
            ],
        )?;
    }
    Ok(())
}

// Called from http.rs before a request is sent.
// Returns a "Cookie: name=val; name2=val2" header value (empty string if none).
pub fn get_cookie_header_for_url(conn: &Connection, request_url: &str) -> SqlResult<String> {
    let Some(origin) = parse_origin(request_url) else { return Ok(String::new()) };
    let now = now_secs();

    // Purge expired entries
    let _ = conn.execute(
        "DELETE FROM cookies WHERE expires IS NOT NULL AND expires <= ?1",
        rusqlite::params![now],
    );

    let mut stmt = conn.prepare(
        "SELECT name, value, domain, host_only, path, secure FROM cookies
          WHERE expires IS NULL OR expires > ?1
          ORDER BY length(path) DESC, created_at",
    )?;

    let rows: Vec<(String, String, String, bool, String, bool)> = stmt
        .query_map(rusqlite::params![now], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i32>(3)? != 0,
                row.get::<_, String>(4)?,
                row.get::<_, i32>(5)? != 0,
            ))
        })?
        .filter_map(|r| r.ok())
        .collect();

    let header = rows
        .into_iter()
        .filter(|(_, _, domain, host_only, path, secure)| {
            let host_ok = if *host_only {
                origin.host == *domain
            } else {
                domain_matches(&origin.host, domain)
            };
            host_ok && path_matches(&origin.path, path) && (origin.secure || !secure)
        })
        .map(|(name, value, ..)| format!("{}={}", name, value))
        .collect::<Vec<_>>()
        .join("; ");

    Ok(header)
}

//    Tauri commands                                                           

#[tauri::command]
pub fn get_all_cookies(db: tauri::State<Db>) -> Result<Vec<CookieEntry>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let now = now_secs();

    let _ = conn.execute(
        "DELETE FROM cookies WHERE expires IS NOT NULL AND expires <= ?1",
        rusqlite::params![now],
    );

    let mut stmt = conn
        .prepare(
            "SELECT domain, path, name, value, expires, secure, http_only, same_site, host_only
               FROM cookies ORDER BY domain, name",
        )
        .map_err(|e| e.to_string())?;

    let entries = stmt
        .query_map([], |row| {
            Ok(CookieEntry {
                domain:    row.get(0)?,
                path:      row.get(1)?,
                name:      row.get(2)?,
                value:     row.get(3)?,
                expires:   row.get(4)?,
                secure:    row.get::<_, i32>(5)? != 0,
                http_only: row.get::<_, i32>(6)? != 0,
                same_site: row.get(7)?,
                host_only: row.get::<_, i32>(8)? != 0,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    Ok(entries)
}

#[tauri::command]
pub fn delete_cookie(
    db: tauri::State<Db>,
    domain: String,
    name: String,
    path: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM cookies WHERE domain=?1 AND name=?2 AND path=?3",
        rusqlite::params![domain, name, path],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_cookies(
    db: tauri::State<Db>,
    domain: Option<String>,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    match domain {
        Some(d) => conn.execute("DELETE FROM cookies WHERE domain=?1", rusqlite::params![d]),
        None    => conn.execute("DELETE FROM cookies", []),
    }
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init_cookie_table(&c).unwrap();
        c
    }
    fn set(c: &Connection, url: &str, header: &str) {
        save_cookies_from_headers(c, url, &[header.to_string()]).unwrap();
    }
    fn get(c: &Connection, url: &str) -> String {
        get_cookie_header_for_url(c, url).unwrap()
    }

    #[test]
    fn cookie_comes_back_to_its_own_host_only() {
        let c = db();
        set(&c, "https://API.bank.test:8443/login?a=1", "sid=1");
        assert_eq!(get(&c, "https://api.bank.test/x"), "sid=1");
        assert_eq!(get(&c, "https://api.bank.test?q=1"), "sid=1");
        assert_eq!(get(&c, "https://bank.test/"), "");
        assert_eq!(get(&c, "https://evilapi.bank.test/"), "");
    }

    #[test]
    fn userinfo_is_not_the_host() {
        let c = db();
        set(&c, "https://api.bank.test/login", "sid=SECRET");
        assert_eq!(get(&c, "https://api.bank.test:443@evil.test/x"), "");
        assert_eq!(get(&c, "https://api.bank.test@evil.test/x"), "");
        assert_eq!(get(&c, "https://evil.test\\@api.bank.test/x"), "");
    }

    #[test]
    fn domain_must_belong_to_the_server() {
        let c = db();
        set(&c, "https://evil.test/", "sid=x; Domain=bank.test");
        set(&c, "https://evilbank.test/", "sid=x; Domain=bank.test");
        assert_eq!(get(&c, "https://bank.test/"), "");
        set(&c, "https://api.bank.test/", "ok=1; Domain=.bank.test");
        assert_eq!(get(&c, "https://www.bank.test/"), "ok=1");
    }

    #[test]
    fn public_suffixes_cannot_hold_shared_cookies() {
        let c = db();
        set(&c, "https://evil.co.uk/", "a=1; Domain=co.uk");
        set(&c, "https://evil.github.io/", "a=1; Domain=github.io");
        set(&c, "https://evil.com/", "a=1; Domain=com");
        assert_eq!(get(&c, "https://bank.co.uk/"), "");
        assert_eq!(get(&c, "https://bank.github.io/"), "");
        assert_eq!(get(&c, "https://bank.com/"), "");
        set(&c, "http://localhost:3000/", "dev=1; Domain=localhost");
        assert_eq!(get(&c, "http://localhost:3000/"), "dev=1");
    }

    #[test]
    fn ip_domains_do_not_match_by_suffix() {
        let c = db();
        set(&c, "http://10.0.0.1/", "a=1; Domain=0.0.1");
        assert_eq!(get(&c, "http://20.0.0.1/"), "");
        set(&c, "http://10.0.0.1/", "b=1; Domain=10.0.0.1");
        assert_eq!(get(&c, "http://10.0.0.1/"), "b=1");
    }

    #[test]
    fn secure_needs_https_except_on_this_machine() {
        let c = db();
        set(&c, "https://bank.test/", "sid=1; Secure");
        assert_eq!(get(&c, "http://bank.test/"), "");
        assert_eq!(get(&c, "https://bank.test/"), "sid=1");
        set(&c, "http://bank.test/", "sid=overwritten; Secure");
        assert_eq!(get(&c, "https://bank.test/"), "sid=1");
        for local in ["http://localhost:3000/", "http://127.0.0.1:3000/", "http://[::1]:3000/"] {
            set(&c, local, "dev=1; Secure");
            assert_eq!(get(&c, local), "dev=1", "{local}");
        }
    }

    #[test]
    fn path_is_respected() {
        let c = db();
        set(&c, "https://bank.test/", "a=1; Path=/admin");
        assert_eq!(get(&c, "https://bank.test/public"), "");
        assert_eq!(get(&c, "https://bank.test/administrators"), "");
        assert_eq!(get(&c, "https://bank.test/admin"), "a=1");
        assert_eq!(get(&c, "https://bank.test/admin/users?x=1"), "a=1");
    }

    #[test]
    fn expires_deletes_and_max_age_wins() {
        let c = db();
        let url = "https://bank.test/";
        set(&c, url, "sid=1");
        set(&c, url, "sid=; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
        assert_eq!(get(&c, url), "", "logout by past date");
        set(&c, url, "sid=1");
        set(&c, url, "sid=; expires=Thu, 01-Jan-1970 00:00:00 GMT");
        assert_eq!(get(&c, url), "", "old date format");
        set(&c, url, "sid=2; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60");
        assert_eq!(get(&c, url), "sid=2");
        set(&c, url, "sid=3; Max-Age=9223372036854775807");
        assert_eq!(get(&c, url), "sid=3");
    }

    #[test]
    fn a_cookie_can_go_back_to_host_only() {
        let c = db();
        set(&c, "https://bank.test/", "a=1; Domain=bank.test");
        set(&c, "https://bank.test/", "a=2");
        assert_eq!(get(&c, "https://api.bank.test/"), "");
    }
}
