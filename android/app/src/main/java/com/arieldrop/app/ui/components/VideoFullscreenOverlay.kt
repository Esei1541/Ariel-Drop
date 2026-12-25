package com.arieldrop.app.ui.components

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.os.Build
import android.provider.Settings
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.arieldrop.app.core.video.VideoNetworkType
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.cssShadow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private const val VS = 1.18f
private const val MENU_VS = 1.05f
private const val HUD_TIMEOUT_MS = 3_000L
private const val LEVEL_HINT_MS = 500L
private const val HUD_FADE_MS = 180
private const val HANDLE_SLIDE_MS = 200
private const val HANDLE_BOUNCE_MS = 160
private const val HANDLE_BOUNCE = 1.12f

/** Level the sound comes back with when the media volume itself is zero. */
private const val UNMUTED_LEVEL = 0.5f

private val HudTop = Brush.verticalGradient(listOf(LightboxInk.copy(alpha = 0.86f), LightboxInk.copy(alpha = 0f)))
private val HudBottom = Brush.verticalGradient(listOf(LightboxInk.copy(alpha = 0f), LightboxInk.copy(alpha = 0.88f)))
private val LevelFill = Brush.verticalGradient(listOf(ArielColors.OnRoyal, ArielColors.GoldLine))

/**
 * Everything the full screen changes outside its own content. The dialog of the lightbox has a window
 * of its own above the activity, so both windows are changed, and [exit] puts both back.
 */
internal class VideoFullscreenSession(private val activity: Activity?, dialogWindow: Window?) {
    private class SavedWindow(val window: Window, val cutoutMode: Int, val barsBehavior: Int)

    private val windows = listOfNotNull(dialogWindow, activity?.window).distinct()
    private var saved: List<SavedWindow> = emptyList()
    private val isActive get() = saved.isNotEmpty()

    fun enter() {
        if (isActive) return
        saved = windows.map { window ->
            val bars = barsOf(window)
            val state = SavedWindow(window, cutoutModeOf(window), bars.systemBarsBehavior)
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                window.edit { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
            }
            state
        }
    }

