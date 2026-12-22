//! Sign-ins that finish in the system browser, for the desktop app and its web version.
//!
//! On a phone the browser hands the code back to the app through a URL scheme. On a computer the
//! browser is a separate program: opening a `clanker://` link starts (or wakes) Clanker, which finds
//! the link among its arguments and brings it here. The page starts a sign-in (`/local/oauth/begin`),
//! the host opens its link in the default browser and holds the sign-in open until the provider
//! redirects back, and the page collects the result (`/local/oauth/wait`).
//!
//! The host never reads the code. It matches a redirect to the sign-in it started — same return
//! address, same `state` — and hands the whole URL back to the page, which checks the state again and
//! redeems the code with its own PKCE verifier. Nothing about the sign-in is written to the log.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Deserialize;

/// How long a sign-in waits for the browser before it's dropped. Long enough for someone to sign in
/// on another device and come back.
const PENDING_TTL: Duration = Duration::from_secs(600);

/// A cancellation is remembered for a moment, so a sign-in that starts just after it can't come back
/// to life (see [`Registry::cancel`]).
const CANCELLED_TTL: Duration = Duration::from_secs(30);

/// How long one `wait` call keeps the page's request open before it says "still waiting".
pub const WAIT: Duration = Duration::from_secs(25);

/// How often a waiting request looks at the sign-in it's holding.
const POLL: Duration = Duration::from_millis(200);

/// Whether a launch argument is a link this app answers to: its own `clanker` scheme or the one
/// Google returns an iOS-style sign-in on. The operating system hands such a link to the program
/// registered for it as an argument, and it carries a sign-in's code, so nothing here logs it.
pub fn is_link(arg: &str) -> bool {
    destination(arg).is_some_and(|d| receivable(&d.scheme))
}

/// Installs the operating system's handler for a URL scheme, so the redirect reaches this app. The
/// desktop app sets it (see `desktop/app/src/main.rs`). A host running on its own has none: it can
/// serve the web version, but a browser on it has no Clanker to come back to.
pub type Register = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// What a `wait` call found out about a sign-in.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Still waiting for the browser.
    Waiting,
    /// The browser came back with this URL. Given out once.
    Url(String),
    /// Nothing is waiting under this key: it was cancelled, ran out, or was collected already.
    Gone,
}

struct Pending {
    /// Where the sign-in expects to come back to, without its query.
    at: String,
    until: Instant,
    /// The redirect's URL, once it has arrived.
    url: Option<String>,
}

/// The sign-ins waiting for a browser.
#[derive(Default)]
pub struct Registry {
    /// By the `state` the sign-in put in its own link, which the redirect has to carry back.
    pending: tokio::sync::Mutex<HashMap<String, Pending>>,
    cancelled: tokio::sync::Mutex<HashMap<String, Instant>>,
    register: std::sync::Mutex<Option<Register>>,
}

impl Registry {
    /// Says how a scheme gets registered for this app. Called once at startup by the desktop app.
    pub fn set_register(&self, register: Register) {
        *self.register.lock().unwrap() = Some(register);
    }

