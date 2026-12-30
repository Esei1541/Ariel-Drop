package com.arieldrop.app.core.direct

import android.net.Uri
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.SavedFileRef
import com.arieldrop.app.core.network.snsErrorMessage
import com.arieldrop.app.core.sns.SnsService
import com.arieldrop.app.core.sns.SnsUrlParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID

sealed interface SnsSaveResult {
    data class Saved(
        val serviceLabel: String,
        val count: Int,
        val location: String,
        val firstFile: SavedFileRef? = null,
        val folderTreeUri: Uri? = null,
    ) : SnsSaveResult

    data class Failed(
        val message: String,
        /** Another attempt can succeed and saves nothing twice. */
        val retryable: Boolean,
        /** The user can fix it on the settings screen. */
        val needsSettings: Boolean = false,
    ) : SnsSaveResult
}

/** Saves the media of one post on the device: extract, download and check everything, then save. */
class SnsMediaSaveExecutor(
    private val backendClient: ArielBackendClient,
    private val cacheRootDir: File,
    private val saver: DirectFileSaver,
) {
    suspend fun execute(
        serverUrl: String,
        deviceId: String,
        url: String,
        onProgress: suspend (serviceLabel: String, number: Int, total: Int) -> Unit = { _, _, _ -> },
    ): SnsSaveResult {
        var serviceLabel = SnsUrlParser.parse(url)?.service?.label ?: "SNS"
        val tempDir = File(cacheRootDir, "sns_save/${UUID.randomUUID()}")
        var jobId: String? = null
        var total = 0
        var saved = 0
        var firstFile: SavedFileRef? = null
        var isSaving = false
        return try {
            val job = backendClient.extractSnsMedia(serverUrl, deviceId, url)
            jobId = job.jobId
            SnsService.of(job.provider)?.let { serviceLabel = it.label }
            val files = job.files.sortedBy { it.sortOrder }
            if (files.isEmpty()) {
                return SnsSaveResult.Failed("게시물에 이미지나 영상이 없어요", retryable = false)
            }
            total = files.size
            if (!tempDir.mkdirs() && !tempDir.isDirectory) throw IOException("임시 폴더를 만들 수 없습니다")
            val downloads = files.mapIndexed { index, file ->
                currentCoroutineContext().ensureActive()
                onProgress(serviceLabel, index + 1, total)
                val target = File(tempDir, "$index.tmp")
                backendClient.downloadSnsStagedFile(serverUrl, deviceId, job.jobId, file.id, target, file.sha256)
                file to target
            }
            // Nothing is saved before everything has arrived, so that a retry does not save a file twice.
            isSaving = true
            for ((file, cached) in downloads) {
                currentCoroutineContext().ensureActive()
                val result = saver.saveFile(file.originalName, file.mimeType, cached)
                if (saved == 0) firstFile = result.savedFile
                cached.delete()
                saved++
            }
            SnsSaveResult.Saved(serviceLabel, saved, saver.locationDescription, firstFile, saver.folderTreeUri)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            when {
                isSaving -> SnsSaveResult.Failed(
                    message = if (saved > 0) {
                        "$serviceLabel 미디어 ${total}개 중 ${saved}개만 저장했어요"
                    } else {
                        "저장 폴더에 파일을 저장하지 못했어요"
                    },
                    retryable = false,
                    needsSettings = saved == 0,
                )
                e is ArielApiException -> SnsSaveResult.Failed(
                    message = snsErrorMessage(e.code, serviceLabel) ?: e.message,
                    retryable = e.isTemporary(),
                    needsSettings = e.code == "SNS_AUTH_REQUIRED" || e.code == "SNS_AUTH_EXPIRED",
                )
                e is IOException -> SnsSaveResult.Failed("네트워크 오류로 저장하지 못했어요", retryable = true)
                else -> SnsSaveResult.Failed("미디어를 저장하지 못했어요", retryable = false)
            }
        } finally {
            withContext(NonCancellable) {
                jobId?.let {
                    try {
                        backendClient.deleteSnsJob(serverUrl, deviceId, it)
                    } catch (_: Exception) {
                        // The server removes what is left once it expires.
                    }
                }
                tempDir.deleteRecursively()
            }
        }
    }

    private fun ArielApiException.isTemporary(): Boolean = when (code) {
        "SNS_UPSTREAM_ERROR", "SNS_EXTRACT_TIMEOUT", "SNS_RATE_LIMITED", "SNS_STAGING_FULL",
        "SNS_EXTRACT_CANCELLED", "SNS_JOB_NOT_FOUND",
        -> true
        // The other SNS codes say that the same link fails again.
        else -> !code.startsWith("SNS_") && statusCode in setOf(408, 429, 500, 502, 503, 504)
    }
}