    fun requestLandscape(landscape: Boolean) {
        if (!isActive) return
        activity?.requestedOrientation = if (landscape) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        }
    }

    fun keepScreenOn(on: Boolean) {
        if (!isActive) return
        windows.forEach {
            if (on) {
                it.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                it.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    /** Between 0 and 1: the brightness of these windows, or the one of the device as long as they have none. */
    fun brightness(): Float {
        val own = windows.firstOrNull()?.attributes?.screenBrightness ?: -1f
        if (own >= 0f) return own
        val resolver = activity?.contentResolver ?: return UNKNOWN_BRIGHTNESS
        return Settings.System.getInt(resolver, Settings.System.SCREEN_BRIGHTNESS, -1)
            .takeIf { it >= 0 }
            ?.let { (it / 255f).coerceIn(0f, 1f) }
            ?: UNKNOWN_BRIGHTNESS
    }

    fun setBrightness(level: Float) {
        if (!isActive) return
        windows.forEach { it.edit { screenBrightness = level.coerceIn(MIN_BRIGHTNESS, 1f) } }
    }

    /** Safe to call more than once. */
    fun exit() {
        if (!isActive) return
        keepScreenOn(false)
        saved.forEach { state ->
            state.window.edit {
                screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) layoutInDisplayCutoutMode = state.cutoutMode
            }
            val bars = barsOf(state.window)
            bars.show(WindowInsetsCompat.Type.systemBars())
            bars.systemBarsBehavior = state.barsBehavior
        }
        saved = emptyList()
        activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    private fun barsOf(window: Window) = WindowCompat.getInsetsController(window, window.decorView)

    private fun cutoutModeOf(window: Window): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) window.attributes.layoutInDisplayCutoutMode else 0

    private fun Window.edit(change: WindowManager.LayoutParams.() -> Unit) {
        attributes = attributes.apply(change)
    }

    private companion object {
        const val UNKNOWN_BRIGHTNESS = 0.5f

        /** Some devices turn the screen off at zero. */
        const val MIN_BRIGHTNESS = 0.01f
    }
}

/** The media volume of the device. */
@Stable
private class MediaVolume(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val maxStep = audio?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 0

    var level by mutableFloatStateOf(0f)
        private set

    init {
        refresh()
    }

    fun refresh() {
        val step = audio?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0
        level = if (maxStep > 0) step.toFloat() / maxStep else 0f
    }

    fun change(target: Float) {
        // Refused while the device is in a do not disturb mode.
        runCatching { audio?.setStreamVolume(AudioManager.STREAM_MUSIC, volumeStepOf(target, maxStep), 0) }
        level = target
    }
}

/** What the picture shows while a gesture runs and shortly after it. */
private sealed interface GestureMark {
    data class Skip(val zone: VideoTapZone, val seconds: Int) : GestureMark
    data class Seek(val fromMs: Long, val toMs: Long) : GestureMark
    data class Brightness(val level: Float) : GestureMark
    data class Volume(val level: Float) : GestureMark
}

@Stable
private class FullscreenGestures(
    private val controller: VideoPlaybackController,
    private val session: VideoFullscreenSession,
    private val volume: MediaVolume,
    private val scope: CoroutineScope,
) {
    var mark by mutableStateOf<GestureMark?>(null)
        private set
    var isHudVisible by mutableStateOf(true)

    /** Grows with every use of the buttons, which keeps them on the screen a little longer. */
    var uses by mutableIntStateOf(0)
        private set

    private val taps = VideoTapTracker()
    private var tapJob: Job? = null
    private var markJob: Job? = null
    private var startMs = 0L
    private var startLevel = 0f

    val isSilent: Boolean get() = controller.isMuted || volume.level == 0f

    fun use(action: () -> Unit) {
        uses++
        action()
    }

    fun toggleHud() {
        if (!isHudVisible) volume.refresh()
        isHudVisible = !isHudVisible
    }

    fun toggleSilence() {
        volume.refresh()
        val silent = isSilent
        controller.changeMuted(!silent)
        if (silent && volume.level == 0f) volume.change(UNMUTED_LEVEL)
    }

    fun onTap(zone: VideoTapZone, atMs: Long) {
        tapJob?.cancel()
        when (val action = taps.onTap(zone, atMs)) {
            VideoTapAction.Single -> tapJob = scope.launch {
                delay(DOUBLE_TAP_MS)
                toggleHud()
            }
            VideoTapAction.TogglePlay -> controller.togglePlay()
            is VideoTapAction.Skip -> {
                controller.skip(if (zone == VideoTapZone.LEFT) -SKIP_SECONDS else SKIP_SECONDS)
                mark = GestureMark.Skip(zone, action.totalSeconds)
                clearMarkAfter(SKIP_HINT_MS)
            }
        }
    }

    fun startDrag(drag: VideoDrag) {
        tapJob?.cancel()
        markJob?.cancel()
        taps.reset()
        volume.refresh()
        startMs = controller.positionMs
        startLevel = when {
            drag == VideoDrag.BRIGHTNESS -> session.brightness()
            isSilent -> 0f
            else -> volume.level
        }
    }

    fun drag(drag: VideoDrag, moved: Offset, width: Float, height: Float) {
        when (drag) {
            VideoDrag.SEEK -> {
                val target = seekDragTarget(startMs, moved.x, width, controller.durationMs)
                controller.scrubMs = target
                mark = GestureMark.Seek(startMs, target)
            }
            VideoDrag.BRIGHTNESS -> {
                val level = levelDragTarget(startLevel, moved.y, height)
                session.setBrightness(level)
                mark = GestureMark.Brightness(level)
            }
            VideoDrag.VOLUME -> {
                val level = levelDragTarget(startLevel, moved.y, height)
                if (level > 0f && controller.isMuted) controller.changeMuted(false)
                volume.change(level)
                mark = GestureMark.Volume(level)
            }
        }
    }

    fun endDrag(drag: VideoDrag, completed: Boolean) {
        if (drag == VideoDrag.SEEK) {
            controller.endScrub(commit = completed)
            mark = null
        } else {
            clearMarkAfter(LEVEL_HINT_MS)
        }
    }

    private fun clearMarkAfter(delayMs: Long) {
        markJob?.cancel()
        markJob = scope.launch {
            delay(delayMs)
            mark = null
        }
    }
}

private fun Modifier.videoGestures(controller: VideoPlaybackController, gestures: FullscreenGestures): Modifier =
    pointerInput(controller, gestures) {
        awaitEachGesture {
            val down = awaitFirstDown()
            if (controller.isLocked) return@awaitEachGesture
            // The touch that closes a menu does nothing else when it is a tap.
            val closesMenu = controller.openMenu != null
            controller.openMenu = null
            val width = size.width.toFloat()
            var drag: VideoDrag? = null
            var completed = false
            var releasedAt = 0L
            try {
                while (true) {
                    val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                    if (change.isConsumed) break
                    if (!change.pressed) {
                        completed = true
                        releasedAt = change.uptimeMillis
                        break
                    }
                    val moved = change.position - down.position
                    val running = drag ?: videoDragOf(down.position.x, width, moved.x, moved.y, viewConfiguration.touchSlop)
                        ?.also(gestures::startDrag)
                        ?: continue
                    drag = running
                    change.consume()
                    gestures.drag(running, moved, width, size.height.toFloat())
                }
            } finally {
                drag?.let { gestures.endDrag(it, completed) }
            }
            if (drag == null && completed && !closesMenu) {
                gestures.onTap(videoTapZone(down.position.x, width), releasedAt)
            }
        }
    }

/** Design `.vid-player.mobile`: the whole window for the video, with buttons and gestures on top. */
@Composable
internal fun VideoFullscreenOverlay(controller: VideoPlaybackController) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val dialogWindow = (LocalView.current.parent as? DialogWindowProvider)?.window
    val scope = rememberCoroutineScope()
    val session = remember(activity, dialogWindow) { VideoFullscreenSession(activity, dialogWindow) }
    val volume = remember(context) { MediaVolume(context) }
    val gestures = remember(controller, session) { FullscreenGestures(controller, session, volume, scope) }
    var cover by remember { mutableStateOf(false) }

    DisposableEffect(session) {
        session.enter()
        onDispose { session.exit() }
    }
    // The proportions may only become known once the video is loaded.
    LaunchedEffect(session, controller.isPortrait) { session.requestLandscape(!controller.isPortrait) }
    // Nothing is composed any more once the app is in the background, so this must not wait for onDispose.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        controller.pause()
        session.exit()
        controller.exitFullscreen()
    }
    LaunchedEffect(session, controller.wantsPlay) { session.keepScreenOn(controller.wantsPlay) }

    val idle = controller.wantsPlay && controller.openMenu == null && controller.scrubMs == null && gestures.mark == null
    LaunchedEffect(gestures.isHudVisible, idle, gestures.uses, controller.isLocked) {
        if (gestures.isHudVisible && idle && !controller.isLocked) {
            delay(HUD_TIMEOUT_MS)
            gestures.isHudVisible = false
        }
    }

    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .background(LightboxInk)
            .testTag("video_fullscreen"),
    ) {
        val landscape = maxWidth > maxHeight
        VideoSurface(controller, cover = cover)
        Box(
            Modifier
                .fillMaxSize()
                .testTag("video_gestures")
                .semantics {
                    contentDescription = controller.video.name
                    onClick(label = "버튼 표시") {
                        if (!controller.isLocked) gestures.toggleHud()
                        true
                    }
                }
                .videoGestures(controller, gestures),
        )
        gestures.mark?.let { GestureMarks(it, controller) }
        if (controller.isLocked) {
            UnlockButton(
                onClick = {
                    controller.changeLocked(false)
                    gestures.isHudVisible = true
                },
            )
        } else {
            FullscreenHud(
                controller = controller,
                gestures = gestures,
                landscape = landscape,
                cover = cover,
                onToggleCover = { cover = !cover },
                onRotate = { session.requestLandscape(!landscape) },
            )
        }
    }
}

