@file:androidx.annotation.OptIn(UnstableApi::class)

package com.arieldrop.app.core.video

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpUtil
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import okhttp3.Call
import java.io.EOFException

/**
 * Media sources for the videos of the server and for files picked on this device. The factories are
 * created here one by one: the default one of the player looks them up by class name, which R8 breaks.
 */
class VideoMediaSources(context: Context, signedClient: Call.Factory?) {
    private val dataSources: DataSource.Factory = if (signedClient == null) {
        DefaultDataSource.Factory(context)
    } else {
        DefaultDataSource.Factory(context, ChunkedRangeDataSource.Factory(OkHttpDataSource.Factory(signedClient)))
    }

    val progressive = ProgressiveMediaSource.Factory(dataSources)
    private val hls = HlsMediaSource.Factory(dataSources)

    fun create(uri: Uri, isHls: Boolean): MediaSource {
        val item = MediaItem.fromUri(uri)
        return if (isHls) hls.createMediaSource(item) else progressive.createMediaSource(item)
    }
}

/**
 * The server answers an open range request with one chunk only. The player would take its end for the
 * end of the video, so this source reports the whole length and asks for the next chunk by itself.
 */
internal class ChunkedRangeDataSource(private val upstream: DataSource) : DataSource {
    class Factory(private val upstream: DataSource.Factory) : DataSource.Factory {
        override fun createDataSource(): DataSource = ChunkedRangeDataSource(upstream.createDataSource())
    }

    private var spec: DataSpec? = null
    private var delivered = 0L
    private var remaining = C.LENGTH_UNSET.toLong()

    override fun open(dataSpec: DataSpec): Long {
        spec = dataSpec
        delivered = 0L
        val opened = upstream.open(dataSpec)
        val total = documentSize()
        remaining = when {
            dataSpec.length != C.LENGTH_UNSET.toLong() && total != C.LENGTH_UNSET.toLong() ->
                minOf(dataSpec.length, maxOf(0L, total - dataSpec.position))
            dataSpec.length != C.LENGTH_UNSET.toLong() -> dataSpec.length
            total != C.LENGTH_UNSET.toLong() -> maxOf(0L, total - dataSpec.position)
            else -> opened
        }
        return remaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (remaining == 0L) return C.RESULT_END_OF_INPUT
        val knowsLength = remaining != C.LENGTH_UNSET.toLong()
        val wanted = if (knowsLength) minOf(length.toLong(), remaining).toInt() else length
        var read = upstream.read(buffer, offset, wanted)
        if (read == C.RESULT_END_OF_INPUT) {
            if (!knowsLength) return read
            upstream.close()
            upstream.open(checkNotNull(spec).subrange(delivered))
            read = upstream.read(buffer, offset, wanted)
            if (read == C.RESULT_END_OF_INPUT) throw EOFException("Video stream ended $remaining bytes early")
        }
        delivered += read
        if (knowsLength) remaining -= read
        return read
    }

    private fun documentSize(): Long = HttpUtil.getDocumentSize(
        upstream.responseHeaders.entries.firstOrNull { it.key.equals("Content-Range", ignoreCase = true) }
            ?.value?.firstOrNull(),
    )

    override fun addTransferListener(transferListener: TransferListener) = upstream.addTransferListener(transferListener)
    override fun getUri(): Uri? = upstream.uri
    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders
    override fun close() = upstream.close()
}
