package com.arieldrop.app.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.util.LruCache
import androidx.annotation.RequiresApi
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.arieldrop.app.core.model.FileDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import kotlin.math.max
import kotlin.math.roundToInt

private const val PREVIEW_MEMORY_CACHE_BYTES = 24 * 1024 * 1024
private const val PREVIEW_DISK_CACHE_BYTES = 48L * 1024L * 1024L
private const val PREVIEW_CACHE_DIR_NAME = "ariel_preview_cache"

object PreviewByteCache {
    private val memory = object : LruCache<String, ByteArray>(PREVIEW_MEMORY_CACHE_BYTES) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size
    }

    fun key(file: FileDto): String = "${file.id}:${file.sha256}"

    fun getMemory(key: String): ByteArray? = memory.get(key)

    suspend fun get(cacheDir: File?, key: String): ByteArray? {
        memory.get(key)?.let { return it }
        if (cacheDir == null) return null
        return withContext(Dispatchers.IO) {
            runCatching {
                val target = diskFile(cacheDir, key)
                if (!target.isFile) return@runCatching null
                val bytes = target.readBytes()
                if (bytes.isEmpty()) return@runCatching null
                target.setLastModified(System.currentTimeMillis())
                memory.put(key, bytes)
                bytes
            }.getOrNull()
        }
    }

    suspend fun put(cacheDir: File?, key: String, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        memory.put(key, bytes)
        if (cacheDir == null) return
        withContext(Dispatchers.IO) {
            runCatching {
                val dir = File(cacheDir, PREVIEW_CACHE_DIR_NAME)
                if (!dir.exists() && !dir.mkdirs() && !dir.isDirectory) return@runCatching
                val target = diskFile(cacheDir, key)
                val tmp = File(dir, "${target.name}.${System.nanoTime()}.tmp")
                try {
                    tmp.writeBytes(bytes)
                    if (!tmp.renameTo(target)) {
                        tmp.copyTo(target, overwrite = true)
                        tmp.delete()
                    }
                    target.setLastModified(System.currentTimeMillis())
                } catch (_: Throwable) {
                    tmp.delete()
                }
                trimDiskCache(dir)
            }
        }
    }

    suspend fun remove(cacheDir: File?, key: String) {
        memory.remove(key)
        if (cacheDir != null) {
            withContext(Dispatchers.IO) {
                runCatching { diskFile(cacheDir, key).delete() }
            }
        }
    }

    internal fun clear(cacheDir: File? = null) {
        memory.evictAll()
        if (cacheDir != null) {
            runCatching {
                File(cacheDir, PREVIEW_CACHE_DIR_NAME).listFiles()?.forEach { it.delete() }
            }
        }
    }

    private fun diskFile(cacheDir: File, key: String): File {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(key.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        return File(File(cacheDir, PREVIEW_CACHE_DIR_NAME), "$digest.bin")
    }

    private fun trimDiskCache(dir: File) {
        val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".bin") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= PREVIEW_DISK_CACHE_BYTES) return
        for (file in files.sortedBy { it.lastModified() }) {
            if (total <= PREVIEW_DISK_CACHE_BYTES) break
            val length = file.length()
            if (file.delete()) {
                total -= length
            }
        }
    }
}

internal sealed interface LightboxMedia {
    data class Static(val bitmap: ImageBitmap) : LightboxMedia
    data class Animated(val drawable: Drawable) : LightboxMedia
}

internal sealed interface LightboxLoadState {
    data object Loading : LightboxLoadState
    data class Placeholder(val bitmap: ImageBitmap) : LightboxLoadState
    data class Ready(val media: LightboxMedia) : LightboxLoadState
    data object Unavailable : LightboxLoadState
}

internal fun isPotentiallyAnimatedImage(bytes: ByteArray): Boolean {
    if (bytes.size >= 6 &&
        bytes[0] == 'G'.code.toByte() &&
        bytes[1] == 'I'.code.toByte() &&
        bytes[2] == 'F'.code.toByte() &&
        bytes[3] == '8'.code.toByte() &&
        (bytes[4] == '7'.code.toByte() || bytes[4] == '9'.code.toByte()) &&
        bytes[5] == 'a'.code.toByte()
    ) {
        return true
    }
    if (bytes.size >= 12 &&
        bytes[0] == 'R'.code.toByte() &&
        bytes[1] == 'I'.code.toByte() &&
        bytes[2] == 'F'.code.toByte() &&
        bytes[3] == 'F'.code.toByte() &&
        bytes[8] == 'W'.code.toByte() &&
        bytes[9] == 'E'.code.toByte() &&
        bytes[10] == 'B'.code.toByte() &&
        bytes[11] == 'P'.code.toByte()
    ) {
        return true
    }
    return false
}

