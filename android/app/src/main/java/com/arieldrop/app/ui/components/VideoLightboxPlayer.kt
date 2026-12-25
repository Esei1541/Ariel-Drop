package com.arieldrop.app.ui.components

import android.view.TextureView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.arieldrop.app.core.model.VideoQualityOptionDto
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import kotlin.math.roundToInt

/*
 * The inline player of the lightbox and the parts it shares with the full screen. The design sizes
 * these parts with a scale `--vs`, which is the `vs` parameter here: 1 inline, 1.18 in full screen.
 */

internal val VideoRates = listOf(0.5f to "0.5x", 0.75f to "0.75x", 1f to "1.0x", 1.25f to "1.25x", 1.5f to "1.5x", 2f to "2.0x")

private val TrackFill = Brush.horizontalGradient(listOf(Color(0xFFEED082), ArielColors.GoldLine))
private val FrameSurface = Brush.verticalGradient(listOf(ArielColors.Ink, LightboxInk))
private val InlineScrim = Brush.verticalGradient(listOf(LightboxInk.copy(alpha = 0f), LightboxInk.copy(alpha = 0.9f)))
private val MenuText = ArielColors.OnRoyal.copy(alpha = 0.76f)

/** The picture of a video at its own proportions: all of it, or with [cover] filling the whole area. */
@Composable
internal fun VideoSurface(controller: VideoPlaybackController, modifier: Modifier = Modifier, cover: Boolean = false) {
    BoxWithConstraints(modifier.fillMaxSize().clipToBounds(), contentAlignment = Alignment.Center) {
        val ratio = controller.aspectRatio
        val fillsWidth = (ratio > maxWidth / maxHeight) != cover
        val width = if (fillsWidth) maxWidth else maxHeight * ratio
        val frame = Modifier.requiredSize(width, width / ratio)
        AndroidView(
            factory = { TextureView(it).also(controller::attach) },
            update = { it.keepScreenOn = controller.wantsPlay },
            onRelease = controller::detach,
            modifier = frame,
        )
        val poster = controller.poster
        if (poster != null && !controller.hasFirstFrame) VideoPoster(poster, frame)
    }
}

/** Design `.vid-frame`: shown until the first picture of the video arrives. */
@Composable
private fun VideoPoster(poster: ImageBitmap, modifier: Modifier = Modifier) {
    Image(
        bitmap = poster,
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = modifier
            .fillMaxSize()
            .drawWithContent {
                drawContent()
                drawVignette()
            },
    )
}

/** CSS `radial-gradient(ellipse at center, ...)`, which ends in the corners. */
private fun DrawScope.drawVignette() {
    if (size.minDimension <= 0f) return
    val radius = size.width / 2f * 1.41421356f
    scale(scaleX = 1f, scaleY = size.height / size.width) {
        drawRect(
            brush = Brush.radialGradient(
                0.48f to LightboxInk.copy(alpha = 0f),
                0.74f to ArielColors.GoldDeep.copy(alpha = 0.16f),
                1f to LightboxInk.copy(alpha = 0.66f),
                center = center,
                radius = radius,
            ),
            topLeft = Offset(0f, center.y - size.width / 2f),
            size = Size(size.width, size.width),
        )
    }
}

/** The buttons of the inline player need this much room. */
private val MinStageWidth = 280.dp

/**
 * Size of the inline player in an area of [maxWidth] by [maxHeight]. A video that is taller than wide
 * gets a stage of its own proportions, as large as a picture would be, and any other one gets 16:9.
 */
internal fun videoStageSize(maxWidth: Dp, maxHeight: Dp, ratio: Float): DpSize {
    if (ratio >= 1f) {
        val width = minOf(maxWidth, maxHeight * (16f / 9f))
        return DpSize(width, width * (9f / 16f))
    }
    val height = minOf(maxHeight, maxWidth / ratio)
    return DpSize(maxOf(height * ratio, minOf(maxWidth, MinStageWidth)), height)
}

/**
 * Design `.video-inline-stage`. A page beside the current one has no [controller] and only shows its
 * [poster] with the play button.
 */