    /// Starts waiting for a sign-in's redirect and answers the key its page waits under. The scheme
    /// is registered first, so the browser has somewhere to come back to.
    ///
    /// `state` must be the value the sign-in itself put in `url`: it is the only thing tying a
    /// redirect to this sign-in, and the page checks it again when the URL comes back.
    pub async fn start(&self, url: &str, redirect_uri: &str, state: &str) -> Result<(), String> {
        let target = destination(url).ok_or("The sign-in link is not a web address.")?;
        if target.scheme != "http" && target.scheme != "https" {
            return Err("The sign-in link is not a web address.".into());
        }
        let back = destination(redirect_uri).ok_or("The sign-in has no return address this app can receive.")?;
        if !receivable(&back.scheme) {
            return Err(format!("Clanker can't take a sign-in back on the {}:// scheme.", back.scheme));
        }
        if state.is_empty() || state.len() > 256 {
            return Err("The sign-in didn't give a state to bring its code back under.".into());
        }
        // The state is what ties a redirect to this sign-in, so the link and the key have to name the
        // same one. The app's states are base64url, so they never hold a "+" that a link would carry
        // as a space.
        if query_param(url, "state").as_deref() != Some(state) {
            return Err("The sign-in's state doesn't match its link.".into());
        }

        let register = self.register.lock().unwrap().clone();
        let Some(register) = register else {
            return Err(
                "Nothing here can bring the browser back to Clanker. Do this in the Clanker app, or sign in on a device that can."
                    .into(),
            );
        };
        register(&back.scheme)?;

        let mut pending = self.pending.lock().await;
        let mut cancelled = self.cancelled.lock().await;
        sweep(&mut pending, &mut cancelled);
        if !pending.contains_key(state) && !cancelled.contains_key(state) {
            pending.insert(state.to_string(), Pending { at: back.at, until: Instant::now() + PENDING_TTL, url: None });
            return Ok(());
        }
        // Either one is enough: a second sign-in under the same state would have its redirects
        // confused, and a cancelled one means the page has stopped listening for it.
        Err("That sign-in is already waiting, or was just cancelled. Start it again.".into())
    }

    /// Stops waiting for a sign-in, so a redirect from that browser tab can't sign in later. A
    /// cancellation that arrives while the sign-in is still being started is remembered for a moment,
    /// so the start doesn't put it back.
    pub async fn cancel(&self, state: &str) {
        let mut pending = self.pending.lock().await;
        let mut cancelled = self.cancelled.lock().await;
        sweep(&mut pending, &mut cancelled);
        pending.remove(state);
        cancelled.insert(state.to_string(), Instant::now());
    }

    /// Whether a sign-in is still waiting under this key. A page's cancellation takes it away, so
    /// this is how the host knows not to open a browser for a sign-in nobody is waiting for any more.
    pub async fn waiting(&self, state: &str) -> bool {
        let pending = self.pending.lock().await;
        pending.get(state).is_some_and(|e| e.until > Instant::now())
    }

    /// What a page waiting under `state` should do next. Handing back the URL uses it up.
    pub async fn outcome(&self, state: &str) -> Outcome {
        let mut pending = self.pending.lock().await;
        match pending.get_mut(state) {
            None => Outcome::Gone,
            Some(entry) if entry.until <= Instant::now() => {
                pending.remove(state);
                Outcome::Gone
            }
            Some(entry) => match entry.url.take() {
                Some(url) => {
                    pending.remove(state);
                    Outcome::Url(url)
                }
                None => Outcome::Waiting,
            },
        }
    }

    /// Hands a link the operating system gave this app to the sign-in it belongs to. False for any
    /// other link — another app's, or a sign-in that's over — which is then simply nothing to us.
    pub async fn deliver(&self, url: &str) -> bool {
        let Some(back) = destination(url) else { return false };
        let mut pending = self.pending.lock().await;
        let mut cancelled = self.cancelled.lock().await;
        sweep(&mut pending, &mut cancelled);
        let ours = match query_param(url, "state") {
            Some(state) => pending.get_mut(&state),
            // A refusal ("access denied") can come back without the state. It is placed when only one
            // sign-in to that address is waiting; with two or more it belongs to nobody, and those
            // pages end on their own. The page reads the error before it looks for the state.
            None if query_param(url, "error").is_some() => {
                let mut at: Vec<String> = pending.iter().filter(|(_, e)| e.at == back.at && e.url.is_none()).map(|(k, _)| k.clone()).collect();
                (at.len() == 1).then(|| at.pop()).flatten().and_then(|k| pending.get_mut(&k))
            }
            None => None,
        };
        match ours {
            // The address has to match too, so a link from another provider's sign-in, or a made-up
            // one carrying someone else's state, isn't handed to it.
            Some(entry) if entry.at == back.at && entry.url.is_none() => {
                entry.url = Some(url.to_string());
                true
            }
            _ => false,
        }
    }
}

