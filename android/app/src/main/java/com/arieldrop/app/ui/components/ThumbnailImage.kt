package com.arieldrop.app.ui.components

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.theme.ArielColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale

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

private fun extensionLabel(fileName: String): String {
    val extension = fileName.substringAfterLast('.', "")
    return if (extension.isNotEmpty() && extension.length <= 4 && extension.all { it.isLetterOrDigit() }) {
        extension.uppercase(Locale.ROOT)
    } else {
        "FILE"
    }
}

@Composable
fun ThumbnailImage(
    file: FileDto,
    loadBytes: suspend (String) -> ByteArray?,
    modifier: Modifier = Modifier,
) {
    val image by produceState<ImageBitmap?>(initialValue = null, file.id, file.sha256, file.hasThumbnail) {
        value = null
        if (!file.hasThumbnail) return@produceState
        val key = ThumbnailByteCache.key(file)
        val bytes = ThumbnailByteCache.get(key)
            ?: loadBytes(file.id)?.also { ThumbnailByteCache.put(key, it) }
            ?: return@produceState
        val decoded = withContext(Dispatchers.Default) {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }
        if (decoded == null) ThumbnailByteCache.remove(key)
        value = decoded
    }

    val shape = RoundedCornerShape(10.dp)
    val frame = modifier
        .size(44.dp)
        .clip(shape)
        .background(ArielColors.PearlMiddle)
    val bitmap = image
    if (bitmap != null) {
        Image(
            bitmap = bitmap,
            contentDescription = file.originalName,
            contentScale = ContentScale.Crop,
            modifier = frame,
        )
    } else {
        FileTypeIcon(fileName = file.originalName, modifier = frame)
    }
}

@Composable
fun FileTypeIcon(
    fileName: String,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier.drawBehind {
            val left = size.width * 0.19f
            val right = size.width * 0.81f
            val top = size.height * 0.10f
            val bottom = size.height * 0.90f
            val fold = size.width * 0.20f
            val page = Path().apply {
                moveTo(left, top)
                lineTo(right - fold, top)
                lineTo(right, top + fold)
                lineTo(right, bottom)
                lineTo(left, bottom)
                close()
            }
            drawPath(page, ArielColors.CardSurface)
            val stroke = Stroke(width = 1.2.dp.toPx())
            drawPath(page, ArielColors.GoldLine, style = stroke)
            drawLine(
                ArielColors.GoldLine,
                Offset(right - fold, top),
                Offset(right - fold, top + fold),
                strokeWidth = stroke.width,
            )
            drawLine(
                ArielColors.GoldLine,
                Offset(right - fold, top + fold),
                Offset(right, top + fold),
                strokeWidth = stroke.width,
            )
        },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = extensionLabel(fileName),
            color = ArielColors.RoyalEnd,
            fontSize = 8.sp,
            lineHeight = 9.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
        )
    }
}
