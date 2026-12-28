//! The gallery's commands: searching the sites the built-in extensions read
//! and browsing their catalogs, a series through the extension that reads
//! its site, signing in to a site and who is, and reading a chapter.

use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use anyhow::Context as _;
use koharu_extensions::{Account, Catalog, EXTENSIONS, Extension, Listing, Series};
use parking_lot::Mutex;
use scraper::{Html, Selector};
use serde::Serialize;
use serde_json::Value;
use specta::Type;
use tauri::{AppHandle, Manager as _, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_runtime_cef::CefRuntime;
use tokio::sync::oneshot;
use url::Url;

use super::{Bytes, Result};
use crate::{
    app::App,
    gallery::{self, Reading},
};

/// A site the gallery searches and browses.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub id: String,
    pub name: String,
    /// The catalogs it has besides its search.
    pub catalogs: Vec<Catalog>,
    /// Whether it has a sign-in.
    pub sign_in: bool,
}

/// Every site the built-in extensions read.
#[tauri::command]
#[specta::specta]
pub fn list_sites() -> Vec<Site> {
    EXTENSIONS
        .iter()
        .map(|extension| Site {
            id: extension.id().to_owned(),
            name: extension.name().to_owned(),
            catalogs: extension.catalogs().to_vec(),
            sign_in: extension.sign_in().is_some(),
        })
        .collect()
}

/// The page of the site `site`'s search for `query` that `next` starts.
#[tauri::command]
#[specta::specta]
pub async fn search_site(
    http: State<'_, reqwest::Client>,
    site: String,
    query: String,
    next: Option<String>,
) -> Result<Listing> {
    tracing::info!(site, "search site");
    Ok(extension(&site)?
        .search(&http, &query, next.as_deref())
        .await?)
}

/// The page of the site `site`'s `catalog` that `next` starts.
#[tauri::command]
#[specta::specta]
pub async fn browse_site(
    http: State<'_, reqwest::Client>,
    site: String,
    catalog: Catalog,
    next: Option<String>,
) -> Result<Listing> {
    tracing::info!(site, ?catalog, "browse site");
    Ok(extension(&site)?
        .catalog(&http, catalog, next.as_deref())
        .await?)
}

/// A series the gallery opened.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub url: Url,
    pub series: Series,
}

/// The series at `url`.
#[tauri::command]
#[specta::specta]
pub async fn open_series(http: State<'_, reqwest::Client>, url: Url) -> Result<Opened> {
    let extension = reader(&url)?;
    tracing::info!(extension = extension.id(), "open series");
    let series = extension.series(&http, &url).await?;
    Ok(Opened { url, series })
}

/// The cover at `url` of the series at `series`, through its extension, as
/// sites refuse it to the main window's page.
#[tauri::command]
#[specta::specta]
pub async fn get_cover(http: State<'_, reqwest::Client>, series: Url, url: Url) -> Result<Bytes> {
    if let Ok(extension) = reader(&series) {
        return Ok(Bytes(extension.cover(&http, &url).await?));
    }
    // A page the user added has no extension; its cover is read directly,
    // with the page as referer as many sites ask for one.
    let response = fetch_public(
        url,
        &[
            (reqwest::header::REFERER, series.as_str()),
            (reqwest::header::USER_AGENT, "ComicEditor"),
        ],
    )
    .await?
    .error_for_status()?;
    if response
        .content_length()
        .is_some_and(|length| length > 10 * 1024 * 1024)
    {
        return Err(anyhow::anyhow!("the cover is too large").into());
    }
    let bytes = response.bytes().await?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err(anyhow::anyhow!("the cover is too large").into());
    }
    Ok(Bytes(bytes.to_vec()))
}

/// Opens the sign-in page of the site `site` in a window of its own, and
/// answers once the user closes it, signed in or not; while it's open,
/// another call brings it forward and answers at once.
#[tauri::command]
#[specta::specta]
pub async fn sign_in_site(handle: AppHandle<CefRuntime>, site: String) -> Result<()> {
    let extension = extension(&site)?;
    tracing::info!(extension = extension.id(), "sign in to a site");
    let page = extension
        .sign_in()
        .with_context(|| format!("{} has no sign-in", extension.name()))?;
    let label = format!("sign-in-{}", extension.id());
    if let Some(window) = handle.get_webview_window(&label) {
        return Ok(window.set_focus()?);
    }
    let window = WebviewWindowBuilder::new(&handle, label, WebviewUrl::External(Url::parse(page)?))
        .title(extension.name())
        .inner_size(480.0, 720.0)
        .center()
        .build()?;
    let (closed, closing) = oneshot::channel();
    let closed = Mutex::new(Some(closed));
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed)
            && let Some(closed) = closed.lock().take()
        {
            // A caller that stopped waiting has no one to tell.
            let _ = closed.send(());
        }
    });
    // The window dropping its handler unsent went as well.
    let _ = closing.await;
    Ok(())
}

