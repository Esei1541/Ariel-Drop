@file:androidx.annotation.OptIn(UnstableApi::class)

package com.arieldrop.app.ui.components

import android.content.Context
import android.net.Uri
import android.view.TextureView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.model.VideoQualityOptionDto
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoMediaSources
import com.arieldrop.app.core.video.VideoNetworkMonitor
import com.arieldrop.app.core.video.VideoNetworkType
import com.arieldrop.app.core.video.VideoPlaybackChoice
import com.arieldrop.app.core.video.chooseVideoPlayback
import com.arieldrop.app.core.video.isHls
import kotlinx.coroutines.delay
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private const val UPGRADE_POLL_MS = 2_500L
private const val MANIFEST_RETRY_MS = 1_000L

/** Tries for the first manifest before the uploaded file is played without one. */
private const val MANIFEST_TRIES = 2

/** Failed polls in a row after which the better quality is given up. */
private const val MAX_FAILED_POLLS = 5
private const val POSITION_REFRESH_MS = 250L
private const val DEFAULT_ASPECT_RATIO = 16f / 9f

/** A video in the lightbox: a file of the server, or one picked on this device. */
internal data class LightboxVideo(
    val key: String,
    val name: String,
    val manifestPath: String?,
    /** Path of the uploaded file on the server, or the content URI of a picked one. */
    val sourceUrl: String,
    val isLocal: Boolean,
    val durationSec: Double?,
    /** Known before the video is loaded, but only for files of the server. */
    val portraitRatio: Float? = null,
)

/** Width by height of a picture that is taller than wide, and null for every other one. */
internal fun portraitRatioOf(width: Int?, height: Int?): Float? =
    if (width != null && height != null && width in 1 until height) width.toFloat() / height else null

/** Proportions for a video that is not loaded yet. A picked file only has its [poster] to tell them. */
internal fun LightboxVideo.ratioBeforeLoading(poster: ImageBitmap?): Float =
    portraitRatio ?: poster?.let { portraitRatioOf(it.width, it.height) } ?: DEFAULT_ASPECT_RATIO

internal fun FileDto.toLightboxVideo() = LightboxVideo(
    key = id,
    name = originalName,
    manifestPath = videoManifestUrl,
    sourceUrl = videoStreamUrl ?: downloadUrl,
    isLocal = false,
    durationSec = durationSec,
    portraitRatio = portraitRatioOf(width, height),
)

internal fun UploadFileDraft.toLightboxVideo() = LightboxVideo(
    key = uriString,
    name = displayName,
    manifestPath = null,
    sourceUrl = uriString,
    isLocal = true,
    durationSec = LocalVideoDurations.get(uriString),
)

/** What videos need from the app around the lightbox. */
internal class VideoPlaybackHost(
    val serverUrl: String = "",
    /** Signs the requests to the server. Without it only picked files can be played. */
    val signedClient: Call.Factory? = null,
    val loadManifest: suspend (path: String, preferQuality: String?) -> VideoManifestDto? = { _, _ -> null },
    val defaultQuality: (VideoNetworkType) -> StreamQualityPreference = { it.defaultQuality },
    val openQualitySettings: (() -> Unit)? = null,
)

internal val LocalVideoPlaybackHost = staticCompositionLocalOf { VideoPlaybackHost() }

internal enum class VideoMenu { QUALITY, RATE }

/**
 * Playback of one video. The lightbox and the full screen show the same instance, so switching
 * between them keeps everything. The player itself is only created once something is to be played.
 */
