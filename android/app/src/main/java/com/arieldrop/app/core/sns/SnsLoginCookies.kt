package com.arieldrop.app.core.sns

import com.arieldrop.app.core.model.SnsSessionSaveRequest

/** The services whose login the server can use. */
enum class SnsLoginProvider(
    val id: String,
    val label: String,
    val fullName: String,
    val loginUrl: String,
    /** Addresses whose cookies hold the session. */
    val cookieUrls: List<String>,
) {
    X("x", "X", "X (Twitter)", "https://x.com/i/flow/login", listOf("https://x.com", "https://twitter.com")),
    PIXIV(
        "pixiv",
        "Pixiv",
        "Pixiv",
        "https://accounts.pixiv.net/login",
        listOf("https://www.pixiv.net", "https://accounts.pixiv.net"),
    ),
    ;

    companion object {
        fun of(id: String?): SnsLoginProvider? = entries.firstOrNull { it.id == id }
    }
}

object SnsLoginCookies {
    /** Pixiv also gives visitors a session cookie. Only the one of a login begins with the user id. */
    private val PIXIV_LOGIN_SESSION = Regex("""^(\d+)_[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$""")
    private val X_USER_ID = Regex("""^"?u(?:%3D|=)(\d+)"?$""", RegexOption.IGNORE_CASE)

    private fun pairs(header: String): List<Pair<String, String>> =
        header.split(';').mapNotNull { pair ->
            val split = pair.indexOf('=')
            if (split < 1) null else pair.substring(0, split).trim() to pair.substring(split + 1).trim()
        }

    /**
     * The session in the `Cookie` header of one of [SnsLoginProvider.cookieUrls], or null while nobody is
     * logged in.
     */
    fun detect(provider: SnsLoginProvider, cookieHeaders: List<String?>): SnsSessionSaveRequest? {
        for (header in cookieHeaders) {
            val cookies = pairs(header ?: continue)
            fun value(name: String) = cookies.firstOrNull { it.first == name && it.second.isNotEmpty() }?.second
            when (provider) {
                SnsLoginProvider.X -> {
                    val authToken = value("auth_token") ?: continue
                    val ct0 = value("ct0") ?: continue
                    val userId = value("twid")?.let { X_USER_ID.find(it)?.groupValues?.get(1) }
                    return SnsSessionSaveRequest(
                        authToken = authToken,
                        ct0 = ct0,
                        accountHint = userId?.let { "user_$it" },
                    )
                }
                SnsLoginProvider.PIXIV -> {
                    for ((name, value) in cookies) {
                        if (name != "PHPSESSID") continue
                        val userId = PIXIV_LOGIN_SESSION.find(value)?.groupValues?.get(1) ?: continue
                        return SnsSessionSaveRequest(phpSessId = value, accountHint = "user_$userId")
                    }
                }
            }
        }
        return null
    }
}