/// Drops sign-ins no one came back for, and cancellations that have outlived their race.
fn sweep(pending: &mut HashMap<String, Pending>, cancelled: &mut HashMap<String, Instant>) {
    let now = Instant::now();
    pending.retain(|_, e| e.until > now);
    cancelled.retain(|_, at| *at + CANCELLED_TTL > now);
}

/// A link split into what identifies where it goes: its scheme and, without the query, its address.
#[derive(Debug, PartialEq, Eq)]
struct Destination {
    scheme: String,
    at: String,
}

/// `clanker` and the scheme Google makes from an iOS client ID are the two Clanker builds register.
fn receivable(scheme: &str) -> bool {
    scheme == "clanker" || google_scheme(scheme)
}

fn google_scheme(scheme: &str) -> bool {
    let Some(id) = scheme.strip_prefix("com.googleusercontent.apps.") else { return false };
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn destination(url: &str) -> Option<Destination> {
    let parsed = url::Url::parse(url.trim()).ok()?;
    let scheme = parsed.scheme().to_lowercase();
    if scheme == "file" || scheme == "javascript" || scheme == "data" {
        return None;
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    let at = format!("{}://{}{}{}", scheme, host, port, parsed.path());
    Some(Destination { scheme, at })
}

/// A query parameter's value, as written in the link. Parameters without a value are skipped.
fn query_param(url: &str, name: &str) -> Option<String> {
    let (_, query) = url.split_once('?')?;
    let query = query.split('#').next().unwrap_or(query);
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == name).then(|| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
    })
}

// ---- The local API ------------------------------------------------------------------------------

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Uri};
use axum::Json;
use serde_json::{json, Value};