@Composable
internal fun VideoLightboxPlayer(
    controller: VideoPlaybackController?,
    video: LightboxVideo,
    poster: ImageBitmap?,
    modifier: Modifier = Modifier,
) {
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val ratio = controller?.aspectRatio ?: video.ratioBeforeLoading(poster)
        Box(
            modifier
                .size(videoStageSize(maxWidth, maxHeight, ratio))
                // Taps between the buttons must not reach the background, which closes the lightbox.
                .pointerInput(Unit) { detectTapGestures {} },
        ) {
            val shape = RoundedCornerShape(12.dp)
            Box(
                Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(FrameSurface)
                    .semantics { contentDescription = video.name }
                    .clickable(interactionSource = null, indication = null, enabled = controller != null) {
                        if (controller?.openMenu != null) controller.openMenu = null else controller?.togglePlay()
                    }
                    .then(if (controller != null) Modifier.testTag("video_frame") else Modifier),
            ) {
                if (controller != null) VideoSurface(controller) else poster?.let { VideoPoster(it) }
                Box(Modifier.fillMaxSize().border(1.dp, ArielColors.GoldLine.copy(alpha = 0.34f), shape))
            }
            if (controller == null) {
                VideoBigIcon(ArielIcon.PLAY, 46.dp, 20.dp, 1.5.dp, Modifier.align(StageCenter))
            } else {
                InlineControls(controller)
            }
        }
    }
}

/** The controls take the lower edge, so the middle of the free area lies a little higher. */
private val StageCenter = Alignment { size, space, _ ->
    IntOffset(
        (space.width - size.width) / 2,
        (space.height * 0.46f - size.height / 2f).toInt(),
    )
}

@Composable
private fun BoxScope.InlineControls(controller: VideoPlaybackController) {
    when {
        controller.hasFailed -> VideoFailedNotice(controller::play, Modifier.align(StageCenter))
        controller.isWaiting -> ArielSpinner(Modifier.align(StageCenter).testTag("video_waiting"), size = 36.dp, strokeWidth = 3.5.dp)
        !controller.wantsPlay && controller.openMenu == null -> VideoBigButton(
            controller = controller,
            size = 46.dp,
            iconSize = 20.dp,
            border = 1.5.dp,
            modifier = Modifier.align(StageCenter),
        )
    }
    Column(
        Modifier
            .align(Alignment.BottomCenter)
            .fillMaxWidth()
            .clip(RoundedCornerShape(bottomStart = 12.dp, bottomEnd = 12.dp))
            .background(InlineScrim)
            .padding(start = 10.dp, end = 10.dp, top = 20.dp, bottom = 3.dp),
    ) {
        VideoTrack(controller, vs = 1f)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                VideoButton(
                    icon = if (controller.wantsPlay) ArielIcon.PAUSE else ArielIcon.PLAY,
                    description = if (controller.wantsPlay) "일시정지" else "재생",
                    vs = 1f,
                    iconSize = 16f,
                    onClick = controller::togglePlay,
                    modifier = Modifier.testTag("video_play_button"),
                )
                VideoTime(controller, vs = 1f)
                VideoMuteButton(controller.isMuted, vs = 1f, onClick = { controller.changeMuted(!controller.isMuted) })
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                VideoButton(
                    text = controller.shownQualityLabel,
                    description = "화질",
                    vs = 1f,
                    onClick = { controller.toggleMenu(VideoMenu.QUALITY) },
                    modifier = Modifier.testTag("video_quality_button"),
                )
                VideoButton(
                    icon = ArielIcon.MAXIMIZE,
                    description = "전체화면",
                    vs = 1f,
                    onClick = controller::enterFullscreen,
                    modifier = Modifier.testTag("video_fullscreen_button"),
                )
            }
        }
    }
    if (controller.openMenu == VideoMenu.QUALITY) {
        // The menu is taller than the picture and grows out of its upper edge.
        Box(
            Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 8.dp, bottom = 40.dp)
                .wrapContentSize(Alignment.BottomEnd, unbounded = true),
        ) {
            VideoQualityMenu(controller, vs = 1f)
        }
    }
}

/** Takes the place of the play button. A tap tries again. */
@Composable
internal fun VideoFailedNotice(onRetry: () -> Unit, modifier: Modifier = Modifier) {
    ArielText(
        text = "재생할 수 없는 동영상입니다.",
        size = 12.5f,
        weight = FontWeight.SemiBold,
        color = ArielColors.OnRoyal,
        maxLines = 1,
        modifier = modifier
            .clip(PillShape)
            .background(LightboxInk.copy(alpha = 0.76f))
            .clickable(role = Role.Button, onClickLabel = "다시 시도", onClick = onRetry)
            .padding(horizontal = 14.dp, vertical = 8.dp)
            .testTag("video_failed"),
    )
}

/** Design `round(calc(<size>px * var(--vs)), 2px)`: an odd size next to an even one would sit half a pixel off its center. */
internal fun evenVideoSize(size: Float, vs: Float): Dp = ((size * vs / 2f).roundToInt() * 2).dp

