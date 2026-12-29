//! Links to posts whose media the server can fetch, and what went wrong when it could not.

use url::Url;

use crate::ArielError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnsProvider {
    X,
    Pixiv,
    Bluesky,
    Reddit,
    Youtube,
    Tiktok,
}

impl SnsProvider {
    pub fn name(self) -> &'static str {
        match self {
            Self::X => "X",
            Self::Pixiv => "Pixiv",
            Self::Bluesky => "Bluesky",
            Self::Reddit => "Reddit",
            Self::Youtube => "YouTube",
            Self::Tiktok => "TikTok",
        }
    }

    /// Only the services with a login are named in errors.
    pub(crate) fn from_id(id: &str) -> Option<Self> {
        match id {
            "x" => Some(Self::X),
            "pixiv" => Some(Self::Pixiv),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnsLink {
    pub provider: SnsProvider,
    /// Address to hand to the server.
    pub url: String,
}

/// The first link to a post in a text, such as what an app copies when a post is shared. The pages
/// know the same forms, see `snsUrl.ts`.
pub fn find_link(text: &str) -> Option<SnsLink> {
    let mut rest = text;
    while let Some(start) = find_scheme(rest) {
        let address = &rest[start..];
        // An address ends at the first character that a copied link never has, such as a Korean letter.
        let end = address.bytes().position(|byte| !is_address_byte(byte)).unwrap_or(address.len());
        let address = &address[..end];
        let bare = address.trim_end_matches(['.', ',', ';', ':', '!', '?', '\'', '(', ')', '[', ']', '*']);
        if let Some(link) = parse(address).or_else(|| parse(bare)) {
            return Some(link);
        }
        rest = &rest[start + end..];
    }
    None
}

fn find_scheme(text: &str) -> Option<usize> {
    let starts = |at: usize, scheme: &str| {
        text.as_bytes()
            .get(at..at + scheme.len())
            .is_some_and(|part| part.eq_ignore_ascii_case(scheme.as_bytes()))
    };
    (0..text.len()).find(|at| starts(*at, "https://") || starts(*at, "http://"))
}

fn is_address_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"_-.~:/?#[]@!$&'()*+,;=%".contains(&byte)
}

fn is_number(text: &str, limit: usize) -> bool {
    (1..=limit).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

fn is_word(text: &str, limit: usize) -> bool {
    (1..=limit).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn is_id(text: &str, limit: usize) -> bool {
    (1..=limit).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Letters, digits, `_` and the given marks.
fn is_made_of(text: &str, marks: &[u8]) -> bool {
    text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || marks.contains(&b))
}

fn is_youtube_id(text: &str) -> bool {
    text.len() == 11 && is_made_of(text, b"-")
}

/// Id of the post when the path leads to one of X.
fn x_post<'a>(parts: &[&'a str]) -> Option<&'a str> {
    let (id, word) = match parts {
        ["i", "web", word, id, ..] => (id, word),
        [user, word, id, ..] if is_word(user, 20) => (id, word),
        _ => return None,
    };
    (matches!(*word, "status" | "statuses") && is_number(id, 20)).then_some(*id)
}

