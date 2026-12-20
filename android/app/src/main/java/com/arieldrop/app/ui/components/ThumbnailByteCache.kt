package com.arieldrop.app.ui.components

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.arieldrop.app.core.model.FileDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

object ThumbnailByteCache {
    private val cache = object : LruCache<String, ByteArray>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size
    }

    // File ids are only unique per server, and the hash changes if content does.
    fun key(file: FileDto): String = "${file.id}:${file.sha256}"

    fun get(key: String): ByteArray? = cache.get(key)

    fun put(key: String, bytes: ByteArray) {
        cache.put(key, bytes)
    }

    fun remove(key: String) {
        cache.remove(key)
    }
}

/** Decodes the cached thumbnail of [file], fetching it once when the cache misses. */
internal suspend fun loadCachedThumbnail(
    file: FileDto,
    loadBytes: suspend (String) -> ByteArray?,
): ImageBitmap? {
    if (!file.hasThumbnail) return null
    val key = ThumbnailByteCache.key(file)
    val bytes = ThumbnailByteCache.get(key)
        ?: loadBytes(file.id)?.also { ThumbnailByteCache.put(key, it) }
        ?: return null
    val decoded = withContext(Dispatchers.Default) {
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    }
    if (decoded == null) ThumbnailByteCache.remove(key)
    return decoded
}