/** Design `.vid-btn`. */
@Composable
internal fun VideoButton(
    description: String,
    vs: Float,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ArielIcon? = null,
    text: String? = null,
    iconSize: Float = 18f,
    iconModifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color = ArielColors.OnRoyal,
    textWeight: FontWeight = FontWeight.Bold,
    minWidth: Dp = evenVideoSize(32f, vs),
) {
    Row(
        modifier = modifier
            .height(evenVideoSize(32f, vs))
            .widthIn(min = minWidth)
            .alpha(if (enabled) 1f else 0.3f)
            .clip(PillShape)
            .semantics { contentDescription = description }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 7.dp * vs),
        horizontalArrangement = Arrangement.spacedBy(5.dp * vs, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) ArielIconImage(icon, color, evenVideoSize(iconSize, vs), iconModifier)
        if (text != null) VideoText(text, 12f * vs, textWeight, color = color)
    }
}

@Composable
internal fun VideoText(
    text: String,
    size: Float,
    weight: FontWeight,
    modifier: Modifier = Modifier,
    color: Color = ArielColors.OnRoyal,
) {
    ArielText(
        text = text,
        size = size,
        weight = weight,
        color = color,
        lineHeight = size,
        tabular = true,
        maxLines = 1,
        modifier = modifier,
    )
}

@Composable
internal fun VideoMuteButton(silent: Boolean, vs: Float, onClick: () -> Unit) {
    VideoButton(
        icon = if (silent) ArielIcon.VOLUME_OFF else ArielIcon.VOLUME,
        description = if (silent) "음소거 해제" else "음소거",
        vs = vs,
        onClick = onClick,
        modifier = Modifier.testTag("video_mute_button"),
    )
}

@Composable
internal fun VideoTime(controller: VideoPlaybackController, vs: Float, modifier: Modifier = Modifier) {
    VideoText(
        text = "${formatVideoClock(controller.shownPositionMs)} / ${formatVideoClock(controller.durationMs)}",
        size = 12f * vs,
        weight = FontWeight.SemiBold,
        modifier = modifier.testTag("video_time"),
    )
}

@Composable
private fun VideoBigIcon(icon: ArielIcon, size: Dp, iconSize: Dp, border: Dp, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(LightboxInk.copy(alpha = 0.6f))
            .border(border, ArielColors.GoldLine, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        ArielIconImage(icon, ArielColors.OnRoyal, iconSize)
    }
}

/** Design `.vid-big`: starts and pauses the video. */
@Composable
internal fun VideoBigButton(
    controller: VideoPlaybackController,
    size: Dp,
    iconSize: Dp,
    border: Dp,
    modifier: Modifier = Modifier,
) {
    val playing = controller.wantsPlay
    VideoBigIcon(
        icon = if (playing) ArielIcon.PAUSE else ArielIcon.PLAY,
        size = size,
        iconSize = iconSize,
        border = border,
        modifier = modifier
            .clip(CircleShape)
            .semantics { contentDescription = if (playing) "일시정지" else "재생" }
            .clickable(role = Role.Button, onClick = controller::togglePlay)
            .testTag("video_big_button"),
    )
}

/** Gold line for the played part, with a pale one below for the loaded part. */
internal fun DrawScope.drawVideoRail(top: Float, height: Float, played: Float, loaded: Float = 0f) {
    val radius = CornerRadius(height / 2f)
    fun part(fraction: Float) = Size(size.width * fraction.coerceIn(0f, 1f), height)
    drawRoundRect(ArielColors.OnRoyal.copy(alpha = 0.24f), Offset(0f, top), part(1f), radius)
    drawRoundRect(ArielColors.OnRoyal.copy(alpha = 0.34f), Offset(0f, top), part(loaded), radius)
    if (played > 0f) drawRoundRect(TrackFill, Offset(0f, top), part(played), radius)
}

/**
 * Design `.vid-track`. It consumes the touch from the first contact on, so that neither the pager of
 * the lightbox nor the gestures of the full screen take part in the drag.
 */