fn parse(address: &str) -> Option<SnsLink> {
    use SnsProvider::{Bluesky, Pixiv, Reddit, Tiktok, Youtube, X};
    let url = Url::parse(address).ok()?;
    let is_plain = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none();
    if !is_plain {
        return None;
    }
    let query = |name: &str| {
        url.query_pairs()
            .find(|(found, _)| found == name)
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default()
    };
    // Bluesky ids may come with their colons escaped.
    let path = url.path().replace("%3A", ":").replace("%3a", ":");
    let mut parts: Vec<&str> = path.split('/').skip(1).collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    let parts = parts.as_slice();
    let host = url.host_str()?;
    let (provider, is_post) = match host {
        "x.com" | "www.x.com" | "mobile.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com" => {
            (X, x_post(parts).is_some())
        }
        // People share these mirrors of X for their previews. The server only takes links of X itself.
        "fxtwitter.com" | "www.fxtwitter.com" | "vxtwitter.com" | "www.vxtwitter.com" | "fixupx.com"
        | "www.fixupx.com" | "fixvx.com" | "www.fixvx.com" => {
            let url = format!("https://x.com/i/status/{}", x_post(parts)?);
            return Some(SnsLink { provider: X, url });
        }
        "pixiv.net" | "www.pixiv.net" => {
            let is_post = match parts {
                ["member_illust.php"] => is_number(&query("illust_id"), 15),
                ["artworks" | "i", id] => is_number(id, 15),
                [language, "artworks", id] => {
                    language.len() == 2
                        && language.bytes().all(|b| b.is_ascii_lowercase())
                        && is_number(id, 15)
                }
                _ => false,
            };
            (Pixiv, is_post)
        }
        "bsky.app" | "www.bsky.app" => {
            let is_post = matches!(parts, ["profile", account, "post", id]
                if !account.is_empty() && is_made_of(account, b".:-")
                    && (1..=64).contains(&id.len()) && is_made_of(id, b".~-"));
            (Bluesky, is_post)
        }
        "reddit.com" | "www.reddit.com" | "old.reddit.com" | "new.reddit.com" | "np.reddit.com"
        | "m.reddit.com" | "sh.reddit.com" => {
            let is_post = match parts {
                ["comments" | "gallery", id, ..] => is_id(id, 12),
                ["r" | "u" | "user", name, "comments" | "gallery", id, ..] => {
                    !name.is_empty() && is_made_of(name, b"-") && is_id(id, 12)
                }
                ["r" | "u" | "user", name, "s", id] => {
                    !name.is_empty() && is_made_of(name, b"-") && is_word(id, 32)
                }
                _ => false,
            };
            (Reddit, is_post)
        }
        "redd.it" | "www.redd.it" => (Reddit, matches!(parts, [id] if is_id(id, 12))),
        "v.redd.it" => (Reddit, matches!(parts, [id] if is_id(id, 32))),
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" => {
            let is_post = match parts {
                ["watch"] => is_youtube_id(&query("v")),
                ["shorts" | "live" | "embed" | "v", id] => is_youtube_id(id),
                _ => false,
            };
            (Youtube, is_post)
        }
        "youtu.be" | "www.youtu.be" => (Youtube, matches!(parts, [id] if is_youtube_id(id))),
        "tiktok.com" | "www.tiktok.com" | "m.tiktok.com" => {
            let is_post = match parts {
                [user, "video" | "photo", id] => {
                    user.strip_prefix('@').is_some_and(|user| is_made_of(user, b".-")) && is_number(id, 20)
                }
                ["t", id] => is_word(id, 32),
                _ => false,
            };
            (Tiktok, is_post)
        }
        "vt.tiktok.com" | "vm.tiktok.com" => (Tiktok, matches!(parts, [id] if is_word(id, 32))),
        _ => return None,
    };
    is_post.then(|| SnsLink { provider, url: url.to_string() })
}

/// What a code of the server means to the user. None for any code that is not about a post.
pub fn error_message(code: &str, provider: Option<SnsProvider>) -> Option<String> {
    let name = provider.map_or("SNS", SnsProvider::name);
    Some(match code {
        "SNS_AUTH_REQUIRED" => {
            format!("로그인이 필요한 게시물이에요. 설정에서 {name} 로그인을 연결해 주세요.")
        }
        "SNS_AUTH_EXPIRED" => format!("{name} 로그인 세션이 만료됐어요. 설정에서 다시 로그인해 주세요."),
        "SNS_IP_BLOCKED" => format!("{name} 서버에서 요청이 차단되어 미디어를 가져오지 못했어요."),
        "SNS_NO_MEDIA" => "이 게시물에는 가져올 이미지나 영상이 없어요.".into(),
        "SNS_JOB_NOT_FOUND" => "불러온 SNS 미디어의 보관 시간이 지났어요. 다시 시도해 주세요.".into(),
        "SNS_POST_NOT_FOUND" => "삭제됐거나 찾을 수 없는 게시물이에요.".into(),
        "SNS_POST_RESTRICTED" => "비공개이거나 볼 수 있는 사람이 제한된 게시물이에요.".into(),
        "SNS_UNSUPPORTED_URL" => "지원하지 않는 링크예요.".into(),
        "SNS_URL_BLOCKED" => "접속이 허용되지 않은 주소로 이어지는 링크예요.".into(),
        "SNS_MEDIA_TOO_LARGE" => "게시물의 미디어가 너무 커서 불러올 수 없어요.".into(),
        "SNS_STAGING_FULL" => {
            "다른 SNS 미디어가 임시 공간을 쓰고 있어요. 잠시 뒤에 다시 시도해 주세요.".into()
        }
        "SNS_EXTRACTOR_UNAVAILABLE" => {
            "서버에 필요한 프로그램이 없어 이 링크의 미디어를 가져올 수 없어요.".into()
        }
        "SNS_RATE_LIMITED" => {
            format!("{name}에서 요청을 잠시 제한하고 있어요. 잠시 뒤에 다시 시도해 주세요.")
        }
        "SNS_EXTRACT_TIMEOUT" => "미디어를 불러오는 데 시간이 너무 오래 걸려 중단했어요.".into(),
        "SNS_EXTRACT_CANCELLED" => "미디어 불러오기를 취소했어요.".into(),
        "SNS_UPSTREAM_ERROR" | "SNS_EXTRACTION_FAILED" => {
            format!("{name}에서 미디어를 가져오지 못했어요. 잠시 뒤에 다시 시도해 주세요.")
        }
        "INVALID_SNS_SESSION" => "세션 값이 올바르지 않아요. 값을 다시 확인해 주세요.".into(),
        _ => return None,
    })
}

