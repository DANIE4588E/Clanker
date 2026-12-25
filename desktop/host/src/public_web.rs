//! Opens links other people sent. Whoever writes to the user picks these, so they may only lead out
//! to the internet: an address on this computer or its network is refused, also when a name points
//! there or a page forwards to it. Nothing of the user's goes along: no cookies, no sign-ins.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{redirect, Client, Url};
use serde::Serialize;

use crate::whatsapp_media::{jpeg, Jpeg};

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REDIRECTS: usize = 8;
const MAX_TEXT: usize = 3 * 1024 * 1024;
const MAX_IMAGE: usize = 15 * 1024 * 1024;
/// Sites that show browsers an empty page until its scripts have run (TikTok, Instagram) still give
/// a chat app what it needs to preview the link: the title, a description and a picture.
const PREVIEW_AGENT: &str = "WhatsApp/2.23.20.0";
const BROWSER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const REFUSED: &str = "the link leads to an address on a private network";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    /// Where it ended up, after redirects.
    pub url: String,
    pub status: u16,
    #[serde(rename = "type")]
    pub kind: String,
    /// What a page says; unset for a file.
    pub text: Option<String>,
    pub image: Option<Jpeg>,
}

fn v4_public(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_multicast() || ip.is_documentation() || a == 0 || a >= 240 || (a == 100 && (64..128).contains(&b)))
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => v4_public(ip),
        IpAddr::V6(ip) => {
            let s = ip.segments();
            let inner = |hi: u16, lo: u16| Ipv4Addr::from((u32::from(hi) << 16) | u32::from(lo));
            match s {
                // An IPv4 address written, or carried, as IPv6.
                [0, 0, 0, 0, 0, 0 | 0xffff, hi, lo] => v4_public(inner(hi, lo)),
                [0x64, 0xff9b, .., hi, lo] => v4_public(inner(hi, lo)),
                [0x2002, hi, lo, ..] => v4_public(inner(hi, lo)),
                // Only 2000::/3 is handed out for the internet.
                _ => s[0] & 0xe000 == 0x2000,
            }
        }
    }
}

/// Names are looked at once they're resolved (see `PublicOnly`).
fn may_open(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && match url.host() {
            Some(url::Host::Ipv4(ip)) => is_public(ip.into()),
            Some(url::Host::Ipv6(ip)) => is_public(ip.into()),
            Some(url::Host::Domain(_)) => true,
            None => false,
        }
}

/// Leaves out private addresses as the connection is made, so a name can't change in between.
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            let public: Vec<SocketAddr> = found.iter().copied().filter(|a| is_public(a.ip())).collect();
            if public.is_empty() && !found.is_empty() {
                return Err(REFUSED.into());
            }
            Ok(Box::new(public.into_iter()) as Addrs)
        })
    }
}

fn client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .dns_resolver(std::sync::Arc::new(PublicOnly))
            // A proxy would look names up itself.
            .no_proxy()
            .timeout(TIMEOUT)
            .redirect(redirect::Policy::custom(|a| {
                if a.previous().len() > MAX_REDIRECTS {
                    a.error("it redirects too many times")
                } else if !may_open(a.url()) {
                    a.error(REFUSED)
                } else {
                    a.follow()
                }
            }))
            .build()
            .expect("a web client")
    })
}

fn why(e: &dyn std::error::Error) -> String {
    let mut last = e;
    while let Some(cause) = last.source() {
        last = cause;
    }
    last.to_string()
}

pub async fn open(url: &str) -> Result<Page, String> {
    let url = Url::parse(url.trim()).map_err(|_| "that isn’t a web address".to_string())?;
    if !may_open(&url) {
        return Err(if matches!(url.scheme(), "http" | "https") { REFUSED } else { "only web links can be opened" }.into());
    }
    let page = get(&url, PREVIEW_AGENT).await;
    match &page {
        Ok(p) if p.status < 400 => page,
        // Some turn away anything that isn't a browser.
        _ => match get(&url, BROWSER_AGENT).await {
            Ok(p) if p.status < 400 || page.is_err() => Ok(p),
            _ => page,
        },
    }
}

async fn get(url: &Url, agent: &str) -> Result<Page, String> {
    let res = client()
        .get(url.clone())
        .header("User-Agent", agent)
        .header("Accept", "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "en")
        .send()
        .await
        .map_err(|e| why(&e))?;
    let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default().split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    let mut page = Page { url: res.url().to_string(), status: res.status().as_u16(), kind, text: None, image: None };
    let image = page.kind.starts_with("image/") && page.kind != "image/svg+xml";
    let textual = page.kind.is_empty() || page.kind.starts_with("text/") || ["html", "json", "xml"].iter().any(|t| page.kind.contains(t));
    if !image && !textual {
        return Ok(page);
    }
    let max = if image { MAX_IMAGE } else { MAX_TEXT };
    let mut bytes = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        bytes.extend_from_slice(&chunk.map_err(|e| why(&e))?);
        if bytes.len() > max {
            if image {
                return Err("the picture is too large".into());
            }
            bytes.truncate(max);
            break;
        }
    }
    if image {
        page.image = Some(jpeg(bytes).await?);
    } else {
        page.text = Some(String::from_utf8_lossy(&bytes).into_owned());
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_on_the_internet() {
        for ip in ["8.8.8.8", "100.128.0.1", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1",
            "::ffff:127.0.0.1", "::127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn private_links_are_refused_however_they_are_written() {
        for url in ["http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]:8081/", "file:///c:/x", "ftp://a.com/"] {
            assert!(!may_open(&Url::parse(url).unwrap()), "{url}");
        }
        assert!(may_open(&Url::parse("https://vt.tiktok.com/x/").unwrap()));
    }

    #[tokio::test]
    async fn a_name_that_points_here_is_refused() {
        let e = open("http://localhost:9/").await.err().unwrap();
        assert!(e.contains("private network"), "{e}");
    }

    /// Needs the internet: `cargo test -p clanker-host -- --ignored opens_real_links`.
    #[tokio::test]
    #[ignore]
    async fn opens_real_links() {
        let p = open("https://www.tiktok.com/@scout2015/video/6718335390845095173").await.unwrap();
        let text = p.text.unwrap();
        assert!(text.contains("og:title"));
        let cover = text.split("og:image\" content=\"").nth(1).unwrap().split('"').next().unwrap().replace("&amp;", "&");
        assert!(open(&cover).await.unwrap().image.is_some());
        // A public redirector that forwards to this computer.
        let e = open("https://postman-echo.com/redirect-to?url=http%3A%2F%2F127.0.0.1%2F").await.err().unwrap();
        assert!(e.contains("private network"), "{e}");
    }
}
