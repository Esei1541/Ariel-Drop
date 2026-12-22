use url::Url;

fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

/// `https://host[:port][/path]` without a trailing slash, or None for anything else.
/// `allow_local_http` also accepts plain http for a server on this computer, for tests.
pub fn normalize(input: &str, allow_local_http: bool) -> Option<String> {
    let url = Url::parse(input.trim()).ok()?;
    let secure = url.scheme() == "https" || (allow_local_http && url.scheme() == "http" && is_loopback(&url));
    if !secure
        || url.host_str().is_none_or(str::is_empty)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port() == Some(0)
    {
        return None;
    }
    Some(url.as_str().trim_end_matches('/').to_owned())
}

/// The same address on the other ports the server may be published on.
pub fn fallback_candidates(server_url: &str, ports: &[u16]) -> Vec<String> {
    let Ok(url) = Url::parse(server_url) else { return Vec::new() };
    ports
        .iter()
        .filter(|port| Some(**port) != url.port_or_known_default())
        .filter_map(|port| {
            let mut candidate = url.clone();
            candidate.set_port(Some(*port)).ok()?;
            Some(candidate.as_str().trim_end_matches('/').to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORTS: [u16; 3] = [10000, 8443, 443];

    #[test]
    fn normalizes_like_the_android_app() {
        let normal = |input| normalize(input, false);
        assert_eq!(normal(" HTTPS://Drop.Example.com:443/ ").as_deref(), Some("https://drop.example.com"));
        assert_eq!(
            normal("https://drop.example.com:10000/a/").as_deref(),
            Some("https://drop.example.com:10000/a")
        );
        let refused = [
            "",
            "drop.example.com",
            "http://drop.example.com",
            "http://127.0.0.1:8781",
            "https://a@b.c",
            "https://b.c/?x=1",
            "https://b.c/#x",
        ];
        for input in refused {
            assert_eq!(normal(input), None, "{input}");
        }
        assert_eq!(normalize("http://127.0.0.1:8781", true).as_deref(), Some("http://127.0.0.1:8781"));
        assert_eq!(normalize("http://drop.example.com", true), None);
    }

    #[test]
    fn offers_the_other_published_ports() {
        assert_eq!(
            fallback_candidates("https://drop.example.com", &PORTS),
            ["https://drop.example.com:10000", "https://drop.example.com:8443"]
        );
        assert_eq!(
            fallback_candidates("https://drop.example.com:10000/a", &PORTS),
            ["https://drop.example.com:8443/a", "https://drop.example.com/a"]
        );
    }
}