/** At least [design], and clear of a camera hole on that side. */
@Composable
private fun sidePadding(design: Dp, start: Boolean): Dp {
    val cutout = WindowInsets.displayCutout.asPaddingValues()
    val direction = LocalLayoutDirection.current
    return maxOf(design, if (start) cutout.calculateStartPadding(direction) else cutout.calculateEndPadding(direction))
}

@Composable
private fun HudFade(visible: Boolean, modifier: Modifier, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(HUD_FADE_MS)),
        exit = fadeOut(tween(HUD_FADE_MS)),
        modifier = modifier,
    ) {
        content()
    }
}

@Composable
private fun BoxScope.FullscreenHud(
    controller: VideoPlaybackController,
    gestures: FullscreenGestures,
    landscape: Boolean,
    cover: Boolean,
    onToggleCover: () -> Unit,
    onRotate: () -> Unit,
) {
    val mark = gestures.mark
    val visible = gestures.isHudVisible
    val showsCenter = visible && mark == null && controller.openMenu == null && !controller.hasFailed
    val changesLevel = mark is GestureMark.Brightness || mark is GestureMark.Volume

    if (controller.hasFailed) {
        VideoFailedNotice(controller::play, Modifier.align(Alignment.Center))
    } else if (controller.isWaiting && !showsCenter && mark == null) {
        ArielSpinner(Modifier.align(Alignment.Center), size = 48.dp)
    }
    HudFade(visible && mark == null, Modifier.align(Alignment.TopCenter)) {
        HudTopBar(controller, gestures, landscape)
    }
    HudFade(showsCenter, Modifier.align(Alignment.Center)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(32.dp * VS),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SkipButton(ArielIcon.ROTATE_CCW, "10초 뒤로", "video_skip_back") {
                gestures.use { controller.skip(-SKIP_SECONDS) }
            }
            Box(contentAlignment = Alignment.Center) {
                val size = evenVideoSize(70f, VS)
                VideoBigButton(controller, size, iconSize = evenVideoSize(28f, VS), border = 1.5.dp * VS)
                if (controller.isWaiting) ArielSpinner(size = size, strokeWidth = 3.dp * VS)
            }
            SkipButton(ArielIcon.ROTATE, "10초 앞으로", "video_skip_forward") {
                gestures.use { controller.skip(SKIP_SECONDS) }
            }
        }
    }
    HudFade(visible && !changesLevel, Modifier.align(Alignment.BottomCenter)) {
        HudBottomBar(controller, gestures, landscape, cover, onToggleCover, onRotate)
    }
    controller.openMenu?.let { menu ->
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .padding(
                    top = if (landscape) 58.dp else 122.dp,
                    end = sidePadding(if (landscape) 20.dp else 14.dp, start = false),
                ),
        ) {
            when (menu) {
                VideoMenu.QUALITY -> VideoQualityMenu(controller, MENU_VS)
                VideoMenu.RATE -> VideoRateMenu(controller, MENU_VS)
            }
        }
    }
}