internal fun decodeSampledImageBitmap(bytes: ByteArray, maxDimension: Int = 2048): ImageBitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sampleSize = 1
    while (bounds.outWidth / sampleSize > maxDimension || bounds.outHeight / sampleSize > maxDimension) {
        sampleSize *= 2
    }
    val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOptions)?.asImageBitmap()
}

@RequiresApi(Build.VERSION_CODES.P)
private object Api28ImageDecoderHelper {
    fun decode(bytes: ByteArray, maxDimension: Int): LightboxMedia? {
        val decoded = runCatching {
            val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
            ImageDecoder.decodeDrawable(source) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val width = info.size.width
                val height = info.size.height
                val largest = max(width, height)
                if (largest > maxDimension && width > 0 && height > 0) {
                    val scale = maxDimension.toFloat() / largest.toFloat()
                    decoder.setTargetSize(
                        (width * scale).roundToInt().coerceAtLeast(1),
                        (height * scale).roundToInt().coerceAtLeast(1),
                    )
                }
            }
        }.getOrNull()

        return when {
            decoded is AnimatedImageDrawable -> LightboxMedia.Animated(decoded)
            decoded is BitmapDrawable && decoded.bitmap != null -> {
                LightboxMedia.Static(decoded.bitmap.asImageBitmap())
            }
            else -> null
        }
    }

    fun decodeUriBitmap(context: Context, uri: Uri, maxDimension: Int): ImageBitmap? {
        return runCatching {
            val source = ImageDecoder.createSource(context.contentResolver, uri)
            ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val width = info.size.width
                val height = info.size.height
                val largest = max(width, height)
                if (largest > maxDimension && width > 0 && height > 0) {
                    val scale = maxDimension.toFloat() / largest.toFloat()
                    decoder.setTargetSize(
                        (width * scale).roundToInt().coerceAtLeast(1),
                        (height * scale).roundToInt().coerceAtLeast(1),
                    )
                }
            }.asImageBitmap()
        }.getOrNull()
    }

    fun decodeUriMedia(context: Context, uri: Uri, maxDimension: Int): LightboxMedia? {
        val decoded = runCatching {
            val source = ImageDecoder.createSource(context.contentResolver, uri)
            ImageDecoder.decodeDrawable(source) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val width = info.size.width
                val height = info.size.height
                val largest = max(width, height)
                if (largest > maxDimension && width > 0 && height > 0) {
                    val scale = maxDimension.toFloat() / largest.toFloat()
                    decoder.setTargetSize(
                        (width * scale).roundToInt().coerceAtLeast(1),
                        (height * scale).roundToInt().coerceAtLeast(1),
                    )
                }
            }
        }.getOrNull()

        return when {
            decoded is AnimatedImageDrawable -> LightboxMedia.Animated(decoded)
            decoded is BitmapDrawable && decoded.bitmap != null -> {
                LightboxMedia.Static(decoded.bitmap.asImageBitmap())
            }
            else -> null
        }
    }
}

private const val LOCAL_THUMB_CACHE_BYTES = 16 * 1024 * 1024

object LocalDraftThumbnailCache {
    private val cache = object : LruCache<String, ImageBitmap>(LOCAL_THUMB_CACHE_BYTES) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            val bytes = value.width.toLong() * value.height.toLong() * 4L
            return bytes.coerceIn(1L, Int.MAX_VALUE.toLong()).toInt()
        }
    }

    fun get(uriString: String): ImageBitmap? = cache.get(uriString)

    fun put(uriString: String, bitmap: ImageBitmap) {
        cache.put(uriString, bitmap)
    }

    internal fun clear() {
        cache.evictAll()
    }
}

/** Lengths of picked videos in seconds. Cards that read one here follow as soon as it is known. */
internal object LocalVideoDurations {
    private val seconds = mutableStateMapOf<String, Double>()

