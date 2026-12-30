package com.arieldrop.app.core.storage

import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.model.SavedFileRef
import com.arieldrop.app.core.model.SavedFileResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.coroutineContext

class MediaStoreDownloadDestination internal constructor(
    context: Context,
    private val sdkInt: Int,
    private val legacyDirectoryProvider: () -> File,
    private val outputStreamOpener: (ContentResolver, Uri) -> OutputStream?,
) : DownloadDestination {

    constructor(context: Context) : this(
        context = context,
        sdkInt = Build.VERSION.SDK_INT,
        legacyDirectoryProvider = {
            @Suppress("DEPRECATION")
            File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER_NAME)
        },
        outputStreamOpener = { resolver, uri -> resolver.openOutputStream(uri, "w") },
    )

    private val appContext: Context = context.applicationContext ?: context

    @SuppressLint("NewApi")
    override suspend fun saveStream(
        suggestedFileName: String,
        mimeType: String,
        contentLength: Long,
        source: InputStream,
        onProgress: (Long) -> Unit,
    ): SavedFileResult = withContext(Dispatchers.IO) {
        val fileName = DownloadFilenameHelper.sanitizeDownloadFilename(suggestedFileName)
        val resolvedMimeType = mimeType.ifBlank { "application/octet-stream" }
        if (sdkInt >= Build.VERSION_CODES.Q) {
            saveToMediaStore(fileName, resolvedMimeType, contentLength, source, onProgress)
        } else {
            saveToLegacyDirectory(fileName, resolvedMimeType, contentLength, source, onProgress)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private suspend fun saveToMediaStore(
        fileName: String,
        mimeType: String,
        contentLength: Long,
        source: InputStream,
        onProgress: (Long) -> Unit,
    ): SavedFileResult {
        val resolver = appContext.contentResolver
        val context = coroutineContext
        context.ensureActive()

        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER_NAME)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("다운로드 항목을 만들 수 없습니다: $fileName")

        try {
            val output = outputStreamOpener(resolver, uri)
                ?: throw IOException("다운로드 파일을 열 수 없습니다: $fileName")
            output.use { copyStream(source, it, contentLength, context, onProgress) }
            context.ensureActive()

            val publish = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            if (resolver.update(uri, publish, null, null) <= 0) {
                throw IOException("다운로드 파일을 완료 처리할 수 없습니다: $fileName")
            }
        } catch (failure: Throwable) {
            try {
                resolver.delete(uri, null, null)
            } catch (cleanupFailure: Exception) {
                failure.addSuppressed(cleanupFailure)
            }
            throw failure
        }

        // MediaStore가 이름 충돌을 피해 이름을 바꿀 수 있으므로 최종 이름을 다시 읽는다.
        val finalName = queryDisplayName(resolver, uri) ?: fileName
        return SavedFileResult(
            fileName = finalName,
            locationLabel = "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER_NAME/$finalName",
            savedFile = SavedFileRef(uri, openableMimeType(finalName, mimeType)),
        )
    }

    private fun queryDisplayName(resolver: ContentResolver, uri: Uri): String? = try {
        resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0)?.takeIf { it.isNotEmpty() } else null
        }
    } catch (_: RuntimeException) {
        // 파일은 이미 저장되었으므로 이름 조회 실패를 저장 실패로 만들지 않는다.
        null
    }

    private suspend fun saveToLegacyDirectory(
        fileName: String,
        mimeType: String,
        contentLength: Long,
        source: InputStream,
        onProgress: (Long) -> Unit,
    ): SavedFileResult {
        val context = coroutineContext
        context.ensureActive()

        val directory = legacyDirectoryProvider()
        if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
            throw IOException("다운로드 폴더를 만들 수 없습니다: ${directory.path}")
        }

        val target = reserveUniqueFile(directory, fileName)
        try {
            target.outputStream().use { copyStream(source, it, contentLength, context, onProgress) }
            context.ensureActive()
        } catch (failure: Throwable) {
            if (!target.delete() && target.exists()) {
                failure.addSuppressed(IOException("미완료 파일을 삭제하지 못했습니다: ${target.path}"))
            }
            throw failure
        }

        MediaScannerConnection.scanFile(appContext, arrayOf(target.absolutePath), arrayOf(mimeType), null)
        // A file that cannot be shared is still saved, it just cannot be opened from a notification.
        val shareUri = runCatching {
            FileProvider.getUriForFile(appContext, "${appContext.packageName}.fileprovider", target)
        }.getOrNull()
        return SavedFileResult(
            fileName = target.name,
            locationLabel = "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER_NAME/${target.name}",
            savedFile = shareUri?.let { SavedFileRef(it, openableMimeType(target.name, mimeType)) },
        )
    }

    private fun reserveUniqueFile(directory: File, fileName: String): File {
        while (true) {
            val name = DownloadFilenameHelper.deduplicateFilename(fileName) { File(directory, it).exists() }
            val candidate = File(directory, name)
            // createNewFile은 원자적이므로 동시에 같은 이름을 고른 다른 저장과 충돌하지 않는다.
            if (candidate.createNewFile()) return candidate
        }
    }

    private fun copyStream(
        source: InputStream,
        output: OutputStream,
        contentLength: Long,
        context: CoroutineContext,
        onProgress: (Long) -> Unit,
    ) {
        val buffer = ByteArray(BUFFER_SIZE)
        var total = 0L
        while (true) {
            context.ensureActive()
            val read = source.read(buffer)
            if (read < 0) break
            if (read == 0) continue
            output.write(buffer, 0, read)
            total += read
            onProgress(total)
        }
        output.flush()
        if (contentLength >= 0L && total != contentLength) {
            throw IOException("받은 파일 크기가 일치하지 않습니다 ($total / $contentLength)")
        }
    }

    private companion object {
        const val FOLDER_NAME = "ArielDrop"
        const val BUFFER_SIZE = 64 * 1024
    }
}