@Composable
private fun HudTopBar(controller: VideoPlaybackController, gestures: FullscreenGestures, landscape: Boolean) {
    val padding = Modifier
        .fillMaxWidth()
        .background(HudTop)
        .padding(
            start = sidePadding(18.dp * VS, start = true),
            end = sidePadding(18.dp * VS, start = false),
            top = if (landscape) 10.dp * VS else 34.dp,
            bottom = 34.dp * VS,
        )
        .testTag("video_hud_top")
    if (landscape) {
        Row(padding, Arrangement.spacedBy(12.dp * VS), Alignment.CenterVertically) {
            HudTitle(controller, Modifier.weight(1f))
            HudOptions(controller)
        }
    } else {
        Column(padding, Arrangement.spacedBy(4.dp)) {
            HudTitle(controller, Modifier.fillMaxWidth())
            HudOptions(controller, Modifier.align(Alignment.End))
        }
    }
}

@Composable
private fun HudTitle(controller: VideoPlaybackController, modifier: Modifier) {
    Row(modifier, Arrangement.spacedBy(6.dp * VS), Alignment.CenterVertically) {
        VideoButton(
            icon = ArielIcon.ARROW_LEFT,
            description = "전체화면 나가기",
            vs = VS,
            onClick = controller::exitFullscreen,
            modifier = Modifier.testTag("video_back_button"),
        )
        ArielText(
            text = controller.video.name,
            size = 13.5f * VS,
            weight = FontWeight.Bold,
            color = ArielColors.OnRoyal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f, fill = false)
                .testTag("video_title"),
        )
        Row(
            modifier = Modifier
                .padding(start = 4.dp * VS)
                .height(26.dp * VS)
                .background(LightboxInk.copy(alpha = 0.44f), PillShape)
                .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.6f), PillShape)
                .padding(horizontal = 9.dp * VS)
                .testTag("video_network_badge"),
            horizontalArrangement = Arrangement.spacedBy(5.dp * VS),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val network = controller.network
            ArielIconImage(
                if (network == VideoNetworkType.WIFI) ArielIcon.WIFI else ArielIcon.SIGNAL,
                ArielColors.OnRoyal,
                13.dp * VS,
            )
            VideoText(network.label, 11f * VS, FontWeight.Bold, Modifier.testTag("video_network_label"))
        }
    }
}