/// The account signed in to the site `site`, `None` when no one is.
#[tauri::command]
#[specta::specta]
pub async fn get_account(
    http: State<'_, reqwest::Client>,
    site: String,
) -> Result<Option<Account>> {
    Ok(extension(&site)?.account(&http).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out_site(handle: AppHandle<CefRuntime>, site: String) -> Result<()> {
    let extension = extension(&site)?;
    let page = extension
        .sign_in()
        .with_context(|| format!("{} has no sign-in", extension.name()))?;
    tracing::info!(extension = extension.id(), "sign out of a site");
    if let Some(window) = handle.get_webview_window(&format!("sign-in-{}", extension.id())) {
        window.close()?;
    }
    Ok(gallery::sign_out(&handle, Url::parse(page)?).await?)
}

/// Opens the chapter at `url` as the open project, and loads its pages into
/// it, which `chapter` tells how far it went with; says how it reads.
#[tauri::command]
#[specta::specta]
pub async fn read_chapter(
    app: State<'_, Arc<App>>,
    http: State<'_, reqwest::Client>,
    url: Url,
) -> Result<Reading> {
    Ok(gallery::read(&app, reader(&url)?, http.inner().clone(), &url).await?)
}

/// One volume, chapter, or issue found on a page the user added.
#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomEntry {
    pub title: String,
    pub url: Url,
    pub cover: Option<Url>,
}

/// A page the user added to the gallery, interpreted as far as its own
/// markup allows: title, cover, and the volumes or chapters it links to.
/// A page of a built-in site is read through its extension instead and
/// says so in `recognized`, so its chapters still open in the reader.
#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomPage {
    pub url: Url,
    pub title: String,
    pub cover: Option<Url>,
    pub entries: Vec<CustomEntry>,
    pub recognized: bool,
}

/// Interprets the page at `url`: a built-in site's series through its
/// extension, any other page from its structured data, OpenGraph tags,
/// and the volume or chapter links it carries, covers included. Only
/// that page is read, and only when the user asks.
#[tauri::command]
#[specta::specta]
pub async fn inspect_custom_page(http: State<'_, reqwest::Client>, url: Url) -> Result<CustomPage> {
    public_url(&url)?;
    if let Ok(extension) = reader(&url) {
        // A chapter of a built-in site is no series; the interface reads
        // it as one when this says the site is recognized with no entries.
        return Ok(match extension.series(&http, &url).await {
            Ok(series) => CustomPage {
                title: series.title,
                cover: series
                    .cover
                    .as_deref()
                    .and_then(|cover| resolve(&url, cover)),
                entries: series
                    .chapters
                    .into_iter()
                    .filter_map(|chapter| {
                        Some(CustomEntry {
                            title: chapter.title,
                            url: resolve(&url, &chapter.url)?,
                            cover: None,
                        })
                    })
                    .collect(),
                url,
                recognized: true,
            },
            Err(_) => CustomPage {
                title: url.host_str().unwrap_or_default().to_owned(),
                url,
                cover: None,
                entries: Vec::new(),
                recognized: true,
            },
        });
    }
    tracing::info!(
        host = url.host_str().unwrap_or_default(),
        "inspect custom page"
    );
    let response = fetch_public(
        url.clone(),
        &[
            (reqwest::header::USER_AGENT, "ComicEditor"),
            (reqwest::header::ACCEPT, "text/html,application/xhtml+xml"),
        ],
    )
    .await?
    .error_for_status()?;
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|kind| !kind.contains("html"))
    {
        return Err(anyhow::anyhow!("that address is not a web page").into());
    }
    if response
        .content_length()
        .is_some_and(|length| length > 5 * 1024 * 1024)
    {
        return Err(anyhow::anyhow!("that page is too large to interpret").into());
    }
    let final_url = response.url().clone();
    let html = response.text().await?;
    if html.len() > 5 * 1024 * 1024 {
        return Err(anyhow::anyhow!("that page is too large to interpret").into());
    }
    Ok(parse_custom_page(&final_url, &html))
}

