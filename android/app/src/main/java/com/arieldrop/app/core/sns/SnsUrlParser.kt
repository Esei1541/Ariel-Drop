package com.arieldrop.app.core.sns

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

enum class SnsService(val id: String, val label: String) {
    X("x", "X"),
    PIXIV("pixiv", "Pixiv"),
    BLUESKY("bluesky", "Bluesky"),
    REDDIT("reddit", "Reddit"),
    YOUTUBE("youtube", "YouTube"),
    TIKTOK("tiktok", "TikTok"),
    ;

    companion object {
        fun of(id: String?): SnsService? = entries.firstOrNull { it.id == id }
    }
}

/** A post that the server can read. */
data class SnsLink(val service: SnsService, val url: String)

/**
 * Finds posts of the supported services. The hosts and paths follow `backend/src/sns/urlParser.ts`,
 * so that the server accepts whatever is recognized here.
 */
object SnsUrlParser {
    /** Apps put the link between words, and Korean text may follow it without a space. */
    private val URL_CANDIDATE = Regex("""https?://[!#-;=?-~]+""", RegexOption.IGNORE_CASE)
    private const val TRAILING_PUNCTUATION = ".,;:!?)]}'"

    private val X_HOSTS = setOf("x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com")

    /** Embed helpers of X links. The server does not know them, so they become x.com. */
    private val X_MIRROR_HOSTS = setOf("fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com")
        .flatMap { listOf(it, "www.$it") }
        .toSet()

    private val REDDIT_HOSTS = setOf(
        "reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com",
        "np.reddit.com", "m.reddit.com", "sh.reddit.com",
    )

    private val X_PATH = Regex("""^/(?:i/web|i|\w{1,20})/status(?:es)?/\d{1,20}(?:/|$)""")
    private val PIXIV_PATH = Regex("""^/(?:(?:[a-z]{2}/)?artworks|i)/\d{1,15}/?$""")
    private val BLUESKY_PATH = Regex("""^/profile/(?:did:[a-z]+:[\w.:-]+|[a-zA-Z0-9.-]+)/post/[\w.~-]{1,64}/?$""")
    private val REDDIT_PATH = Regex(
        """^/(?:(?:r|u|user)/[\w-]+/)?(?:comments|gallery)/[a-z0-9]{1,12}(?:/|$)""",
        RegexOption.IGNORE_CASE,
    )
    private val REDDIT_SHARE_PATH = Regex("""^/(?:r|u|user)/[\w-]+/s/\w{1,32}/?$""")
    private val REDDIT_SHORT_PATH = Regex("""^/[a-z0-9]{1,12}/?$""", RegexOption.IGNORE_CASE)
    private val REDDIT_VIDEO_PATH = Regex("""^/[a-z0-9]{1,32}/?$""", RegexOption.IGNORE_CASE)
    private val YOUTUBE_ID = Regex("""^[\w-]{11}$""")
    private val YOUTUBE_PATH = Regex("""^/(?:shorts|live|embed|v)/[\w-]{11}/?$""")
    private val TIKTOK_PATH = Regex("""^/@[\w.-]*/(?:video|photo)/\d{1,20}/?$""")
    private val TIKTOK_SHARE_PATH = Regex("""^/t/\w{1,32}/?$""")
    private val TIKTOK_SHORT_PATH = Regex("""^/\w{1,32}/?$""")

    fun parse(candidate: String): SnsLink? {
        val trimmed = candidate.trim()
        val url = trimmed.toHttpUrlOrNull() ?: return null
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) return null
        if (url.port != HttpUrl.defaultPort(url.scheme)) return null
        val host = url.host
        val path = url.encodedPath
        val service = when {
            host in X_HOSTS || host in X_MIRROR_HOSTS -> SnsService.X.takeIf { X_PATH.containsMatchIn(path) }
            host == "pixiv.net" || host == "www.pixiv.net" -> SnsService.PIXIV.takeIf {
                PIXIV_PATH.matches(path) ||
                    (path == "/member_illust.php" && url.queryParameter("illust_id")?.toLongOrNull() != null)
            }
            host == "bsky.app" || host == "www.bsky.app" ->
                SnsService.BLUESKY.takeIf { BLUESKY_PATH.matches(path.replace("%3A", ":", ignoreCase = true)) }
            host in REDDIT_HOSTS -> SnsService.REDDIT.takeIf {
                REDDIT_PATH.containsMatchIn(path) || REDDIT_SHARE_PATH.matches(path)
            }
            host == "redd.it" || host == "www.redd.it" -> SnsService.REDDIT.takeIf { REDDIT_SHORT_PATH.matches(path) }
            host == "v.redd.it" -> SnsService.REDDIT.takeIf { REDDIT_VIDEO_PATH.matches(path) }
            host == "youtube.com" || host == "www.youtube.com" || host == "m.youtube.com" || host == "music.youtube.com" ->
                SnsService.YOUTUBE.takeIf {
                    YOUTUBE_PATH.matches(path) ||
                        (path == "/watch" && url.queryParameter("v")?.let(YOUTUBE_ID::matches) == true)
                }
            host == "youtu.be" || host == "www.youtu.be" ->
                SnsService.YOUTUBE.takeIf { YOUTUBE_ID.matches(path.removePrefix("/").removeSuffix("/")) }
            host == "tiktok.com" || host == "www.tiktok.com" || host == "m.tiktok.com" ->
                SnsService.TIKTOK.takeIf { TIKTOK_PATH.matches(path) || TIKTOK_SHARE_PATH.matches(path) }
            host == "vt.tiktok.com" || host == "vm.tiktok.com" ->
                SnsService.TIKTOK.takeIf { TIKTOK_SHORT_PATH.matches(path) }
            else -> null
        } ?: return null
        val normalized = if (host in X_MIRROR_HOSTS) url.newBuilder().host("x.com").build().toString() else trimmed
        return SnsLink(service, normalized)
    }

    /** The first supported post of a shared text. */
    fun findFirst(text: CharSequence?): SnsLink? =
        text?.let { URL_CANDIDATE.findAll(it) }
            ?.firstNotNullOfOrNull { match -> parse(match.value.trimEnd { it in TRAILING_PUNCTUATION }) }

    fun extractFirstSupportedUrl(text: CharSequence?): String? = findFirst(text)?.url
}