@Composable
private fun HudOptions(controller: VideoPlaybackController, modifier: Modifier = Modifier) {
    Row(modifier, Arrangement.spacedBy(2.dp * VS), Alignment.CenterVertically) {
        VideoButton(
            icon = ArielIcon.SLIDERS,
            text = controller.shownQualityLabel,
            description = "화질",
            vs = VS,
            onClick = { controller.toggleMenu(VideoMenu.QUALITY) },
            modifier = Modifier.testTag("video_quality_button"),
        )
        VideoButton(
            icon = ArielIcon.GAUGE,
            text = VideoRates.firstOrNull { it.first == controller.speed }?.second,
            description = "배속",
            vs = VS,
            onClick = { controller.toggleMenu(VideoMenu.RATE) },
            modifier = Modifier.testTag("video_rate_button"),
        )
        VideoButton(
            icon = ArielIcon.LOCK,
            description = "화면 잠금",
            vs = VS,
            onClick = { controller.changeLocked(true) },
            modifier = Modifier.testTag("video_lock_button"),
        )
    }
}

@Composable
private fun SkipButton(icon: ArielIcon, description: String, tag: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(50.dp * VS)
            .clip(CircleShape)
            .background(LightboxInk.copy(alpha = 0.44f))
            .semantics { contentDescription = description }
            .clickable(role = Role.Button, onClick = onClick)
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        ArielIconImage(icon, ArielColors.OnRoyal, 32.dp * VS, strokeWidth = 1.7f)
        VideoText("$SKIP_SECONDS", 10f * VS, FontWeight.ExtraBold)
    }
}

@Composable
private fun HudBottomBar(
    controller: VideoPlaybackController,
    gestures: FullscreenGestures,
    landscape: Boolean,
    cover: Boolean,
    onToggleCover: () -> Unit,
    onRotate: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(HudBottom)
            .padding(
                start = sidePadding(20.dp * VS, start = true),
                end = sidePadding(20.dp * VS, start = false),
                top = 34.dp * VS,
                bottom = if (landscape) 8.dp * VS else 28.dp,
            )
            .testTag("video_hud_bottom"),
    ) {
        VideoTrack(controller, VS)
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            VideoTime(controller, VS)
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp * VS), verticalAlignment = Alignment.CenterVertically) {
                VideoMuteButton(gestures.isSilent, VS, onClick = { gestures.use(gestures::toggleSilence) })
                VideoButton(
                    icon = ArielIcon.PROPORTIONS,
                    text = if (cover) "채우기" else "맞춤",
                    description = "화면 비율",
                    vs = VS,
                    onClick = { gestures.use(onToggleCover) },
                    modifier = Modifier.testTag("video_fit_button"),
                )
                VideoButton(
                    icon = ArielIcon.SMARTPHONE,
                    description = if (landscape) "세로로 돌리기" else "가로로 돌리기",
                    vs = VS,
                    onClick = { gestures.use(onRotate) },
                    iconModifier = Modifier.rotate(if (landscape) 0f else 90f),
                    modifier = Modifier.testTag("video_rotate_button"),
                )
                VideoButton(
                    icon = ArielIcon.MINIMIZE,
                    description = "전체화면 종료",
                    vs = VS,
                    onClick = controller::exitFullscreen,
                    modifier = Modifier.testTag("video_exit_fullscreen_button"),
                )
            }
        }
    }
}