/// The server is still at work on a post after longer than it gives itself.
pub(crate) fn timed_out() -> ArielError {
    let code = "SNS_EXTRACT_TIMEOUT";
    ArielError::local(code, error_message(code, None).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_posts_of_every_service() {
        use SnsProvider::{Bluesky, Pixiv, Reddit, Tiktok, Youtube, X};
        for (provider, url) in [
            (X, "https://x.com/sample_artist/status/1890"),
            (X, "https://twitter.com/a_b/status/12?s=20"),
            (X, "https://mobile.x.com/i/web/status/12/photo/1"),
            (X, "http://www.x.com/i/status/12"),
            (Pixiv, "https://www.pixiv.net/artworks/123"),
            (Pixiv, "https://pixiv.net/en/artworks/9"),
            (Pixiv, "https://www.pixiv.net/member_illust.php?mode=medium&illust_id=5"),
            (Bluesky, "https://bsky.app/profile/a.bsky.social/post/3k2a"),
            (Bluesky, "https://bsky.app/profile/did%3Aplc%3Aabc/post/3k2a"),
            (Reddit, "https://www.reddit.com/r/pics/comments/1abcd/some_title/"),
            (Reddit, "https://old.reddit.com/gallery/1abcd"),
            (Reddit, "https://www.reddit.com/r/pics/s/AbCdEf"),
            (Reddit, "https://redd.it/1abcd"),
            (Reddit, "https://v.redd.it/abc123"),
            (Youtube, "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"),
            (Youtube, "https://youtube.com/shorts/dQw4w9WgXcQ"),
            (Youtube, "https://youtu.be/dQw4w9WgXcQ?si=x"),
            (Tiktok, "https://www.tiktok.com/@some.one/video/7123"),
            (Tiktok, "https://vt.tiktok.com/ZSabc/"),
            (Tiktok, "https://vm.tiktok.com/ZSabc"),
        ] {
            assert_eq!(find_link(url), Some(SnsLink { provider, url: url.into() }), "{url}");
        }
        for host in ["fxtwitter.com", "vxtwitter.com", "fixupx.com", "www.fixvx.com"] {
            let link = find_link(&format!("https://{host}/a/status/12/photo/1")).unwrap();
            assert_eq!((link.provider, link.url.as_str()), (X, "https://x.com/i/status/12"));
        }
    }

    #[test]
    fn finds_a_link_among_other_text_only() {
        let link = "https://x.com/a/status/12";
        for text in [
            format!("이 그림 봐 ({link})."),
            format!("{link}를 봐"),
            format!("https://example.com/ 그리고\n{link}"),
            format!("  {link}\n"),
        ] {
            assert_eq!(find_link(&text).map(|found| found.url).as_deref(), Some(link), "{text}");
        }
        for text in [
            "",
            "그냥 글",
            "x.com/a/status/12",
            "https://x.com/sample_artist",
            "https://x.com.evil.example/a/status/12",
            "https://user@x.com/a/status/12",
            "https://x.com:8443/a/status/12",
            "https://fxtwitter.com/a",
            "https://www.pixiv.net/users/3",
            "https://www.youtube.com/watch?v=short",
            "https://www.reddit.com/r/pics/",
            "https://www.reddit.com/r//comments/1abcd",
            "https://www.reddit.com/r//s/AbCdEf",
            "https://example.com/?u=https://x.com/a/status/12",
            "ftp://x.com/a/status/12",
            "https://",
        ] {
            assert_eq!(find_link(text), None, "{text}");
        }
    }

    #[test]
    fn names_the_service_that_needs_a_login() {
        let text = |code, provider| error_message(code, provider).unwrap();
        assert!(text("SNS_AUTH_REQUIRED", Some(SnsProvider::X)).contains("X 로그인을 연결"));
        assert!(text("SNS_IP_BLOCKED", Some(SnsProvider::Pixiv)).starts_with("Pixiv 서버"));
        assert!(text("SNS_AUTH_EXPIRED", None).starts_with("SNS 로그인"));
        assert_eq!(error_message("AUTHENTICATION_FAILED", None), None);
    }
}