use crate::{ApiError, ApiResult, AppState};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Begin {
    url: String,
    redirect_uri: String,
    state: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Key {
    state: String,
}

fn body<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> ApiResult<T> {
    serde_json::from_slice(if bytes.is_empty() { b"{}" } else { bytes }).map_err(|e| ApiError::bad(format!("Bad request body: {e}")))
}

/// Starts a browser sign-in and opens its page in the default browser.
pub async fn begin(State(s): State<AppState>, headers: HeaderMap, uri: Uri, bytes: Bytes) -> ApiResult<Json<Value>> {
    crate::local::check(&s, &headers, &uri)?;
    let b: Begin = body(&bytes)?;
    // Checked and put on the list before the browser is opened: from the moment the page is up, its
    // redirect must have somewhere to come back to.
    s.oauth.start(&b.url, &b.redirect_uri, &b.state).await.map_err(ApiError::bad)?;
    // Someone can cancel while this is being checked, and a browser that opens after that is one the
    // person has to hunt down and close.
    if !s.oauth.waiting(&b.state).await {
        s.oauth.cancel(&b.state).await;
        return Err(ApiError::bad("That sign-in was cancelled before it opened."));
    }
    if let Err(e) = open::that_detached(&b.url) {
        s.oauth.cancel(&b.state).await;
        // The page opened no browser, so it can say so and start over.
        return Err(ApiError::internal(format!("Couldn't open the browser: {e}")));
    }
    Ok(Json(json!({ "ok": true })))
}

/// Waits up to [`WAIT`] for the sign-in's redirect. The page calls it again on "waiting".
pub async fn wait(State(s): State<AppState>, headers: HeaderMap, uri: Uri, bytes: Bytes) -> ApiResult<Json<Value>> {
    crate::local::check(&s, &headers, &uri)?;
    let k: Key = body(&bytes)?;
    if k.state.is_empty() {
        return Err(ApiError::bad("No sign-in was given."));
    }
    let deadline = Instant::now() + WAIT;
    loop {
        match s.oauth.outcome(&k.state).await {
            Outcome::Url(url) => return Ok(Json(json!({ "status": "url", "url": url }))),
            Outcome::Gone => return Ok(Json(json!({ "status": "gone", "error": "That sign-in is over." }))),
            Outcome::Waiting => {}
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(Json(json!({ "status": "waiting" })));
        }
        tokio::time::sleep(POLL.min(left)).await;
    }
}

/// Gives up on a sign-in the person cancelled.
pub async fn cancel(State(s): State<AppState>, headers: HeaderMap, uri: Uri, bytes: Bytes) -> ApiResult<Json<Value>> {
    crate::local::check(&s, &headers, &uri)?;
    let k: Key = body(&bytes)?;
    s.oauth.cancel(&k.state).await;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn registry() -> (Registry, Arc<AtomicUsize>) {
        let reg = Registry::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        reg.set_register(Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }));
        (reg, calls)
    }

    const AUTH: &str = "https://accounts.example.com/authorize?response_type=code&state=AbC123&code_challenge=x";
    const BACK: &str = "clanker://oauth/spotify";
    const STATE: &str = "AbC123";

    fn other(state: &str) -> String {
        AUTH.replace("AbC123", state)
    }

    #[tokio::test]
    async fn a_sign_in_waits_for_its_own_redirect() {
        let (reg, calls) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1, "the scheme is registered for it");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting);
        assert!(!reg.deliver("clanker://oauth/spotify?state=wrong&code=c").await, "another sign-in's state");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting);
        assert!(reg.deliver("clanker://oauth/spotify?state=AbC123&code=the-code").await);
        assert_eq!(
            reg.outcome(STATE).await,
            Outcome::Url("clanker://oauth/spotify?state=AbC123&code=the-code".into()),
            "the whole redirect goes back to the page, as it came"
        );
        assert_eq!(reg.outcome(STATE).await, Outcome::Gone, "and it is given out once");
    }

    #[tokio::test]
    async fn a_state_is_never_read_as_another_one_s() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert!(!reg.deliver("clanker://oauth/spotify?state=abc123&code=c").await, "case is part of the state");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting);
    }

    #[tokio::test]
    async fn a_link_for_another_sign_in_is_nobody_s() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert!(!reg.deliver("clanker://pair?kind=device&state=AbC123").await, "a pairing link");
        assert!(!reg.deliver("clanker://oauth/notion?state=AbC123&code=c").await, "another provider");
        assert!(!reg.deliver("https://example.com/oauth/spotify?state=AbC123").await, "a web page");
        assert!(!reg.deliver("clanker://oauth/spotify?code=c").await, "a state that isn't there");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting, "so it goes on waiting");
    }

    #[tokio::test]
    async fn a_redirect_is_collected_once_even_if_it_comes_twice() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert!(reg.deliver("clanker://oauth/spotify?state=AbC123&code=c").await);
        assert!(!reg.deliver("clanker://oauth/spotify?state=AbC123&code=c").await, "a second launch of the same link");
    }

    #[tokio::test]
    async fn a_refusal_without_a_state_belongs_to_the_only_sign_in() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert!(reg.deliver("clanker://oauth/spotify?error=access_denied").await, "the one sign-in waiting for it");
        assert_eq!(reg.outcome(STATE).await, Outcome::Url("clanker://oauth/spotify?error=access_denied".into()));

        reg.start(AUTH, BACK, STATE).await.unwrap();
        reg.start(&other("DeF456"), BACK, "DeF456").await.unwrap();
        assert!(!reg.deliver("clanker://oauth/spotify?error=access_denied").await, "it could be either one");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting);
        assert!(!reg.deliver("clanker://oauth/spotify?state=abc123").await, "not an error, and no matching state");
    }

    #[tokio::test]
    async fn a_state_that_isn_t_the_one_in_the_link_is_refused() {
        let (reg, calls) = registry();
        assert!(reg.start(AUTH, BACK, "DeF456").await.is_err(), "the link carries AbC123");
        assert_eq!(calls.load(Ordering::SeqCst), 0, "and nothing is registered for it");
        assert!(reg.start(AUTH, BACK, STATE).await.is_ok());
    }

    #[tokio::test]
    async fn two_sign_ins_under_one_state_are_refused() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        assert!(reg.start(&other(STATE), BACK, STATE).await.is_err(), "their redirects would be confused");
        assert_eq!(reg.outcome(STATE).await, Outcome::Waiting, "the first is left alone");
    }

    #[tokio::test]
    async fn cancelling_ends_a_sign_in_and_outranks_a_start_coming_after() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        reg.cancel(STATE).await;
        assert_eq!(reg.outcome(STATE).await, Outcome::Gone);
        assert!(!reg.deliver("clanker://oauth/spotify?state=AbC123&code=c").await, "the late redirect is nothing to us");
        // The page cancelled while its begin was still on its way.
        assert!(reg.start(AUTH, BACK, STATE).await.is_err());
        assert_eq!(reg.outcome(STATE).await, Outcome::Gone, "so nothing is left waiting");
    }

    #[tokio::test]
    async fn only_the_app_s_own_schemes_take_a_sign_in_back() {
        let (reg, _) = registry();
        assert!(reg.start(AUTH, "com.googleusercontent.apps.123-abc:/oauth2redirect", STATE).await.is_ok());
        assert!(reg.start(AUTH, "com.googleusercontent.apps../evil:/oauth2redirect", STATE).await.is_err());
        assert!(reg.start(AUTH, "evil://oauth/spotify", STATE).await.is_err());
        assert!(reg.start(AUTH, "http://127.0.0.1:1/callback", STATE).await.is_err());
        assert!(reg.start("file:///C:/windows/system32/calc.exe", BACK, STATE).await.is_err());
        assert!(reg.start("javascript:alert(1)", BACK, STATE).await.is_err());
        assert!(reg.start(AUTH, BACK, "").await.is_err(), "a sign-in with no state");
    }

    #[tokio::test]
    async fn without_something_to_come_back_to_no_browser_is_opened() {
        let reg = Registry::default();
        let e = reg.start(AUTH, BACK, STATE).await.unwrap_err();
        assert!(e.contains("Nothing here"), "{e}");
        assert_eq!(reg.outcome(STATE).await, Outcome::Gone);
    }

    #[tokio::test]
    async fn a_sign_in_no_one_comes_back_for_is_dropped() {
        let (reg, _) = registry();
        reg.start(AUTH, BACK, STATE).await.unwrap();
        reg.pending.lock().await.get_mut(STATE).unwrap().until = Instant::now() - Duration::from_secs(1);
        assert_eq!(reg.outcome(STATE).await, Outcome::Gone);
        assert!(!reg.deliver("clanker://oauth/spotify?state=AbC123&code=c").await);
    }

    #[test]
    fn a_launch_argument_is_a_link_only_of_ours() {
        assert!(is_link("clanker://oauth/spotify?state=1&code=2"));
        assert!(is_link("com.googleusercontent.apps.123-abc:/oauth2redirect?code=2"));
        assert!(!is_link("https://accounts.spotify.com/authorize"), "a web page");
        assert!(!is_link("mailto:someone@example.com"), "another app's scheme");
        assert!(!is_link("clanker"), "a scheme with nothing after it");
        assert!(!is_link("C:\\Users\\Dani\\notes.md"), "a file");
        assert!(!is_link(""));
    }

    #[test]
    fn google_s_schemes_are_the_ones_builds_register() {
        assert!(receivable("clanker"));
        assert!(receivable("com.googleusercontent.apps.1234567890-abcdef0123456789"));
        assert!(!receivable("com.googleusercontent.apps."));
        assert!(!receivable("com.googleusercontent.apps.a b"));
        assert!(!receivable("http"));
        assert!(!receivable("mailto"));
    }

    #[test]
    fn return_addresses_are_compared_without_their_query() {
        assert_eq!(destination("clanker://oauth/Notion?code=1").unwrap().at, "clanker://oauth/Notion");
        assert_eq!(
            destination("com.googleusercontent.apps.123-abc:/oauth2redirect?code=1").unwrap().at,
            "com.googleusercontent.apps.123-abc:///oauth2redirect"
        );
        assert_eq!(destination("  clanker://oauth/x  ").unwrap().scheme, "clanker");
        assert!(destination("not a link").is_none());
    }

    #[test]
    fn query_parameters_are_read_as_written() {
        assert_eq!(query_param("a://b?state=x%2Fy&c=1", "state").as_deref(), Some("x/y"));
        assert_eq!(query_param("a://b?state=1&flag&c=2#frag", "flag").as_deref(), None, "no value to give");
        assert_eq!(query_param("a://b?flag&state=9", "flag"), None);
        assert_eq!(query_param("a://b?flag&state=9", "state").as_deref(), Some("9"), "a valueless one doesn't hide it");
        assert_eq!(query_param("a://b/no/query", "state"), None);
        assert_eq!(query_param("a://b?state=1#f", "state").as_deref(), Some("1"));
        assert_eq!(query_param("a://b?c=1#state=2", "state"), None, "the fragment isn't the query");
    }

    // ---- Through the local API ----

    async fn host(tag: &str) -> (crate::Host, std::path::PathBuf) {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "clanker-oauth-test-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let h = crate::start(crate::HostOptions {
            data_dir: root.clone(),
            cache_dir: root.join("cache"),
            default_name: "Test".into(),
            secret_service: "Clanker Test".into(),
            local_port: 0,
            local_token: Some("test-local-token".into()),
        })
        .await
        .unwrap();
        (h, root)
    }

    async fn post(h: &crate::Host, path: &str, token: Option<&str>, body: serde_json::Value) -> (u16, serde_json::Value) {
        let mut req = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{}{}", h.local_port(), path))
            .header("Content-Type", "application/json")
            .body(body.to_string());
        if let Some(t) = token {
            req = req.header("X-Clanker-Local", t);
        }
        let res = req.send().await.unwrap();
        let status = res.status().as_u16();
        (status, serde_json::from_str(&res.text().await.unwrap_or_default()).unwrap_or_default())
    }

    #[tokio::test]
    async fn the_sign_in_routes_need_the_local_token() {
        let (h, root) = host("token").await;
        for path in ["/local/oauth/begin", "/local/oauth/wait", "/local/oauth/cancel"] {
            for (status, _) in [
                post(&h, path, None, serde_json::json!({})).await,
                post(&h, path, Some("not-the-token"), serde_json::json!({})).await,
            ] {
                assert_eq!(status, 401, "{path} answered {status} without the right token");
            }
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn waiting_and_cancelling_answer_to_the_page() {
        let (h, root) = host("routes").await;
        let (status, gone) = post(&h, "/local/oauth/wait", Some("test-local-token"), serde_json::json!({ "state": "never" })).await;
        assert_eq!(status, 200);
        assert_eq!(gone["status"], "gone");
        let (status, _) = post(&h, "/local/oauth/wait", Some("test-local-token"), serde_json::json!({})).await;
        assert_eq!(status, 400, "a wait with no sign-in named");
        assert_eq!(post(&h, "/local/oauth/cancel", Some("test-local-token"), serde_json::json!({ "state": "never" })).await.0, 200);
        // A sign-in Clanker can't receive is refused before any browser is opened, so `begin` is only
        // called here for that case.
        let (status, _) = post(&h, "/local/oauth/begin", Some("test-local-token"), serde_json::json!({"url": AUTH, "redirectUri": "evil://x", "state": STATE})).await;
        assert_eq!(status, 400, "a scheme Clanker doesn't have");
        let _ = std::fs::remove_dir_all(root);
    }
}