/// Only public web addresses are read: a page the user pasted must not
/// turn the gallery into a reader for this machine or the local network.
/// Checking the written host is not enough — a public name can resolve
/// to a local address, and a public page can redirect to one — so
/// `fetch_public` resolves and pins every hop before asking for it.
fn public_url(url: &Url) -> anyhow::Result<()> {
    anyhow::ensure!(
        matches!(url.scheme(), "http" | "https"),
        "only http and https addresses can be added"
    );
    let host = url.host_str().context("that address has no host")?;
    anyhow::ensure!(
        host != "localhost" && !host.ends_with(".local"),
        "local addresses cannot be added"
    );
    if let Ok(ip) = host.parse::<IpAddr>() {
        anyhow::ensure!(public_ip(ip), "local addresses cannot be added");
    }
    Ok(())
}

/// Whether `ip` is a public unicast address: not private, loopback,
/// link-local, shared, documentation, benchmarking, or reserved space,
/// in either family, including an IPv4 address mapped into IPv6.
fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_broadcast()
                || ip.is_documentation()
                // Shared address space, 100.64.0.0/10.
                || (a == 100 && (64..128).contains(&b))
                // IETF protocol assignments and benchmarking, 192.0.0.0/24
                // and 198.18.0.0/15.
                || (a == 192 && b == 0)
                || (a == 198 && (18..20).contains(&b))
                // Reserved for future use, 240.0.0.0/4.
                || a >= 240)
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(mapped));
            }
            !(ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
                // Documentation, 2001:db8::/32.
                || ip.segments()[..2] == [0x2001, 0x0db8])
        }
    }
}

/// Reads `url` from the public web, following at most five redirects.
/// Each hop is resolved first, every address it resolves to must be
/// public, and the request is pinned to those addresses, so the name
/// cannot be rebound to a local address between checking and asking.
/// The client is its own, without the browser's cookies: a page the
/// user added has no sign-in to carry.
async fn fetch_public(
    url: Url,
    headers: &[(reqwest::header::HeaderName, &str)],
) -> anyhow::Result<reqwest::Response> {
    let mut url = url;
    for _ in 0..=5 {
        public_url(&url)?;
        let host = url
            .host_str()
            .context("that address has no host")?
            .to_owned();
        let port = url
            .port_or_known_default()
            .context("that address has no port")?;
        let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .with_context(|| format!("could not resolve {host}"))?
            .collect();
        anyhow::ensure!(!addresses.is_empty(), "could not resolve {host}");
        anyhow::ensure!(
            addresses.iter().all(|address| public_ip(address.ip())),
            "local addresses cannot be added"
        );
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30));
        if host.parse::<IpAddr>().is_err() {
            builder = builder.resolve_to_addrs(&host, &addresses);
        }
        let mut request = builder.build()?.get(url.clone());
        for (name, value) in headers {
            request = request.header(name.clone(), *value);
        }
        let response = request.send().await?;
        if !response.status().is_redirection() {
            return Ok(response);
        }
        let Some(location) = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
        else {
            return Ok(response);
        };
        url = url.join(location)?;
    }
    anyhow::bail!("that address redirects too many times")
}

