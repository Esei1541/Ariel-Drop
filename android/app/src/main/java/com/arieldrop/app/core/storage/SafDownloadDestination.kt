package com.arieldrop.app.core.storage

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.model.SavedFileResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.coroutineContext

/**
 * API 26~28에서 외부 저장소 권한이 거부됐을 때 SAF(CreateDocument / OpenDocumentTree)로 저장한다.
 */
class SafDownloadDestination internal constructor(
    context: Context,
    private val targetUri: Uri,
    private val isTree: Boolean,
    private val treeDocumentCreator: (ContentResolver, Uri, String, String) -> Uri?,
    private val documentDeleter: (ContentResolver, Uri) -> Unit,
    private val outputStreamOpener: (ContentResolver, Uri) -> OutputStream?,
) : DownloadDestination {

    constructor(context: Context, targetUri: Uri, isTree: Boolean) : this(
        context = context,
        targetUri = targetUri,
        isTree = isTree,
        treeDocumentCreator = { resolver, treeUri, mimeType, fileName ->
            val parentDocUri = DocumentsContract.buildDocumentUriUsingTree(
                treeUri,
                DocumentsContract.getTreeDocumentId(treeUri),
            )
            DocumentsContract.createDocument(resolver, parentDocUri, mimeType, fileName)
        },
        documentDeleter = { resolver, docUri ->
            try {
                DocumentsContract.deleteDocument(resolver, docUri)
            } catch (_: Exception) {
            }
        },
        outputStreamOpener = { resolver, docUri -> resolver.openOutputStream(docUri, "wt") },
    )

    private val resolver: ContentResolver = (context.applicationContext ?: context).contentResolver
    @Volatile
    private var savedSuccessfully = false

    override suspend fun saveStream(
        suggestedFileName: String,
        mimeType: String,
        contentLength: Long,
        source: InputStream,
        onProgress: (Long) -> Unit,
    ): SavedFileResult = withContext(Dispatchers.IO) {
        val safeName = DownloadFilenameHelper.sanitizeDownloadFilename(suggestedFileName)
        val resolvedMime = mimeType.ifBlank { "application/octet-stream" }
        val context = coroutineContext
        context.ensureActive()

        val outputUri = if (isTree) {
            treeDocumentCreator(resolver, targetUri, resolvedMime, safeName)
                ?: throw IOException("선택한 폴더에 파일을 만들 수 없습니다: $safeName")
        } else {
            targetUri
        }

        try {
            val output = outputStreamOpener(resolver, outputUri)
                ?: throw IOException("선택한 저장 위치를 열 수 없습니다: $safeName")
            output.use { copyStream(source, it, contentLength, context, onProgress) }
            context.ensureActive()
            savedSuccessfully = true
        } catch (failure: Throwable) {
            documentDeleter(resolver, outputUri)
            throw failure
        }

        SavedFileResult(safeName, safeName)
    }

    override fun cleanupOnFailure() {
        if (!isTree && !savedSuccessfully) {
            documentDeleter(resolver, targetUri)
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
        const val BUFFER_SIZE = 64 * 1024
    }
}