@Composable
internal fun VideoTrack(controller: VideoPlaybackController, vs: Float, modifier: Modifier = Modifier) {
    val duration = controller.durationMs
    fun fractionOf(positionMs: Long): Float = if (duration <= 0L) 0f else (positionMs.toFloat() / duration).coerceIn(0f, 1f)
    val played = fractionOf(controller.shownPositionMs)
    val loaded = fractionOf(controller.bufferedMs)
    Box(
        modifier
            .fillMaxWidth()
            .height(20.dp * vs)
            .testTag("video_track")
            .semantics(mergeDescendants = true) {
                contentDescription = "재생 위치"
                stateDescription = formatVideoClock(controller.shownPositionMs)
                progressBarRangeInfo = ProgressBarRangeInfo(played, 0f..1f)
                setProgress { fraction ->
                    controller.seekTo((fraction * controller.durationMs).toLong())
                    true
                }
            }
            .pointerInput(controller) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    fun follow(x: Float) {
                        val fraction = if (size.width > 0) (x / size.width).coerceIn(0f, 1f) else 0f
                        controller.scrubMs = (fraction * controller.durationMs).toLong()
                    }
                    var completed = false
                    try {
                        follow(down.position.x)
                        completed = drag(down.id) { change ->
                            change.consume()
                            follow(change.position.x)
                        }
                    } finally {
                        controller.endScrub(commit = completed)
                    }
                }
            }
            .drawBehind {
                val rail = 4.dp.toPx() * vs
                drawVideoRail(center.y - rail / 2f, rail, played, loaded)
                val thumb = Offset(size.width * played, center.y)
                val line = 2.dp.toPx() * vs
                val radius = 13.dp.toPx() * vs / 2f
                drawCircle(ArielColors.OnRoyal, radius - line / 2f, thumb)
                drawCircle(ArielColors.GoldLine, radius - line / 2f, thumb, style = Stroke(line))
            },
    )
}

/** Design `.vid-menu`. */
@Composable
private fun VideoMenuCard(width: Float, vs: Float, tag: String, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(14.dp * vs)
    Column(
        Modifier
            .width(width.dp * vs)
            .clip(shape)
            .background(LightboxInk.copy(alpha = 0.94f))
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.5f), shape)
            .pointerInput(Unit) { detectTapGestures {} }
            .testTag(tag)
            .padding(6.dp * vs + 1.dp),
    ) {
        content()
    }
}

@Composable
private fun VideoMenuItem(
    text: String,
    vs: Float,
    tag: String,
    onClick: () -> Unit,
    active: Boolean = false,
    trailing: ArielIcon? = if (active) ArielIcon.CHECK else null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(28.dp * vs)
            .clip(RoundedCornerShape(8.dp * vs))
            .semantics { selected = active }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 9.dp * vs)
            .testTag(tag),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        VideoText(text, 12.5f * vs, if (active) FontWeight.ExtraBold else FontWeight.SemiBold)
        if (trailing != null) {
            ArielIconImage(trailing, ArielColors.GoldLine, 15.dp * vs, strokeWidth = if (active) 2.4f else 1.9f)
        }
    }
}

/** Every quality of the video, whatever network is in use, above the defaults of the settings screen. */
@Composable
internal fun VideoQualityMenu(controller: VideoPlaybackController, vs: Float) {
    VideoMenuCard(width = 204f, vs = vs, tag = "video_quality_menu") {
        controller.qualities.forEach { option ->
            VideoMenuItem(
                text = option.menuLabel(controller.manifest?.sourceQualityLabel),
                vs = vs,
                tag = "video_quality_${option.id}",
                onClick = { controller.pickQuality(option.id) },
                active = option.id == controller.shownQualityId,
            )
        }
        Column(
            Modifier
                .padding(top = 6.dp * vs)
                .drawBehind {
                    val line = 1.dp.toPx()
                    drawLine(
                        ArielColors.GoldLine.copy(alpha = 0.34f),
                        Offset(0f, line / 2f),
                        Offset(size.width, line / 2f),
                        line,
                    )
                }
                .padding(top = 6.dp * vs + 1.dp),
        ) {
            VideoNetworkType.entries.forEach { network ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(22.dp * vs)
                        .padding(horizontal = 9.dp * vs),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    VideoText("${network.label} 기본 화질", 11.5f * vs, FontWeight.Normal, color = MenuText)
                    VideoText(
                        text = controller.host.defaultQuality(network).label,
                        size = 11.5f * vs,
                        weight = FontWeight.Bold,
                        color = ArielColors.GoldLine,
                        modifier = Modifier.testTag("video_default_${network.name.lowercase()}"),
                    )
                }
            }
            controller.host.openQualitySettings?.let { openSettings ->
                VideoMenuItem(
                    text = "기본 화질 설정",
                    vs = vs,
                    tag = "video_quality_settings",
                    onClick = openSettings,
                    trailing = ArielIcon.CHEVRON_RIGHT,
                )
            }
        }
    }
}

private fun VideoQualityOptionDto.menuLabel(sourceLabel: String?): String =
    if (id == StreamQualityPreference.ORIGINAL.id && sourceLabel != null) "$label ($sourceLabel)" else label

@Composable
internal fun VideoRateMenu(controller: VideoPlaybackController, vs: Float) {
    VideoMenuCard(width = 104f, vs = vs, tag = "video_rate_menu") {
        VideoRates.forEach { (rate, label) ->
            VideoMenuItem(
                text = label,
                vs = vs,
                tag = "video_rate_$label",
                onClick = { controller.changeSpeed(rate) },
                active = rate == controller.speed,
            )
        }
    }
}