    fun get(uriString: String): Double? = seconds[uriString]

    fun put(uriString: String, durationSec: Double) {
        seconds[uriString] = durationSec
    }
}

/** Where the picture of a card is taken from: the very first frame is often black. */
private const val VIDEO_THUMB_TIME_US = 1_000_000L

private fun Bitmap.scaledDownTo(maxDimension: Int): Bitmap {
    val largest = max(width, height)
    if (largest <= maxDimension) return this
    val scale = maxDimension.toFloat() / largest.toFloat()
    return Bitmap.createScaledBitmap(
        this,
        (width * scale).roundToInt().coerceAtLeast(1),
        (height * scale).roundToInt().coerceAtLeast(1),
        true,
    )
}

/** A frame of a picked video. Null when the device cannot read the file. */
private fun decodeVideoFrame(context: Context, uri: Uri, maxDimension: Int): ImageBitmap? {
    val retriever = MediaMetadataRetriever()
    return try {
        retriever.setDataSource(context, uri)
        fun number(key: Int): Long? = retriever.extractMetadata(key)?.toLongOrNull()?.takeIf { it > 0L }
        number(MediaMetadataRetriever.METADATA_KEY_DURATION)
            ?.let { LocalVideoDurations.put(uri.toString(), it / 1000.0) }
        val largest = max(
            number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH) ?: 0L,
            number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT) ?: 0L,
        )
        val sync = MediaMetadataRetriever.OPTION_CLOSEST_SYNC
        val frame = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 && largest > maxDimension) {
            retriever.getScaledFrameAtTime(VIDEO_THUMB_TIME_US, sync, maxDimension, maxDimension)
        } else {
            retriever.getFrameAtTime(VIDEO_THUMB_TIME_US, sync)
        }
        (frame ?: retriever.frameAtTime)?.scaledDownTo(maxDimension)?.asImageBitmap()
    } catch (_: Exception) {
        null
    } finally {
        runCatching { retriever.release() }
    }
}

internal fun decodeSampledUriBitmapLegacy(context: Context, uri: Uri, maxDimension: Int): ImageBitmap? {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    val boundsRead = runCatching {
        resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, bounds)
            true
        } ?: false
    }.getOrDefault(false)
    if (!boundsRead || bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sampleSize = 1
    while (bounds.outWidth / sampleSize > maxDimension || bounds.outHeight / sampleSize > maxDimension) {
        sampleSize *= 2
    }
    val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    return runCatching {
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, decodeOptions)?.asImageBitmap() }
    }.getOrNull()
}

internal suspend fun loadLocalDraftThumbnail(
    context: Context,
    uriString: String,
    maxDimension: Int = 384,
    isVideo: Boolean = false,
): ImageBitmap? {
    LocalDraftThumbnailCache.get(uriString)?.let { return it }
    val decoded = withContext(Dispatchers.IO) {
        val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return@withContext null
        if (isVideo) {
            decodeVideoFrame(context, uri, maxDimension)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            Api28ImageDecoderHelper.decodeUriBitmap(context, uri, maxDimension)
                ?: decodeSampledUriBitmapLegacy(context, uri, maxDimension)
        } else {
            decodeSampledUriBitmapLegacy(context, uri, maxDimension)
        }
    }
    if (decoded != null) {
        LocalDraftThumbnailCache.put(uriString, decoded)
    }
    return decoded
}

internal suspend fun loadLocalDraftMedia(
    context: Context,
    uriString: String,
    maxDimension: Int = 2048,
): LightboxMedia? = withContext(Dispatchers.IO) {
    val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return@withContext null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Api28ImageDecoderHelper.decodeUriMedia(context, uri, maxDimension)
            ?: decodeSampledUriBitmapLegacy(context, uri, maxDimension)?.let { LightboxMedia.Static(it) }
    } else {
        decodeSampledUriBitmapLegacy(context, uri, maxDimension)?.let { LightboxMedia.Static(it) }
    }
}

internal fun decodeLightboxMedia(bytes: ByteArray, maxDimension: Int = 2048): LightboxMedia? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && isPotentiallyAnimatedImage(bytes)) {
        Api28ImageDecoderHelper.decode(bytes, maxDimension)?.let { return it }
    }
    return decodeSampledImageBitmap(bytes, maxDimension)?.let { LightboxMedia.Static(it) }
}
