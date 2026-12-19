package com.arieldrop.app.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.Animatable
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.util.LruCache
import android.widget.ImageView
import androidx.annotation.RequiresApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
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

private sealed interface LightboxLoadState {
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
): ImageBitmap? {
    LocalDraftThumbnailCache.get(uriString)?.let { return it }
    val decoded = withContext(Dispatchers.IO) {
        val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return@withContext null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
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

private val LightboxTopScrim = Brush.verticalGradient(
    0f to Color(0xCC0D0A10),
    1f to Color.Transparent,
)

private val LightboxBottomScrim = Brush.verticalGradient(
    0f to Color.Transparent,
    1f to Color(0xD90D0A10),
)

@Composable
fun ImageLightboxDialog(
    files: List<FileDto>,
    initialIndex: Int,
    downloadEnabled: Boolean,
    loadPreview: suspend (FileDto) -> ByteArray?,
    loadThumbnail: suspend (String) -> ByteArray?,
    onDownload: ((FileDto) -> Unit)?,
    onDismiss: () -> Unit,
) {
    if (files.isEmpty()) return

    val context = LocalContext.current
    val cacheDir = remember(context) { context.cacheDir }
    val dialogScope = rememberCoroutineScope()
    val safeInitial = initialIndex.coerceIn(0, files.lastIndex)
    val pagerState = rememberPagerState(initialPage = safeInitial) { files.size }
    val inFlight = remember(files) { mutableMapOf<String, Deferred<ByteArray?>>() }

    suspend fun getOrFetchPreview(file: FileDto): ByteArray? {
        val key = PreviewByteCache.key(file)
        PreviewByteCache.get(cacheDir, key)?.let { return it }

        val target = synchronized(inFlight) {
            inFlight[key] ?: run {
                lateinit var created: Deferred<ByteArray?>
                created = dialogScope.async(start = CoroutineStart.LAZY) {
                    try {
                        loadPreview(file)?.also { bytes ->
                            PreviewByteCache.put(cacheDir, key, bytes)
                        }
                    } finally {
                        synchronized(inFlight) {
                            if (inFlight[key] === created) {
                                inFlight.remove(key)
                            }
                        }
                    }
                }
                inFlight[key] = created
                created
            }
        }
        return target.await()
    }

    LaunchedEffect(pagerState.currentPage, files) {
        if (files.size <= 1) return@LaunchedEffect
        val neighbors = listOf(pagerState.currentPage - 1, pagerState.currentPage + 1)
            .filter { it in files.indices }
        for (neighborIndex in neighbors) {
            val neighbor = files[neighborIndex]
            launch {
                runCatching { getOrFetchPreview(neighbor) }
            }
        }
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, files.lastIndex)
    val currentFile = files[currentIndex]

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        val backdropInteraction = remember { MutableInteractionSource() }
        Box(
            modifier = Modifier
                .testTag("lightbox_dialog")
                .fillMaxSize()
                .background(Color(0xEB130F17))
                .clickable(
                    interactionSource = backdropInteraction,
                    indication = null,
                    onClick = onDismiss,
                )
                .safeDrawingPadding(),
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LightboxTopScrim)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .padding(start = 18.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = currentFile.originalName,
                        color = Color(0xFFFFFDF9),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("lightbox_filename"),
                    )
                    Spacer(Modifier.width(8.dp))
                    ArielFramelessIconButton(
                        contentDescription = "닫기",
                        onClick = onDismiss,
                        touchSize = 40.dp,
                        modifier = Modifier.testTag("lightbox_close_button"),
                    ) {
                        ArielCloseIcon(color = Color(0xFFFFFDF9))
                    }
                }

                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (files.size > 1) {
                        ArielFramelessIconButton(
                            contentDescription = "이전 이미지",
                            onClick = {
                                val target = (pagerState.currentPage - 1 + files.size) % files.size
                                dialogScope.launch { pagerState.animateScrollToPage(target) }
                            },
                            touchSize = 40.dp,
                            modifier = Modifier.testTag("lightbox_prev_button"),
                        ) {
                            ArielChevronLeftIcon(color = Color(0xF5FFFDF9))
                        }
                    }

                    HorizontalPager(
                        state = pagerState,
                        userScrollEnabled = files.size > 1,
                        beyondViewportPageCount = 1,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .padding(horizontal = 4.dp)
                            .testTag("lightbox_pager"),
                    ) { page ->
                        val pageFile = files[page]
                        LightboxPage(
                            file = pageFile,
                            page = page,
                            isCurrentPage = page == currentIndex,
                            cacheDir = cacheDir,
                            fetchPreview = ::getOrFetchPreview,
                            loadThumbnail = loadThumbnail,
                        )
                    }

                    if (files.size > 1) {
                        ArielFramelessIconButton(
                            contentDescription = "다음 이미지",
                            onClick = {
                                val target = (pagerState.currentPage + 1) % files.size
                                dialogScope.launch { pagerState.animateScrollToPage(target) }
                            },
                            touchSize = 40.dp,
                            modifier = Modifier.testTag("lightbox_next_button"),
                        ) {
                            ArielChevronRightIcon(color = Color(0xF5FFFDF9))
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LightboxBottomScrim)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (currentFile.width != null && currentFile.height != null) {
                            Text(
                                text = "${currentFile.width} x ${currentFile.height}",
                                color = Color(0xCCF6F0E4),
                                fontSize = 12.sp,
                                maxLines = 1,
                                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            )
                        }
                        Text(
                            text = formatBytes(currentFile.size),
                            color = Color(0xCCF6F0E4),
                            fontSize = 12.sp,
                            maxLines = 1,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        )
                        Text(
                            text = "${currentIndex + 1} / ${files.size}",
                            color = Color(0xFFF3DEAE),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            modifier = Modifier.testTag("lightbox_counter"),
                        )
                    }

                    if (onDownload != null) {
                        ArielButton(
                            text = "다운로드",
                            onClick = { onDownload(currentFile) },
                            style = ArielButtonStyle.ROYAL,
                            enabled = downloadEnabled,
                            leadingIcon = {
                                ArielDownloadIcon(
                                    color = ArielColors.RoyalText,
                                    modifier = Modifier.testTag("lightbox_download_icon"),
                                )
                            },
                            modifier = Modifier.testTag("lightbox_save_button"),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LightboxPage(
    file: FileDto,
    page: Int,
    isCurrentPage: Boolean,
    cacheDir: File?,
    fetchPreview: suspend (FileDto) -> ByteArray?,
    loadThumbnail: suspend (String) -> ByteArray?,
) {
    val loadState by produceState<LightboxLoadState>(
        initialValue = LightboxLoadState.Loading,
        file.id,
        file.sha256,
    ) {
        val previewKey = PreviewByteCache.key(file)
        val cachedPreviewBytes = PreviewByteCache.getMemory(previewKey)
        if (cachedPreviewBytes != null) {
            val media = withContext(Dispatchers.Default) { decodeLightboxMedia(cachedPreviewBytes) }
            if (media != null) {
                value = LightboxLoadState.Ready(media)
                return@produceState
            }
            PreviewByteCache.remove(cacheDir, previewKey)
        }

        // Instant cached thumbnail placeholder so the user sees the image at 0ms while preview loads.
        val thumbKey = ThumbnailByteCache.key(file)
        val cachedThumbBytes = ThumbnailByteCache.get(thumbKey)
        val placeholderBitmap = cachedThumbBytes?.let { bytes ->
            withContext(Dispatchers.Default) { decodeSampledImageBitmap(bytes) }
        }
        value = if (placeholderBitmap != null) {
            LightboxLoadState.Placeholder(placeholderBitmap)
        } else {
            LightboxLoadState.Loading
        }

        val previewBytes = runCatching { fetchPreview(file) }.getOrNull()
        val previewMedia = previewBytes?.let { bytes ->
            withContext(Dispatchers.Default) { decodeLightboxMedia(bytes) }
        }
        if (previewMedia != null) {
            value = LightboxLoadState.Ready(previewMedia)
            return@produceState
        }
        if (previewBytes != null) {
            PreviewByteCache.remove(cacheDir, previewKey)
        }

        if (placeholderBitmap != null) {
            value = LightboxLoadState.Ready(LightboxMedia.Static(placeholderBitmap))
            return@produceState
        }

        if (file.hasThumbnail) {
            val thumbBytes = runCatching { loadThumbnail(file.id) }.getOrNull()
                ?.also { ThumbnailByteCache.put(thumbKey, it) }
            val thumbBitmap = thumbBytes?.let { bytes ->
                withContext(Dispatchers.Default) { decodeSampledImageBitmap(bytes) }
            }
            if (thumbBitmap != null) {
                value = LightboxLoadState.Ready(LightboxMedia.Static(thumbBitmap))
                return@produceState
            }
        }

        value = LightboxLoadState.Unavailable
    }

    LightboxMediaStage(
        loadState = loadState,
        contentDescription = file.originalName,
        page = page,
        isCurrentPage = isCurrentPage,
    )
}

@Composable
internal fun UploadDraftLightboxDialog(
    drafts: List<UploadFileDraft>,
    initialIndex: Int,
    removeEnabled: Boolean,
    onRemove: ((UploadFileDraft) -> Unit)?,
    onDismiss: () -> Unit,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    loadMedia: suspend (UploadFileDraft) -> LightboxMedia?,
) {
    if (drafts.isEmpty()) return

    val dialogScope = rememberCoroutineScope()
    val safeInitial = initialIndex.coerceIn(0, drafts.lastIndex)
    val pagerState = rememberPagerState(initialPage = safeInitial) { drafts.size }

    LaunchedEffect(drafts.size) {
        if (pagerState.currentPage > drafts.lastIndex) {
            pagerState.scrollToPage(drafts.lastIndex)
        }
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, drafts.lastIndex)
    val currentDraft = drafts[currentIndex]

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        val backdropInteraction = remember { MutableInteractionSource() }
        Box(
            modifier = Modifier
                .testTag("upload_lightbox_dialog")
                .fillMaxSize()
                .background(Color(0xEB130F17))
                .clickable(
                    interactionSource = backdropInteraction,
                    indication = null,
                    onClick = onDismiss,
                )
                .safeDrawingPadding(),
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LightboxTopScrim)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .padding(start = 18.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = currentDraft.displayName,
                        color = Color(0xFFFFFDF9),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("lightbox_filename"),
                    )
                    Spacer(Modifier.width(8.dp))
                    ArielFramelessIconButton(
                        contentDescription = "닫기",
                        onClick = onDismiss,
                        touchSize = 40.dp,
                        modifier = Modifier.testTag("lightbox_close_button"),
                    ) {
                        ArielCloseIcon(color = Color(0xFFFFFDF9))
                    }
                }

                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (drafts.size > 1) {
                        ArielFramelessIconButton(
                            contentDescription = "이전 이미지",
                            onClick = {
                                val target = (pagerState.currentPage - 1 + drafts.size) % drafts.size
                                dialogScope.launch { pagerState.animateScrollToPage(target) }
                            },
                            touchSize = 40.dp,
                            modifier = Modifier.testTag("lightbox_prev_button"),
                        ) {
                            ArielChevronLeftIcon(color = Color(0xF5FFFDF9))
                        }
                    }

                    HorizontalPager(
                        state = pagerState,
                        key = { index -> drafts.getOrNull(index)?.uriString ?: "removed_$index" },
                        userScrollEnabled = drafts.size > 1,
                        beyondViewportPageCount = 1,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .padding(horizontal = 4.dp)
                            .testTag("lightbox_pager"),
                    ) { page ->
                        val draft = drafts.getOrNull(page) ?: return@HorizontalPager
                        val loadState by produceState<LightboxLoadState>(
                            initialValue = LightboxLoadState.Loading,
                            draft.uriString,
                        ) {
                            val cachedThumb = LocalDraftThumbnailCache.get(draft.uriString)
                            if (cachedThumb != null) {
                                value = LightboxLoadState.Placeholder(cachedThumb)
                            }
                            val media = runCatching { loadMedia(draft) }.getOrNull()
                            if (media != null) {
                                value = LightboxLoadState.Ready(media)
                                return@produceState
                            }
                            val fallbackThumb = cachedThumb ?: runCatching { loadThumbnail(draft) }.getOrNull()
                            value = if (fallbackThumb != null) {
                                LightboxLoadState.Ready(LightboxMedia.Static(fallbackThumb))
                            } else {
                                LightboxLoadState.Unavailable
                            }
                        }
                        LightboxMediaStage(
                            loadState = loadState,
                            contentDescription = draft.displayName,
                            page = page,
                            isCurrentPage = page == currentIndex,
                        )
                    }

                    if (drafts.size > 1) {
                        ArielFramelessIconButton(
                            contentDescription = "다음 이미지",
                            onClick = {
                                val target = (pagerState.currentPage + 1) % drafts.size
                                dialogScope.launch { pagerState.animateScrollToPage(target) }
                            },
                            touchSize = 40.dp,
                            modifier = Modifier.testTag("lightbox_next_button"),
                        ) {
                            ArielChevronRightIcon(color = Color(0xF5FFFDF9))
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LightboxBottomScrim)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (currentDraft.sizeBytes >= 0L) {
                            Text(
                                text = formatBytes(currentDraft.sizeBytes),
                                color = Color(0xCCF6F0E4),
                                fontSize = 12.sp,
                                maxLines = 1,
                                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            )
                        }
                        Text(
                            text = "${currentIndex + 1} / ${drafts.size}",
                            color = Color(0xFFF3DEAE),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            modifier = Modifier.testTag("lightbox_counter"),
                        )
                    }

                    if (onRemove != null) {
                        ArielButton(
                            text = "목록에서 제거",
                            onClick = { onRemove(currentDraft) },
                            style = ArielButtonStyle.ROSE_SOLID,
                            enabled = removeEnabled,
                            modifier = Modifier.testTag("upload_lightbox_remove_button"),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LightboxMediaStage(
    loadState: LightboxLoadState,
    contentDescription: String,
    page: Int,
    isCurrentPage: Boolean,
) {
    val imageTag = if (isCurrentPage) "lightbox_image" else "lightbox_image_page_$page"
    val loadingTag = if (isCurrentPage) "lightbox_loading" else "lightbox_loading_page_$page"
    val unavailableTag = if (isCurrentPage) "lightbox_unavailable" else "lightbox_unavailable_page_$page"

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center,
    ) {
        when (val state = loadState) {
            LightboxLoadState.Loading -> {
                Text(
                    text = "불러오는 중",
                    color = Color(0xFFFFFDF9),
                    fontSize = 14.sp,
                    modifier = Modifier.testTag(loadingTag),
                )
            }
            is LightboxLoadState.Placeholder -> {
                Image(
                    bitmap = state.bitmap,
                    contentDescription = contentDescription,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .testTag(imageTag),
                )
            }
            is LightboxLoadState.Ready -> {
                when (val media = state.media) {
                    is LightboxMedia.Static -> {
                        Image(
                            bitmap = media.bitmap,
                            contentDescription = contentDescription,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null,
                                    onClick = {},
                                )
                                .testTag(imageTag),
                        )
                    }
                    is LightboxMedia.Animated -> {
                        val animatable = media.drawable as? Animatable
                        DisposableEffect(media.drawable, isCurrentPage) {
                            if (isCurrentPage) {
                                animatable?.start()
                            } else {
                                animatable?.stop()
                            }
                            onDispose {
                                animatable?.stop()
                            }
                        }
                        AndroidView(
                            factory = { ctx ->
                                ImageView(ctx).apply {
                                    scaleType = ImageView.ScaleType.FIT_CENTER
                                    adjustViewBounds = false
                                    this.contentDescription = contentDescription
                                    setImageDrawable(media.drawable)
                                    if (isCurrentPage) {
                                        animatable?.start()
                                    }
                                }
                            },
                            update = { imageView ->
                                imageView.contentDescription = contentDescription
                                if (imageView.drawable !== media.drawable) {
                                    imageView.setImageDrawable(media.drawable)
                                }
                                if (isCurrentPage) {
                                    animatable?.start()
                                } else {
                                    animatable?.stop()
                                }
                            },
                            modifier = Modifier
                                .fillMaxSize()
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null,
                                    onClick = {},
                                )
                                .testTag(imageTag),
                        )
                    }
                }
            }
            LightboxLoadState.Unavailable -> {
                Box(
                    modifier = Modifier
                        .innerCard(cornerRadius = 16)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        )
                        .padding(horizontal = 24.dp, vertical = 20.dp)
                        .testTag(unavailableTag),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "미리 볼 수 없는 이미지입니다.",
                        color = ArielColors.TextSecondary,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}
