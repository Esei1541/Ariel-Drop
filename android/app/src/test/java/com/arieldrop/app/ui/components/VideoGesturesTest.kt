package com.arieldrop.app.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoGesturesTest {
    private val duration = 225_000L

    @Test
    fun seekDragIsProportionalAndStaysInsideTheVideo() {
        assertEquals(99_000L, seekDragTarget(84_000L, dx = 100f, width = 800f, durationMs = duration))
        assertEquals(69_000L, seekDragTarget(84_000L, dx = -100f, width = 800f, durationMs = duration))
        assertEquals(204_000L, seekDragTarget(84_000L, dx = 800f, width = 800f, durationMs = duration))
        assertEquals(duration, seekDragTarget(200_000L, dx = 800f, width = 800f, durationMs = duration))
        assertEquals(0L, seekDragTarget(10_000L, dx = -800f, width = 800f, durationMs = duration))
        assertEquals(84_000L, seekDragTarget(84_000L, dx = 50f, width = 0f, durationMs = duration))
    }

    @Test
    fun seekDeltaIsSignedAndUsesPlainCharacters() {
        assertEquals("+15초", formatSeekDelta(84_000L, 99_000L))
        assertEquals("-15초", formatSeekDelta(84_000L, 69_000L))
        assertEquals("+0초", formatSeekDelta(84_000L, 84_000L))
    }

    @Test
    fun levelsRiseWithAnUpwardDragAndAreClamped() {
        assertEquals(0.8f, levelDragTarget(0.5f, dy = -100f, height = 400f), 0.001f)
        assertEquals(0.2f, levelDragTarget(0.5f, dy = 100f, height = 400f), 0.001f)
        assertEquals(1f, levelDragTarget(0.9f, dy = -400f, height = 400f), 0f)
        assertEquals(0f, levelDragTarget(0.1f, dy = 400f, height = 400f), 0f)
        assertEquals(1f, levelDragTarget(1.4f, dy = 10f, height = 0f), 0f)
    }

    @Test
    fun volumeStepsAreClamped() {
        assertEquals(8, volumeStepOf(0.5f, 15))
        assertEquals(15, volumeStepOf(1.7f, 15))
        assertEquals(0, volumeStepOf(-0.2f, 15))
        assertEquals(0, volumeStepOf(0.5f, 0))
    }

    @Test
    fun dragDirectionAndSideDecideWhatChanges() {
        assertNull(videoDragOf(startX = 100f, width = 1000f, dx = 5f, dy = 6f, slop = 10f))
        assertEquals(VideoDrag.SEEK, videoDragOf(startX = 100f, width = 1000f, dx = -40f, dy = 20f, slop = 10f))
        assertEquals(VideoDrag.BRIGHTNESS, videoDragOf(startX = 499f, width = 1000f, dx = 5f, dy = 40f, slop = 10f))
        assertEquals(VideoDrag.VOLUME, videoDragOf(startX = 500f, width = 1000f, dx = 5f, dy = -40f, slop = 10f))
    }

    @Test
    fun sideZonesTakeThirtyFivePercentEach() {
        assertEquals(VideoTapZone.LEFT, videoTapZone(349f, 1000f))
        assertEquals(VideoTapZone.CENTER, videoTapZone(350f, 1000f))
        assertEquals(VideoTapZone.CENTER, videoTapZone(650f, 1000f))
        assertEquals(VideoTapZone.RIGHT, videoTapZone(651f, 1000f))
    }

    @Test
    fun repeatedSideTapsAddUp() {
        val taps = VideoTapTracker()
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.RIGHT, 1_000L))
        assertEquals(VideoTapAction.Skip(VideoTapZone.RIGHT, 10), taps.onTap(VideoTapZone.RIGHT, 1_200L))
        assertEquals(VideoTapAction.Skip(VideoTapZone.RIGHT, 20), taps.onTap(VideoTapZone.RIGHT, 1_800L))
        assertEquals(VideoTapAction.Skip(VideoTapZone.RIGHT, 30), taps.onTap(VideoTapZone.RIGHT, 2_400L))
        // The mark is gone by now, so the next tap starts from the beginning.
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.RIGHT, 4_000L))
        assertEquals(VideoTapAction.Skip(VideoTapZone.RIGHT, 10), taps.onTap(VideoTapZone.RIGHT, 4_100L))
    }

    @Test
    fun changingSidesEndsASeries() {
        val taps = VideoTapTracker()
        taps.onTap(VideoTapZone.LEFT, 1_000L)
        assertEquals(VideoTapAction.Skip(VideoTapZone.LEFT, 10), taps.onTap(VideoTapZone.LEFT, 1_100L))
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.RIGHT, 1_200L))
        assertEquals(VideoTapAction.Skip(VideoTapZone.RIGHT, 10), taps.onTap(VideoTapZone.RIGHT, 1_300L))
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.LEFT, 1_400L))
    }

    @Test
    fun centerDoubleTapTogglesPlaybackAndSlowTapsStaySingle() {
        val taps = VideoTapTracker()
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.CENTER, 1_000L))
        assertEquals(VideoTapAction.TogglePlay, taps.onTap(VideoTapZone.CENTER, 1_299L))
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.CENTER, 1_400L))
        assertEquals(VideoTapAction.Single, taps.onTap(VideoTapZone.CENTER, 1_700L))
    }

    @Test
    fun clockShowsHoursOnlyWhenNeeded() {
        assertEquals("03:45", formatVideoClock(duration))
        assertEquals("00:00", formatVideoClock(-5L))
        assertEquals("1:02:03", formatVideoClock(3_723_000L))
        assertEquals("03:45", formatVideoDuration(225.4))
        assertNull(formatVideoDuration(null))
        assertNull(formatVideoDuration(Double.NaN))
    }

    @Test
    fun videosAreFoundByTypeOrName() {
        assertTrue(isVideoFile("video/mp4", "clip"))
        assertTrue(isVideoFile("VIDEO/MP4; codecs=avc1", "clip"))
        listOf("mp4", "M4V", "webm", "mov", "mkv", "ogv", "3gp").forEach {
            assertTrue(it, isVideoFile("application/octet-stream", "clip.$it"))
        }
        assertFalse(isVideoFile("application/octet-stream", "clip.zip"))
        assertFalse(isVideoFile("application/pdf", "clip.mp4"))
        assertFalse(isVideoFile("image/png", "clip.mp4"))
    }
}