@Stable
internal class VideoPlaybackController(
    context: Context,
    val video: LightboxVideo,
    host: VideoPlaybackHost,
    network: VideoNetworkType,
) {
    private val appContext = context.applicationContext
    private val signedClient = host.signedClient
    private val sources by lazy { VideoMediaSources(appContext, signedClient) }
    private var player by mutableStateOf<ExoPlayer?>(null)
    private var texture: TextureView? = null
    private var needsFrame = false
    private var released = false

    var host by mutableStateOf(host)
    var network by mutableStateOf(network)
    var poster by mutableStateOf<ImageBitmap?>(null)

    var pickedQuality by mutableStateOf<StreamQualityPreference?>(null)
        private set
    var manifest by mutableStateOf<VideoManifestDto?>(null)
        private set
    private var choice by mutableStateOf<VideoPlaybackChoice?>(null)

    /** False once this device has turned out to be unable to play the uploaded file. */
    var isOriginalPlayable by mutableStateOf(true)
        private set

    /** True once an HLS stream failed and playback fell back to the uploaded file. */
    var isHlsFallbackToOriginal by mutableStateOf(false)
        private set

    /** What the play button shows. The picture may still be loading. */
    var wantsPlay by mutableStateOf(false)
        private set
    private var isBuffering by mutableStateOf(false)
    private var hasEnded = false
    var hasFailed by mutableStateOf(false)
        private set
    var hasFirstFrame by mutableStateOf(false)
        private set
    var isMuted by mutableStateOf(false)
        private set
    var speed by mutableFloatStateOf(1f)
        private set
    private var loadedRatio by mutableStateOf<Float?>(null)

    val aspectRatio: Float get() = loadedRatio ?: video.ratioBeforeLoading(poster)
    val isPortrait: Boolean get() = aspectRatio < 1f
    var positionMs by mutableLongStateOf(0L)
        private set
    var bufferedMs by mutableLongStateOf(0L)
        private set
    private var playerDurationMs by mutableLongStateOf(0L)

    /** Position under the finger while the user looks for a scene. */
    var scrubMs by mutableStateOf<Long?>(null)

    var isFullscreen by mutableStateOf(false)
        private set
    var isLocked by mutableStateOf(false)
        private set
    var openMenu by mutableStateOf<VideoMenu?>(null)

    val isPrepared: Boolean get() = player != null
    val isWaiting: Boolean get() = wantsPlay && !hasFailed && (player == null || isBuffering)
    val shownPositionMs: Long get() = scrubMs ?: positionMs
    val durationMs: Long
        get() = playerDurationMs.takeIf { it > 0L }
            ?: videoDurationMs(manifest?.durationSec ?: video.durationSec ?: LocalVideoDurations.get(video.key))
            ?: 0L

    /** The choice of the user, or the default of the network in use. */
    val wantedQuality: StreamQualityPreference get() = pickedQuality ?: host.defaultQuality(network)

    private val uploadedFile = VideoQualityOptionDto(
        id = StreamQualityPreference.ORIGINAL.id,
        label = StreamQualityPreference.ORIGINAL.label,
        mode = "direct",
        url = video.sourceUrl,
    )
    val qualities: List<VideoQualityOptionDto>
        get() = manifest?.qualities?.takeIf { it.isNotEmpty() } ?: listOf(uploadedFile)

    /** What plays right now, which can be a lower quality than the shown one. */
    val playingQualityId: String? get() = choice?.option?.id

    /** Id and name of the quality the user has, or gets as soon as it is encoded. */
    val shownQualityId: String get() = choice?.target?.id ?: wantedQuality.id
    val shownQualityLabel: String get() = choice?.target?.label ?: wantedQuality.label

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            isBuffering = playbackState == Player.STATE_BUFFERING
            if (playbackState == Player.STATE_ENDED) {
                syncPosition()
                hasEnded = true
                pause()
            }
        }

        // Another app can take the sound away, or the headphones are pulled out.
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            wantsPlay = playWhenReady
        }

        override fun onVideoSizeChanged(videoSize: VideoSize) {
            if (videoSize.width > 0 && videoSize.height > 0) {
                loadedRatio = videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height
            }
        }

        override fun onRenderedFirstFrame() {
            hasFirstFrame = true
        }

        override fun onTracksChanged(tracks: Tracks) {
            // The player would go on with the sound alone.
            if (tracks.containsType(C.TRACK_TYPE_VIDEO) && !tracks.isTypeSupported(C.TRACK_TYPE_VIDEO)) {
                onUnplayable()
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val isTransport = error.errorCode in
                PlaybackException.ERROR_CODE_IO_UNSPECIFIED until PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
            when {
                choice?.option?.isHls == true -> onHlsFailed()
                isTransport -> fail()
                else -> onUnplayable()
            }
        }
    }

    /**
     * Finds the source for [wanted]. While the server still encodes it, a lower quality plays and the
     * server is asked again until the wanted one is ready.
     */
    suspend fun followQuality(wanted: StreamQualityPreference) {
        val path = video.manifestPath
        if (video.isLocal || path == null) {
            show(VideoPlaybackChoice(uploadedFile))
            return
        }
        if (isHlsFallbackToOriginal && isOriginalPlayable) {
            val original = manifest?.qualities?.firstOrNull { !it.isHls } ?: uploadedFile
            show(VideoPlaybackChoice(original))
            return
        }
        var failures = 0
        var waitMs = 0L
        var preferQuality = wanted.id.takeIf { wanted != StreamQualityPreference.ORIGINAL }
        while (true) {
            manifest?.let { known ->
                val next = chooseVideoPlayback(known, wanted, isOriginalPlayable) ?: VideoPlaybackChoice(uploadedFile)
                show(next)
                val upgradeId = next.upgradeTo?.id ?: return
                preferQuality = upgradeId
            }
            delay(waitMs)
            val loaded = host.loadManifest(path, preferQuality)
            if (loaded != null) {
                manifest = loaded
                failures = 0
                waitMs = UPGRADE_POLL_MS
                continue
            }
            failures++
            if (manifest == null) {
                if (failures >= MANIFEST_TRIES) {
                    show(VideoPlaybackChoice(uploadedFile))
                    return
                }
                waitMs = MANIFEST_RETRY_MS
            } else {
                if (failures >= MAX_FAILED_POLLS) return
                waitMs = UPGRADE_POLL_MS
            }
        }
    }

    /** Changes the source under the running playback, which keeps its position, speed and state. */
    private fun show(next: VideoPlaybackChoice) {
        val changed = choice?.option?.url != next.option.url
        choice = next
        if (!changed || released) return
        val running = player
        if (running == null) {
            if (wantsPlay || needsFrame) preparePlayer()
            return
        }
        hasFailed = false
        setSource(running, next.option, running.currentPosition)
    }

    private fun setSource(target: ExoPlayer, option: VideoQualityOptionDto, startMs: Long) {
        val uri = uriOf(option)
        if (uri == null) {
            fail()
            return
        }
        target.setMediaSource(sources.create(uri, option.isHls), startMs)
        target.prepare()
    }

    private fun uriOf(option: VideoQualityOptionDto): Uri? = if (video.isLocal) {
        Uri.parse(option.url)
    } else {
        host.serverUrl.toHttpUrlOrNull()?.resolve(option.url)?.let { Uri.parse(it.toString()) }
    }

    private fun preparePlayer() {
        val option = choice?.option ?: return
        if (player != null || released) return
        val created = ExoPlayer.Builder(appContext, sources.progressive)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            .build()
        created.playWhenReady = wantsPlay
        created.volume = if (isMuted) 0f else 1f
        created.setPlaybackSpeed(speed)
        created.addListener(listener)
        texture?.let(created::setVideoTextureView)
        player = created
        setSource(created, option, positionMs)
    }

    fun play() {
        if (released) return
        if (!video.isLocal && signedClient == null) {
            fail()
            return
        }
        wantsPlay = true
        val retry = hasFailed
        hasFailed = false
        if (hasEnded) seekTo(0L)
        val running = player
        if (running == null) {
            preparePlayer()
            return
        }
        if (retry) {
            isHlsFallbackToOriginal = false
            running.prepare()
        }
        running.play()
    }

    fun pause() {
        wantsPlay = false
        player?.pause()
    }

    fun togglePlay() = if (wantsPlay) pause() else play()

    fun seekTo(targetMs: Long) {
        val target = clampVideoPosition(targetMs, durationMs)
        hasEnded = false
        positionMs = target
        player?.seekTo(target)
    }

    fun skip(seconds: Int) = seekTo(positionMs + seconds * 1000L)

    /** Lets go of the seek bar or the picture. */
    fun endScrub(commit: Boolean) {
        val target = scrubMs
        scrubMs = null
        if (commit && target != null) seekTo(target)
    }

    fun changeMuted(muted: Boolean) {
        isMuted = muted
        player?.volume = if (muted) 0f else 1f
    }

    fun changeSpeed(value: Float) {
        speed = value
        player?.setPlaybackSpeed(value)
        openMenu = null
    }

    fun pickQuality(id: String) {
        val quality = StreamQualityPreference.fromId(id) ?: return
        if (quality == StreamQualityPreference.ORIGINAL) isOriginalPlayable = true
        isHlsFallbackToOriginal = false
        pickedQuality = quality
        openMenu = null
    }

    fun toggleMenu(menu: VideoMenu) {
        openMenu = if (openMenu == menu) null else menu
    }

    fun enterFullscreen() {
        openMenu = null
        isFullscreen = true
        needsFrame = true
        if (video.isLocal || signedClient != null) preparePlayer()
    }

    fun exitFullscreen() {
        openMenu = null
        scrubMs = null
        isLocked = false
        isFullscreen = false
    }

    fun changeLocked(locked: Boolean) {
        openMenu = null
        isLocked = locked
    }

    /** Takes a back press for an open menu or the full screen. False when the lightbox may close. */
    fun handleBack(): Boolean {
        when {
            isLocked -> Unit
            openMenu != null -> openMenu = null
            isFullscreen -> exitFullscreen()
            else -> return false
        }
        return true
    }

    fun attach(view: TextureView) {
        texture = view
        player?.setVideoTextureView(view)
    }

    fun detach(view: TextureView) {
        if (texture === view) texture = null
        player?.clearVideoTextureView(view)
    }

    fun syncPosition() {
        val running = player ?: return
        if (running.playbackState == Player.STATE_IDLE) return
        positionMs = running.currentPosition
        bufferedMs = running.bufferedPosition
        running.duration.takeIf { it != C.TIME_UNSET }?.let { playerDurationMs = it }
    }

    fun release() {
        released = true
        wantsPlay = false
        texture = null
        player?.release()
        player = null
    }

    /** The uploaded file gives way to an encoded quality, if there is one. */
    private fun onUnplayable() {
        val canFallBack = isOriginalPlayable &&
            !isHlsFallbackToOriginal &&
            choice?.option?.isHls == false &&
            manifest?.qualities?.any { it.isHls } == true
        if (canFallBack) isOriginalPlayable = false else fail()
    }

    /** An HLS stream that fails falls back to the uploaded file if this device can play it. */
    internal fun onHlsFailed() {
        if (isOriginalPlayable && choice?.option?.isHls == true) {
            isHlsFallbackToOriginal = true
            val original = manifest?.qualities?.firstOrNull { !it.isHls } ?: uploadedFile
            show(VideoPlaybackChoice(original))
        } else {
            fail()
        }
    }

    private fun fail() {
        pause()
        hasFailed = true
    }
}

/** Plays [video] as long as it stays in the composition. */
@Composable
internal fun rememberVideoPlayback(video: LightboxVideo): VideoPlaybackController {
    val context = LocalContext.current
    val host = LocalVideoPlaybackHost.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val monitor = remember(context) { VideoNetworkMonitor(context) }
    val controller = remember(video.key, host.serverUrl, host.signedClient) {
        VideoPlaybackController(context, video, host, monitor.current())
    }
    SideEffect { controller.host = host }
    DisposableEffect(controller) { onDispose { controller.release() } }
    DisposableEffect(controller, monitor) {
        val stop = monitor.observe { controller.network = it }
        onDispose { stop() }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { controller.pause() }
    LaunchedEffect(controller, controller.wantedQuality, controller.isOriginalPlayable, controller.isHlsFallbackToOriginal) {
        val wanted = controller.wantedQuality
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { controller.followQuality(wanted) }
    }
    LaunchedEffect(controller, controller.isPrepared) {
        while (controller.isPrepared) {
            controller.syncPosition()
            delay(POSITION_REFRESH_MS)
        }
    }
    return controller
}
