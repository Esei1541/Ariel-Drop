package com.arieldrop.app.core.video

import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.model.VideoQualityOptionDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VideoPlaybackChoiceTest {
    private fun manifest(vararg encoded: Pair<String, String>, original: Boolean = true) = VideoManifestDto(
        fileId = "v1",
        qualities = listOfNotNull(
            VideoQualityOptionDto(id = "original", label = "원본", mode = "direct", url = "/stream").takeIf { original },
        ) + encoded.map { (id, status) ->
            VideoQualityOptionDto(id = id, label = id, mode = "hls", status = status, url = "/hls/$id/index.m3u8")
        },
    )

    private fun choose(manifest: VideoManifestDto, wanted: StreamQualityPreference, originalPlayable: Boolean = true) =
        chooseVideoPlayback(manifest, wanted, originalPlayable)?.let { it.option.id to it.upgradeTo?.id }

    @Test
    fun originalPlaysTheUploadedFile() {
        assertEquals("original" to null, choose(manifest("1080p" to "ready"), StreamQualityPreference.ORIGINAL))
    }

    @Test
    fun readyQualityPlaysDirectly() {
        val all = manifest("1080p" to "ready", "720p" to "ready", "480p" to "ready")
        assertEquals("720p" to null, choose(all, StreamQualityPreference.P720))
    }

    @Test
    fun bestReadyLowerQualityBridgesUntilTheWantedOneIsEncoded() {
        val encoding = manifest("360p" to "ready", "1080p" to "encoding", "480p" to "ready", "720p" to "pending")
        assertEquals("480p" to "1080p", choose(encoding, StreamQualityPreference.P1080))
        assertEquals("480p" to "720p", choose(encoding, StreamQualityPreference.P720))
        assertEquals("1080p", chooseVideoPlayback(encoding, StreamQualityPreference.P1080)?.target?.id)
    }

    @Test
    fun higherQualityNeverBridges() {
        val onlyHigher = manifest("1080p" to "ready", "480p" to "encoding")
        assertEquals("480p" to null, choose(onlyHigher, StreamQualityPreference.P480))
    }

    @Test
    fun wantedQualityPlaysWhileEncodingWhenNothingLowerIsReady() {
        assertEquals("720p" to null, choose(manifest("720p" to "pending", "480p" to "encoding"), StreamQualityPreference.P720))
    }

    @Test
    fun missingQualityFallsToTheClosestLowerOneOrTheOriginal() {
        assertEquals("480p" to null, choose(manifest("480p" to "ready", "360p" to "ready"), StreamQualityPreference.P1080))
        assertEquals("original" to null, choose(manifest(), StreamQualityPreference.P720))
        assertEquals("original" to null, choose(manifest("1080p" to "ready"), StreamQualityPreference.P720))
    }

    @Test
    fun unplayableOriginalGivesWayToTheBestEncodedQuality() {
        val all = manifest("720p" to "ready", "1080p" to "encoding")
        assertEquals("720p" to "1080p", choose(all, StreamQualityPreference.ORIGINAL, originalPlayable = false))
        assertNull(choose(manifest(), StreamQualityPreference.ORIGINAL, originalPlayable = false))
        assertNull(choose(manifest(original = false), StreamQualityPreference.ORIGINAL))
    }

    @Test
    fun preferencesKeepTheServerIds() {
        assertEquals(listOf("original", "1080p", "720p", "480p", "360p"), StreamQualityPreference.entries.map { it.id })
        assertEquals(listOf("원본", "1080p", "720p", "480p", "360p"), StreamQualityPreference.entries.map { it.label })
        assertEquals(StreamQualityPreference.P480, StreamQualityPreference.fromId("480p"))
        assertNull(StreamQualityPreference.fromId("240p"))
        assertNull(StreamQualityPreference.fromId(null))
    }
}