/** Design `.vid-unlock`, the only thing on a locked screen. */
@Composable
private fun BoxScope.UnlockButton(onClick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp * VS)
    Column(
        modifier = Modifier
            .align(Alignment.CenterEnd)
            .padding(end = sidePadding(20.dp * VS, start = false))
            .clip(shape)
            .background(LightboxInk.copy(alpha = 0.56f))
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.56f), shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 11.dp * VS, vertical = 12.dp * VS)
            .testTag("video_unlock_button"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(7.dp * VS),
    ) {
        ArielIconImage(ArielIcon.UNLOCK, ArielColors.OnRoyal, 20.dp * VS)
        VideoText("잠금 해제", 11f * VS, FontWeight.Bold)
    }
}

private val LeftHandle = RoundedCornerShape(topEnd = 999.dp, bottomEnd = 999.dp)
private val RightHandle = RoundedCornerShape(topStart = 999.dp, bottomStart = 999.dp)
private val HandleEasing = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

/** The gold line of a handle, open on the side that lies against the edge of the screen. */
private fun Modifier.handleLine(back: Boolean): Modifier = drawWithCache {
    val stroke = 1.dp.toPx()
    val inset = stroke / 2f
    val radius = size.height / 2f
    val line = Path().apply {
        if (back) {
            moveTo(0f, inset)
            arcTo(Rect(Offset(size.width - radius, radius), radius - inset), -90f, 180f, forceMoveTo = false)
            lineTo(0f, size.height - inset)
        } else {
            moveTo(size.width, inset)
            arcTo(Rect(Offset(radius, radius), radius - inset), -90f, -180f, forceMoveTo = false)
            lineTo(size.width, size.height - inset)
        }
    }
    onDrawBehind { drawPath(line, ArielColors.GoldLine.copy(alpha = 0.56f), style = Stroke(stroke)) }
}

/** Design `.vid-ripple`: slides in from the edge once, and only its number bounces as [seconds] grows. */
@Composable
private fun SkipHandle(back: Boolean, seconds: Int, modifier: Modifier) {
    val shape = if (back) LeftHandle else RightHandle
    val slide = remember { Animatable(0f) }
    LaunchedEffect(slide) { slide.animateTo(1f, tween(HANDLE_SLIDE_MS, easing = HandleEasing)) }
    val firstSeconds = remember { seconds }
    val bounce = remember(seconds) { Animatable(if (seconds == firstSeconds) 1f else HANDLE_BOUNCE) }
    LaunchedEffect(bounce) { bounce.animateTo(1f, tween(HANDLE_BOUNCE_MS, easing = EaseOut)) }

    Row(
        modifier = modifier
            .graphicsLayer {
                translationX = (if (back) -size.width else size.width) * (1f - slide.value)
                alpha = 0.2f + 0.8f * slide.value
                // An offscreen buffer would cut the shadow off while the handle is still pale.
                compositingStrategy = CompositingStrategy.ModulateAlpha
            }
            .cssShadow(shape, 8.dp, 24.dp, Color.Black.copy(alpha = 0.36f))
            .background(LightboxInk.copy(alpha = 0.78f), shape)
            .handleLine(back)
            .testTag("video_skip_mark")
            .padding(
                start = if (back) sidePadding(14.dp * VS, start = true) else 18.dp * VS,
                end = if (back) 18.dp * VS else sidePadding(14.dp * VS, start = false),
                top = 11.dp * VS,
                bottom = 11.dp * VS,
            ),
        horizontalArrangement = Arrangement.spacedBy(7.dp * VS),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back) ArielIconImage(ArielIcon.REWIND, Color(0xFFEED082), 20.dp * VS)
        VideoText(
            text = "${if (back) "-" else "+"}${seconds}초",
            size = 16f * VS,
            weight = FontWeight.ExtraBold,
            modifier = Modifier.graphicsLayer {
                scaleX = bounce.value
                scaleY = bounce.value
            },
        )
        if (!back) ArielIconImage(ArielIcon.FAST_FORWARD, Color(0xFFEED082), 20.dp * VS)
    }
}

