package com.arieldrop.app.core.video

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.model.VideoQualityOptionDto

/** Streaming quality a user can choose. [id] is the name the server knows, [height] is null for the uploaded file. */
enum class StreamQualityPreference(val id: String, val label: String, val height: Int?) {
    ORIGINAL("original", "원본", null),
    P1080("1080p", "1080p", 1080),
    P720("720p", "720p", 720),
    P480("480p", "480p", 480),
    P360("360p", "360p", 360),
    ;

    companion object {
        fun fromId(id: String?): StreamQualityPreference? = entries.firstOrNull { it.id == id }
    }
}

enum class VideoNetworkType(val label: String, val defaultQuality: StreamQualityPreference) {
    WIFI("Wi-Fi", StreamQualityPreference.ORIGINAL),
    CELLULAR("셀룰러", StreamQualityPreference.P720),
}

/** Cellular networks count as cellular unless Wi-Fi or Ethernet is also active. */
internal fun videoNetworkTypeOf(capabilities: NetworkCapabilities?): VideoNetworkType =
    if (capabilities != null &&
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
        !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    ) {
        VideoNetworkType.CELLULAR
    } else {
        VideoNetworkType.WIFI
    }

/** Tells the type of the network in use, now and whenever it changes. */
class VideoNetworkMonitor(context: Context) {
    private val connectivity =
        context.applicationContext.getSystemService(ConnectivityManager::class.java)

    fun current(): VideoNetworkType = videoNetworkTypeOf(
        runCatching { connectivity?.getNetworkCapabilities(connectivity.activeNetwork) }.getOrNull(),
    )

    /** Calls [onChange] on the main thread until the returned function is called. */
    fun observe(onChange: (VideoNetworkType) -> Unit): () -> Unit {
        val manager = connectivity ?: return {}
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                onChange(videoNetworkTypeOf(networkCapabilities))
            }
        }
        val registered = runCatching {
            manager.registerDefaultNetworkCallback(callback, Handler(Looper.getMainLooper()))
        }.isSuccess
        return { if (registered) runCatching { manager.unregisterNetworkCallback(callback) } }
    }
}

/** What to play now, and the better quality to switch to once the server has encoded it. */
internal data class VideoPlaybackChoice(
    val option: VideoQualityOptionDto,
    val upgradeTo: VideoQualityOptionDto? = null,
) {
    /** The quality the user gets in the end. */
    val target: VideoQualityOptionDto get() = upgradeTo ?: option
}

internal val VideoQualityOptionDto.isHls: Boolean get() = mode == "hls"
internal val VideoQualityOptionDto.isReady: Boolean get() = status == "ready"

private val VideoQualityOptionDto.lines: Int
    get() = StreamQualityPreference.fromId(id)?.height ?: height ?: 0

/** Encoded qualities, best first. */
private fun VideoManifestDto.encodedQualities(): List<VideoQualityOptionDto> =
    qualities.filter { it.isHls }.sortedByDescending { it.lines }

/**
 * Picks the option for [wanted], or the closest one below it that the video has. While that one is
 * still being encoded, a lower one that is ready plays in its place. Without one, the wanted quality
 * plays right away and the server encodes it while it is watched.
 *
 * Null when the manifest lists nothing to play. [originalPlayable] is false once the device has
 * failed to play the uploaded file, which then gives way to the best encoded quality.
 */
internal fun chooseVideoPlayback(
    manifest: VideoManifestDto,
    wanted: StreamQualityPreference,
    originalPlayable: Boolean = true,
): VideoPlaybackChoice? {
    val original = manifest.qualities.firstOrNull { !it.isHls }
    val encoded = manifest.encodedQualities()
    val limit = wanted.height
    val target = when {
        limit != null -> encoded.firstOrNull { it.lines <= limit }
        original == null || !originalPlayable -> encoded.firstOrNull()
        else -> null
    } ?: original?.takeIf { originalPlayable } ?: encoded.firstOrNull() ?: return null

    if (!target.isHls || target.isReady) return VideoPlaybackChoice(target)
    val lower = encoded.firstOrNull { it.isReady && it.lines < target.lines }
    return if (lower == null) VideoPlaybackChoice(target) else VideoPlaybackChoice(lower, upgradeTo = target)
}
