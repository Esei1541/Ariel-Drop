package com.arieldrop.app.core.sns

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SnsUrlParserTest {
    @Test
    fun recognizesThePostsThatTheServerReads() {
        val posts = mapOf(
            "https://x.com/sample/status/123" to SnsService.X,
            "https://mobile.x.com/i/status/123/photo/1" to SnsService.X,
            "https://twitter.com/sample/status/123?s=20" to SnsService.X,
            "https://www.pixiv.net/artworks/12345" to SnsService.PIXIV,
            "https://www.pixiv.net/en/artworks/12345" to SnsService.PIXIV,
            "https://bsky.app/profile/sample.bsky.social/post/3kabc" to SnsService.BLUESKY,
            "https://www.reddit.com/r/pics/comments/abc123/a_title/" to SnsService.REDDIT,
            "https://redd.it/abc123" to SnsService.REDDIT,
            "https://v.redd.it/abc123" to SnsService.REDDIT,
            "https://youtu.be/dQw4w9WgXcQ?si=x" to SnsService.YOUTUBE,
            "https://youtube.com/shorts/dQw4w9WgXcQ" to SnsService.YOUTUBE,
            "https://www.tiktok.com/@sample/video/123456" to SnsService.TIKTOK,
            "https://vt.tiktok.com/ZSabc123/" to SnsService.TIKTOK,
            "https://vm.tiktok.com/ZSabc123/" to SnsService.TIKTOK,
        )
        posts.forEach { (url, service) -> assertEquals(url, service, SnsUrlParser.parse(url)?.service) }
    }

    @Test
    fun refusesPagesThatAreNotPosts() {
        listOf(
            "https://x.com/sample",
            "https://example.com/sample/status/123",
            "https://x.com.example.com/sample/status/123",
            "https://user@x.com/sample/status/123",
            "https://x.com:8443/sample/status/123",
            "https://www.youtube.com/@channel",
            "ftp://x.com/sample/status/123",
        ).forEach { assertNull(it, SnsUrlParser.parse(it)) }
    }

    @Test
    fun takesTheFirstSupportedLinkOutOfSharedText() {
        assertEquals(
            "https://x.com/sample/status/123?s=46",
            SnsUrlParser.extractFirstSupportedUrl(
                "겨울 그림 https://example.com/a 이에요.\nhttps://x.com/sample/status/123?s=46입니다 https://youtu.be/dQw4w9WgXcQ",
            ),
        )
        assertEquals(
            "https://www.pixiv.net/artworks/1",
            SnsUrlParser.extractFirstSupportedUrl("(https://www.pixiv.net/artworks/1)."),
        )
        assertNull(SnsUrlParser.extractFirstSupportedUrl("링크가 없는 글"))
        assertNull(SnsUrlParser.extractFirstSupportedUrl(null))
    }

    @Test
    fun embedMirrorsOfXBecomeXLinks() {
        for (host in listOf("fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com")) {
            assertEquals(
                "https://x.com/sample/status/123",
                SnsUrlParser.extractFirstSupportedUrl("https://$host/sample/status/123"),
            )
        }
    }

    @Test
    fun loginIsSeenOnlyOnceTheSessionCookiesAreThere() {
        assertNull(SnsLoginCookies.detect(SnsLoginProvider.X, listOf("ct0=guest; guest_id=1", null)))
        val x = SnsLoginCookies.detect(
            SnsLoginProvider.X,
            listOf(null, "auth_token=token-value; ct0=csrf-value; twid=u%3D42"),
        )!!
        assertEquals("token-value", x.authToken)
        assertEquals("csrf-value", x.ct0)
        assertEquals("user_42", x.accountHint)
        assertEquals("SnsSessionSaveRequest", x.toString())

        // Visitors of Pixiv have a session cookie too.
        assertNull(SnsLoginCookies.detect(SnsLoginProvider.PIXIV, listOf("PHPSESSID=anonymousvalue")))
        val pixiv = SnsLoginCookies.detect(SnsLoginProvider.PIXIV, listOf("PHPSESSID=anon; PHPSESSID=123_Ab+Cd/Ef="))!!
        assertEquals("123_Ab+Cd/Ef=", pixiv.phpSessId)
        assertEquals("user_123", pixiv.accountHint)
    }
}