fn clean(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn resolve(base: &Url, value: &str) -> Option<Url> {
    let value = value.trim();
    if value.is_empty()
        || value.starts_with('#')
        || value.starts_with("data:")
        || value.starts_with("blob:")
        || value.starts_with("javascript:")
        || value.starts_with("mailto:")
        || value.starts_with("tel:")
    {
        return None;
    }
    let url = base.join(value).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

fn same_site(a: &Url, b: &Url) -> bool {
    let host = |url: &Url| {
        url.host_str()
            .unwrap_or_default()
            .trim_start_matches("www.")
            .to_owned()
    };
    host(a) == host(b)
}

/// The largest image a `srcset` offers, by its width or density.
fn srcset_largest(srcset: &str) -> Option<&str> {
    srcset
        .split(',')
        .filter_map(|candidate| {
            let mut parts = candidate.split_whitespace();
            let url = parts.next()?;
            let size = parts
                .next()
                .and_then(|size| size.trim_end_matches(['w', 'x']).parse::<f64>().ok())
                .unwrap_or(1.0);
            Some((size, url))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, url)| url)
}

fn cover_url(base: &Url, value: &str) -> Option<Url> {
    let url = resolve(base, value)?;
    let path = url.path().to_lowercase();
    let junk = [
        "logo",
        "icon",
        "avatar",
        "spacer",
        "blank",
        "placeholder",
        "favicon",
    ]
    .iter()
    .any(|word| path.contains(word));
    (!junk && !path.ends_with(".svg")).then_some(url)
}

fn merge_entry(entries: &mut Vec<CustomEntry>, entry: CustomEntry) {
    if let Some(kept) = entries.iter_mut().find(|kept| kept.url == entry.url) {
        if kept.cover.is_none() {
            kept.cover = entry.cover;
        }
        if entry.title.len() > kept.title.len() {
            kept.title = entry.title;
        }
    } else {
        entries.push(entry);
    }
}

/// Volumes and chapters a JSON-LD block names, wherever they nest.
fn json_ld_entries(base: &Url, value: &Value, entries: &mut Vec<CustomEntry>) {
    match value {
        Value::Array(items) => {
            for item in items {
                json_ld_entries(base, item, entries);
            }
        }
        Value::Object(object) => {
            let url = object
                .get("url")
                .or_else(|| object.get("@id"))
                .and_then(Value::as_str)
                .and_then(|url| resolve(base, url));
            let title = object
                .get("name")
                .or_else(|| object.get("headline"))
                .and_then(Value::as_str)
                .map(clean)
                .filter(|title| !title.is_empty());
            if let (Some(url), Some(title)) = (url, title)
                && same_site(base, &url)
                && url != *base
            {
                let cover = match object.get("image") {
                    Some(Value::String(image)) => cover_url(base, image),
                    Some(Value::Array(images)) => images
                        .iter()
                        .find_map(|image| image.as_str().and_then(|image| cover_url(base, image))),
                    Some(Value::Object(image)) => image
                        .get("url")
                        .and_then(Value::as_str)
                        .and_then(|image| cover_url(base, image)),
                    _ => None,
                };
                merge_entry(entries, CustomEntry { title, url, cover });
            }
            for item in object.values() {
                json_ld_entries(base, item, entries);
            }
        }
        _ => {}
    }
}

/// The interpretation itself, apart from reading the page so it can be
/// tested on markup: structured data first, then the links that look
/// like volumes or chapters, each with the cover it carries.
fn parse_custom_page(base: &Url, html: &str) -> CustomPage {
    let document = Html::parse_document(html);
    let select = |selector: &str| Selector::parse(selector).expect("a fixed selector");
    let mut meta: HashMap<String, String> = HashMap::new();
    for element in document.select(&select("meta[content]")) {
        let key = element
            .value()
            .attr("property")
            .or_else(|| element.value().attr("name"))
            .unwrap_or_default()
            .to_lowercase();
        if !key.is_empty() {
            meta.entry(key)
                .or_insert_with(|| clean(element.value().attr("content").unwrap_or_default()));
        }
    }
    let text_of = |selector: &str| {
        document
            .select(&select(selector))
            .next()
            .map(|element| clean(&element.text().collect::<String>()))
            .filter(|text| !text.is_empty())
    };
    let title = meta
        .get("og:title")
        .or_else(|| meta.get("twitter:title"))
        .cloned()
        .filter(|title| !title.is_empty())
        .or_else(|| text_of("title"))
        .or_else(|| text_of("h1"))
        .unwrap_or_else(|| base.host_str().unwrap_or_default().to_owned());
    let mut cover = meta
        .get("og:image")
        .or_else(|| meta.get("twitter:image"))
        .and_then(|image| cover_url(base, image));

    let mut entries: Vec<CustomEntry> = Vec::new();
    for script in document.select(&select("script[type='application/ld+json']")) {
        if let Ok(value) = serde_json::from_str::<Value>(&script.text().collect::<String>()) {
            json_ld_entries(base, &value, &mut entries);
        }
    }

    const GENERIC: [&str; 24] = [
        "home",
        "inicio",
        "login",
        "sign in",
        "iniciar sesión",
        "register",
        "search",
        "buscar",
        "about",
        "contact",
        "contacto",
        "privacy",
        "terms",
        "next",
        "previous",
        "siguiente",
        "anterior",
        "read more",
        "leer más",
        "comments",
        "comentarios",
        "share",
        "compartir",
        "download",
    ];
    const VOLUME: [&str; 16] = [
        "volume",
        "vol.",
        "tomo",
        "chapter",
        "capítulo",
        "capitulo",
        "issue",
        "número",
        "numero",
        "album",
        "álbum",
        "book",
        "libro",
        "part",
        "parte",
        "#",
    ];
    for anchor in document.select(&select("a[href]")) {
        let Some(url) = anchor
            .value()
            .attr("href")
            .and_then(|href| resolve(base, href))
        else {
            continue;
        };
        if !same_site(base, &url) || url == *base {
            continue;
        }
        let path = url.path().to_lowercase();
        if path.split('/').any(|segment| {
            matches!(
                segment,
                "login"
                    | "register"
                    | "search"
                    | "cart"
                    | "account"
                    | "privacy"
                    | "terms"
                    | "about"
                    | "contact"
                    | "category"
                    | "tag"
                    | "author"
                    | "page"
            )
        }) || url
            .query_pairs()
            .any(|(key, _)| key == "page" || key == "paged")
        {
            continue;
        }
        let image = anchor.select(&select("img")).next();
        let cover = image.and_then(|image| {
            let value = image
                .value()
                .attr("srcset")
                .and_then(srcset_largest)
                .or_else(|| image.value().attr("data-src"))
                .or_else(|| image.value().attr("data-lazy-src"))
                .or_else(|| image.value().attr("src"))?;
            cover_url(base, value)
        });
        let mut titles = vec![
            clean(anchor.value().attr("aria-label").unwrap_or_default()),
            clean(anchor.value().attr("title").unwrap_or_default()),
            clean(&anchor.text().collect::<String>()),
            image
                .map(|image| clean(image.value().attr("alt").unwrap_or_default()))
                .unwrap_or_default(),
        ];
        titles.retain(|title| {
            title.len() >= 3
                && title.len() <= 220
                && !GENERIC.contains(&title.to_lowercase().as_str())
        });
        titles.sort_by_key(|title| std::cmp::Reverse(title.len()));
        let Some(title) = titles.into_iter().next() else {
            continue;
        };
        let lower = format!("{} {}", title.to_lowercase(), path);
        let mut score = 0;
        if cover.is_some() {
            score += 3;
        }
        if VOLUME.iter().any(|word| lower.contains(word)) {
            score += 3;
        }
        if lower.chars().any(|ch| ch.is_ascii_digit()) {
            score += 1;
        }
        if path.trim_matches('/').split('/').count() >= 2 {
            score += 1;
        }
        if score >= 4 {
            merge_entry(&mut entries, CustomEntry { title, url, cover });
        }
        if entries.len() >= 240 {
            break;
        }
    }
    // A page of cards is mostly covers; text-only links beside them are
    // usually navigation, so they stay only when they name a volume.
    if entries.iter().filter(|entry| entry.cover.is_some()).count() >= 3 {
        entries.retain(|entry| {
            entry.cover.is_some()
                || VOLUME
                    .iter()
                    .any(|word| entry.title.to_lowercase().contains(word))
        });
    }
    if cover.is_none() {
        cover = entries.iter().find_map(|entry| entry.cover.clone());
    }
    CustomPage {
        url: base.clone(),
        title,
        cover,
        entries,
        recognized: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_of_cards_becomes_volumes_with_covers() {
        let base = Url::parse("https://example.com/serie/").unwrap();
        let page = parse_custom_page(
            &base,
            r#"<html><head><title>Los Invencibles</title>
               <meta property="og:image" content="/covers/serie.jpg"></head><body>
               <nav><a href="/login">Login</a><a href="/">Home</a></nav>
               <article><a href="/serie/tomo-1/"><img src="/covers/1.jpg" alt="Tomo 1">
                 <h2>Los Invencibles — Tomo 1</h2></a></article>
               <article><a href="/serie/tomo-2/"><img data-src="/covers/2.jpg">
                 <h2>Los Invencibles — Tomo 2</h2></a></article>
               <a href="/serie/capitulo-3">Capítulo 3</a>
               </body></html>"#,
        );
        assert_eq!(page.title, "Los Invencibles");
        assert_eq!(page.cover.unwrap().path(), "/covers/serie.jpg");
        assert_eq!(page.entries.len(), 3);
        assert_eq!(
            page.entries[0].cover.as_ref().unwrap().path(),
            "/covers/1.jpg"
        );
        assert_eq!(
            page.entries[1].cover.as_ref().unwrap().path(),
            "/covers/2.jpg"
        );
    }

    #[test]
    fn local_addresses_are_refused() {
        assert!(public_url(&Url::parse("http://127.0.0.1:7879/").unwrap()).is_err());
        assert!(public_url(&Url::parse("https://example.com/").unwrap()).is_ok());
        // What a name resolves to is refused the same way, in both
        // families and mapped from one into the other.
        for local in [
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "198.18.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!public_ip(local.parse().unwrap()), "{local}");
        }
        for public in ["93.184.216.34", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"] {
            assert!(public_ip(public.parse().unwrap()), "{public}");
        }
    }
}

/// The built-in extension `id`.
fn extension(id: &str) -> anyhow::Result<&'static dyn Extension> {
    EXTENSIONS
        .iter()
        .copied()
        .find(|extension| extension.id() == id)
        .with_context(|| format!("no extension is {id}"))
}

/// The built-in extension that reads `url`.
fn reader(url: &Url) -> anyhow::Result<&'static dyn Extension> {
    koharu_extensions::find(url)
        .with_context(|| format!("no extension reads {}", url.host_str().unwrap_or_default()))
}