@Composable
private fun BoxScope.GestureMarks(mark: GestureMark, controller: VideoPlaybackController) {
    when (mark) {
        is GestureMark.Skip -> {
            val back = mark.zone == VideoTapZone.LEFT
            // A new handle for each side, so that a change of direction slides in again.
            key(back) {
                SkipHandle(back, mark.seconds, Modifier.align(if (back) Alignment.CenterStart else Alignment.CenterEnd))
            }
        }
        is GestureMark.Seek -> SeekCard(mark, controller)
        is GestureMark.Brightness -> LevelGauge(
            icon = ArielIcon.SUN,
            level = mark.level,
            tag = "video_brightness_level",
            modifier = Modifier
                .align(Alignment.CenterStart)
                .padding(start = 34.dp * VS),
        )
        is GestureMark.Volume -> LevelGauge(
            icon = if (mark.level == 0f) ArielIcon.VOLUME_OFF else ArielIcon.VOLUME,
            level = mark.level,
            tag = "video_volume_level",
            modifier = Modifier
                .align(Alignment.CenterEnd)
                .padding(end = 34.dp * VS),
        )
    }
}

/** Design `.vid-seek-card`. */
@Composable
private fun BoxScope.SeekCard(mark: GestureMark.Seek, controller: VideoPlaybackController) {
    val shape = RoundedCornerShape(20.dp * VS)
    Column(
        modifier = Modifier
            .align(Alignment.Center)
            .width(196.dp * VS)
            .background(LightboxInk.copy(alpha = 0.8f), shape)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.6f), shape)
            .padding(start = 18.dp * VS, end = 18.dp * VS, top = 13.dp * VS, bottom = 15.dp * VS)
            .testTag("video_seek_card"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp * VS),
    ) {
        VideoText(
            text = formatSeekDelta(mark.fromMs, mark.toMs),
            size = 22f * VS,
            weight = FontWeight.ExtraBold,
            color = Color(0xFFEED082),
            modifier = Modifier.testTag("video_seek_delta"),
        )
        val duration = controller.durationMs
        VideoText(
            "${formatVideoClock(mark.toMs)} / ${formatVideoClock(duration)}",
            12f * VS,
            FontWeight.SemiBold,
        )
        Box(
            Modifier
                .fillMaxWidth()
                .height(4.dp * VS)
                .drawBehind { drawVideoRail(0f, size.height, if (duration > 0L) mark.toMs.toFloat() / duration else 0f) },
        )
    }
}

/** Design `.vid-level`. */
@Composable
private fun LevelGauge(icon: ArielIcon, level: Float, tag: String, modifier: Modifier) {
    Column(
        modifier = modifier
            .size(48.dp * VS, 186.dp * VS)
            .background(LightboxInk.copy(alpha = 0.76f), PillShape)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.5f), PillShape)
            .padding(top = 14.dp * VS, bottom = 13.dp * VS)
            .testTag(tag),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(9.dp * VS),
    ) {
        ArielIconImage(icon, ArielColors.OnRoyal, 19.dp * VS)
        Box(
            Modifier
                .weight(1f)
                .width(6.dp * VS)
                .clip(PillShape)
                .drawBehind {
                    drawRect(ArielColors.OnRoyal.copy(alpha = 0.24f))
                    val filled = size.height * level
                    if (filled > 0f) {
                        val top = size.height - filled
                        drawRoundRect(
                            brush = LevelFill,
                            topLeft = Offset(0f, top),
                            size = Size(size.width, filled),
                            cornerRadius = CornerRadius(size.width / 2f),
                        )
                    }
                },
        )
        VideoText("${(level * 100f).roundToInt()}%", 11.5f * VS, FontWeight.Bold)
    }
}
