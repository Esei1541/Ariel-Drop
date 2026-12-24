package com.arieldrop.app.ui.components

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** Dragging across the whole width moves the video by two minutes. */
private const val SEEK_FULL_WIDTH_MS = 120_000f

/** Dragging over the whole height changes a level by a little more than its full range. */
private const val LEVEL_FULL_HEIGHT = 1.2f
private const val SIDE_ZONE = 0.35f

internal const val SKIP_SECONDS = 10
internal const val DOUBLE_TAP_MS = 300L

/** How long the skip mark stays, during which every further tap on its side skips again. */
internal const val SKIP_HINT_MS = 750L

internal enum class VideoTapZone { LEFT, CENTER, RIGHT }

internal enum class VideoDrag { SEEK, BRIGHTNESS, VOLUME }

internal fun videoTapZone(x: Float, width: Float): VideoTapZone {
    val position = if (width <= 0f) 0.5f else x / width
    return when {
        position < SIDE_ZONE -> VideoTapZone.LEFT
        position > 1f - SIDE_ZONE -> VideoTapZone.RIGHT
        else -> VideoTapZone.CENTER
    }
}

/** What a drag from [startX] does, or null while the finger has not moved farther than [slop]. */
internal fun videoDragOf(startX: Float, width: Float, dx: Float, dy: Float, slop: Float): VideoDrag? = when {
    max(abs(dx), abs(dy)) < slop -> null
    abs(dx) > abs(dy) -> VideoDrag.SEEK
    startX < width / 2f -> VideoDrag.BRIGHTNESS
    else -> VideoDrag.VOLUME
}

internal fun clampVideoPosition(positionMs: Long, durationMs: Long): Long =
    if (durationMs <= 0L) positionMs.coerceAtLeast(0L) else positionMs.coerceIn(0L, durationMs)

internal fun seekDragTarget(startMs: Long, dx: Float, width: Float, durationMs: Long): Long {
    if (width <= 0f) return clampVideoPosition(startMs, durationMs)
    return clampVideoPosition(startMs + (dx / width * SEEK_FULL_WIDTH_MS).roundToLong(), durationMs)
}

/** Brightness or volume between 0 and 1. A drag up, with a negative [dy], raises it. */
internal fun levelDragTarget(start: Float, dy: Float, height: Float): Float {
    if (height <= 0f) return start.coerceIn(0f, 1f)
    return (start - dy / height * LEVEL_FULL_HEIGHT).coerceIn(0f, 1f)
}

/** Step of the media volume that is closest to [level]. */
internal fun volumeStepOf(level: Float, maxStep: Int): Int =
    (level.coerceIn(0f, 1f) * maxStep).roundToInt().coerceIn(0, maxOf(0, maxStep))

internal sealed interface VideoTapAction {
    /** Counts as a single tap unless another one follows within [DOUBLE_TAP_MS]. */
    data object Single : VideoTapAction
    data object TogglePlay : VideoTapAction

    /** Skips [SKIP_SECONDS] toward [zone]. [totalSeconds] adds up the taps of one series. */
    data class Skip(val zone: VideoTapZone, val totalSeconds: Int) : VideoTapAction
}

/** Tells single, double and repeated taps apart. */
internal class VideoTapTracker {
    private var lastZone: VideoTapZone? = null
    private var lastTapAt = 0L
    private var skipZone: VideoTapZone? = null
    private var skipTotal = 0
    private var skippedAt = 0L

    fun onTap(zone: VideoTapZone, atMs: Long): VideoTapAction {
        val continuesSkip = skipZone == zone && atMs - skippedAt <= SKIP_HINT_MS
        val isDouble = lastZone == zone && atMs - lastTapAt < DOUBLE_TAP_MS
        if (!continuesSkip) skipZone = null
        if (!continuesSkip && !isDouble) {
            lastZone = zone
            lastTapAt = atMs
            return VideoTapAction.Single
        }
        lastZone = null
        if (zone == VideoTapZone.CENTER) return VideoTapAction.TogglePlay
        skipTotal = if (continuesSkip) skipTotal + SKIP_SECONDS else SKIP_SECONDS
        skipZone = zone
        skippedAt = atMs
        return VideoTapAction.Skip(zone, skipTotal)
    }

    fun reset() {
        lastZone = null
        skipZone = null
    }
}

/** `MM:SS`, or `H:MM:SS` from one hour on. */
internal fun formatVideoClock(positionMs: Long): String {
    val total = positionMs.coerceAtLeast(0L) / 1000L
    val hours = total / 3600L
    val minutes = (total % 3600L / 60L).toString().padStart(2, '0')
    val seconds = (total % 60L).toString().padStart(2, '0')
    return if (hours > 0L) "$hours:$minutes:$seconds" else "$minutes:$seconds"
}

/** Null while the length is unknown. */
internal fun formatVideoDuration(durationSec: Double?): String? = videoDurationMs(durationSec)?.let(::formatVideoClock)

internal fun videoDurationMs(durationSec: Double?): Long? =
    durationSec?.takeIf { it.isFinite() && it >= 0.0 }?.let { (it * 1000.0).roundToLong() }

/** `+15초` or `-15초` for the way from one position to another. */
internal fun formatSeekDelta(fromMs: Long, toMs: Long): String {
    val seconds = ((toMs - fromMs) / 1000f).roundToInt()
    return "${if (seconds < 0) "-" else "+"}${abs(seconds)}초"
}
