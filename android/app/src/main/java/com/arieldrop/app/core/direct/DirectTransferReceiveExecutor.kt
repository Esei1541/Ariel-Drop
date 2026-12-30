package com.arieldrop.app.core.direct

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.SavedFileRef
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SavedLocation
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.VerifiedFileHash
import com.arieldrop.app.core.storage.DownloadFilenameHelper
import com.arieldrop.app.core.storage.openableMimeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

interface DirectFileSaver {
    val locationDescription: String

    /** The picked folder the files go to. Null for `Download/ArielDrop`. */
    val folderTreeUri: Uri? get() = null

    suspend fun saveFile(
        suggestedFileName: String,
        mimeType: String,
        sourceFile: File,
    ): SavedFileResult
}

object DirectTransferSafHelper {
    fun hasValidPersistedTreePermission(context: Context, treeUriString: String?): Boolean {
        if (treeUriString.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(treeUriString) }.getOrNull() ?: return false
        val hasPersisted = runCatching {
            context.contentResolver.persistedUriPermissions.any { perm ->
                perm.uri == uri && perm.isReadPermission && perm.isWritePermission
            }
        }.getOrDefault(false)
        if (!hasPersisted) return false
        val treeDoc = runCatching { DocumentFile.fromTreeUri(context, uri) }.getOrNull() ?: return false
        return treeDoc.exists() && treeDoc.isDirectory && treeDoc.canWrite()
    }

    fun resolveFolderLabel(context: Context, treeUri: Uri): String {
        val docName = runCatching { DocumentFile.fromTreeUri(context, treeUri)?.name }
            .getOrNull()
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
        val docId = runCatching { DocumentsContract.getTreeDocumentId(treeUri) }
            .getOrNull()
            ?.substringAfter(':', "")
            ?.trim('/')
            ?.takeIf { it.isNotEmpty() }
        return docId ?: docName ?: "선택된 폴더"
    }
}

class SafFolderDirectFileSaver(
    context: Context,
    private val treeUri: Uri,
    override val locationDescription: String = "지정 폴더",
) : DirectFileSaver {
    private val appContext = context.applicationContext ?: context

    override val folderTreeUri: Uri get() = treeUri

    override suspend fun saveFile(
        suggestedFileName: String,
        mimeType: String,
        sourceFile: File,
    ): SavedFileResult = withContext(Dispatchers.IO) {
        val tree = DocumentFile.fromTreeUri(appContext, treeUri)
            ?.takeIf { it.exists() && it.isDirectory && it.canWrite() }
            ?: throw IOException("지정된 저장 폴더에 접근할 수 없습니다")

        val safeName = DownloadFilenameHelper.sanitizeDownloadFilename(suggestedFileName)
        val uniqueName = DownloadFilenameHelper.deduplicateFilename(safeName) { candidate ->
            tree.findFile(candidate) != null
        }
        val resolvedMime = mimeType.ifBlank { "application/octet-stream" }
        val created = tree.createFile(resolvedMime, uniqueName)
            ?: throw IOException("저장 폴더에 파일을 생성할 수 없습니다: $uniqueName")

        try {
            val output = appContext.contentResolver.openOutputStream(created.uri, "wt")
                ?: throw IOException("저장 파일을 열 수 없습니다: $uniqueName")
            output.use { out ->
                sourceFile.inputStream().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val read = input.read(buffer)
                        if (read < 0) break
                        if (read == 0) continue
                        out.write(buffer, 0, read)
                    }
                    out.flush()
                }
            }
            val savedName = created.name ?: uniqueName
            SavedFileResult(
                fileName = savedName,
                locationLabel = locationDescription,
                savedFile = SavedFileRef(created.uri, openableMimeType(savedName, resolvedMime)),
            )
        } catch (failure: Throwable) {
            runCatching { created.delete() }
            throw failure
        }
    }
}

class MediaStoreDirectFileSaver(
    private val destination: DownloadDestination,
    override val locationDescription: String = "Download/ArielDrop",
) : DirectFileSaver {
    override suspend fun saveFile(
        suggestedFileName: String,
        mimeType: String,
        sourceFile: File,
    ): SavedFileResult {
        return sourceFile.inputStream().use { input ->
            destination.saveStream(
                suggestedFileName = suggestedFileName,
                mimeType = mimeType,
                contentLength = sourceFile.length(),
                source = input,
                onProgress = {},
            )
        }
    }
}

sealed interface DirectTransferReceiveResult {
    data class Completed(
        val transferId: String,
        val senderName: String,
        val fileCount: Int,
        val savedNames: List<String>,
        val alreadyCompleted: Boolean = false,
        val firstFile: SavedFileRef? = null,
        val folderTreeUri: Uri? = null,
    ) : DirectTransferReceiveResult

    data class AlreadyFinished(
        val transferId: String,
        val status: DirectTransferStatus,
    ) : DirectTransferReceiveResult

    data class FolderPermissionRequired(
        val transferId: String,
        val senderName: String,
        val fileCount: Int,
        val totalSize: Long,
    ) : DirectTransferReceiveResult

    data class RetryableFailure(
        val reason: String,
        val cause: Throwable? = null,
    ) : DirectTransferReceiveResult

    data class PermanentFailure(
        val reason: String,
        val cause: Throwable? = null,
    ) : DirectTransferReceiveResult
}

class DirectTransferReceiveExecutor(
    private val backendClient: ArielBackendClient,
    private val preferencesStore: DevicePreferencesStore,
    private val cacheRootDir: File,
    private val resolveFileSaver: (isAutoReceive: Boolean) -> DirectFileSaver?,
) {
    suspend fun execute(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        isAutoReceive: Boolean,
        fallbackSenderName: String = "다른 기기",
        onProgress: (TransferProgress) -> Unit = {},
    ): DirectTransferReceiveResult {
        val transferMutex = transferMutexes.computeIfAbsent(transferId) { Mutex() }
        return transferMutex.withLock {
            executeSerialized(
                serverUrl = serverUrl,
                deviceId = deviceId,
                transferId = transferId,
                isAutoReceive = isAutoReceive,
                fallbackSenderName = fallbackSenderName,
                onProgress = onProgress,
            )
        }
    }

    private suspend fun executeSerialized(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        isAutoReceive: Boolean,
        fallbackSenderName: String,
        onProgress: (TransferProgress) -> Unit,
    ): DirectTransferReceiveResult {
        val pendingAck = preferencesStore.getPendingAckVerifiedFiles(transferId)
        if (!pendingAck.isNullOrEmpty()) {
            val resolvedSender = preferencesStore.getPendingAckSenderName(transferId)
                ?.takeIf { it.isNotBlank() }
                ?: fallbackSenderName
            val location = preferencesStore.getPendingAckSavedLocation(transferId)
            return try {
                val ack = backendClient.ackDirectTransfer(serverUrl, deviceId, transferId, pendingAck)
                preferencesStore.clearPendingAck(transferId)
                DirectTransferReceiveResult.Completed(
                    transferId = transferId,
                    senderName = resolvedSender,
                    fileCount = pendingAck.size,
                    savedNames = emptyList(),
                    alreadyCompleted = ack.alreadyCompleted,
                    firstFile = location?.fileUri?.let {
                        SavedFileRef(Uri.parse(it), location.mimeType?.takeIf { mime -> mime.isNotBlank() } ?: "application/octet-stream")
                    },
                    folderTreeUri = location?.folderTreeUri?.let(Uri::parse),
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: ArielApiException) {
                if (e.isPermanentReceiveError()) {
                    preferencesStore.clearPendingAck(transferId)
                    DirectTransferReceiveResult.PermanentFailure(e.message, e)
                } else {
                    DirectTransferReceiveResult.RetryableFailure(e.message, e)
                }
            } catch (e: Exception) {
                DirectTransferReceiveResult.RetryableFailure(e.message ?: "수신 완료 확인 전송에 실패했습니다", e)
            }
        }

        val transfer = try {
            backendClient.getDirectTransfer(serverUrl, deviceId, transferId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ArielApiException) {
            return if (e.isPermanentReceiveError()) {
                DirectTransferReceiveResult.PermanentFailure(e.message, e)
            } else {
                DirectTransferReceiveResult.RetryableFailure(e.message, e)
            }
        } catch (e: Exception) {
            return DirectTransferReceiveResult.RetryableFailure(e.message ?: "직접 전송 정보를 불러오지 못했습니다", e)
        }

        if (transfer.status != DirectTransferStatus.PENDING) {
            return DirectTransferReceiveResult.AlreadyFinished(transferId, transfer.status)
        }

        val sortedFiles = transfer.files.sortedBy { it.sortOrder }
        if (sortedFiles.isEmpty()) {
            return DirectTransferReceiveResult.PermanentFailure("전송에 포함된 파일이 없습니다")
        }

        val saver = resolveFileSaver(isAutoReceive)
        if (saver == null) {
            return DirectTransferReceiveResult.FolderPermissionRequired(
                transferId = transfer.id,
                senderName = transfer.senderName,
                fileCount = transfer.fileCount,
                totalSize = transfer.totalSize,
            )
        }

        val transferCacheParent = File(cacheRootDir, "direct_receive/$transferId")
        val tempDir = File(transferCacheParent, UUID.randomUUID().toString())
        if (!tempDir.mkdirs() && !tempDir.isDirectory) {
            return DirectTransferReceiveResult.RetryableFailure("임시 캐시 폴더를 만들 수 없습니다")
        }

        val totalBytes = sortedFiles.sumOf { it.size.coerceAtLeast(0L) }
        var downloadedBeforeFile = 0L
        val verifiedDownloads = mutableListOf<Pair<com.arieldrop.app.core.model.DirectTransferFileDto, File>>()
        val verifiedHashes = mutableListOf<VerifiedFileHash>()

        try {
            for ((index, file) in sortedFiles.withIndex()) {
                currentCoroutineContext().ensureActive()
                val tempFile = File(tempDir, "${index}_${file.id}.tmp")
                val downloaded = backendClient.downloadDirectTransferFileToCache(
                    serverUrl = serverUrl,
                    deviceId = deviceId,
                    transferId = transfer.id,
                    fileId = file.id,
                    expectedSize = file.size,
                    destinationFile = tempFile,
                    onProgress = { fileBytes ->
                        onProgress(
                            TransferProgress(
                                label = file.originalName,
                                bytesTransferred = downloadedBeforeFile + fileBytes,
                                totalBytes = totalBytes,
                            ),
                        )
                    },
                )
                if (!downloaded.sha256.equals(file.sha256, ignoreCase = true)) {
                    throw IOException("파일 무결성 검증(SHA-256)에 실패했습니다: ${file.originalName}")
                }
                downloadedBeforeFile += file.size.coerceAtLeast(downloaded.sizeBytes)
                verifiedDownloads += file to downloaded.file
                verifiedHashes += VerifiedFileHash(fileId = file.id, sha256 = downloaded.sha256)
            }
        } catch (e: CancellationException) {
            cleanupDirectory(tempDir)
            throw e
        } catch (e: ArielApiException) {
            cleanupDirectory(tempDir)
            return if (e.isPermanentReceiveError()) {
                DirectTransferReceiveResult.PermanentFailure(e.message, e)
            } else {
                DirectTransferReceiveResult.RetryableFailure(e.message, e)
            }
        } catch (e: Exception) {
            cleanupDirectory(tempDir)
            return DirectTransferReceiveResult.RetryableFailure(e.message ?: "파일 다운로드 중 오류가 발생했습니다", e)
        }

        val savedNames = mutableListOf<String>()
        var firstFile: SavedFileRef? = null
        try {
            for ((file, cachedFile) in verifiedDownloads) {
                currentCoroutineContext().ensureActive()
                val saved = saver.saveFile(
                    suggestedFileName = file.originalName,
                    mimeType = file.mimeType,
                    sourceFile = cachedFile,
                )
                if (savedNames.isEmpty()) firstFile = saved.savedFile
                savedNames += saved.fileName
            }
        } catch (e: CancellationException) {
            cleanupDirectory(tempDir)
            throw e
        } catch (e: Exception) {
            cleanupDirectory(tempDir)
            return DirectTransferReceiveResult.RetryableFailure(e.message ?: "파일 저장에 실패했습니다", e)
        }

        // Persist pending ACK before sending so a retry after an ACK network error never duplicates saved files.
        preferencesStore.savePendingAckVerifiedFiles(transfer.id, verifiedHashes)
        preferencesStore.savePendingAckSenderName(transfer.id, transfer.senderName)
        preferencesStore.savePendingAckSavedLocation(
            transfer.id,
            SavedLocation(firstFile?.uri?.toString(), firstFile?.mimeType, saver.folderTreeUri?.toString()),
        )
        cleanupDirectory(tempDir)

        return try {
            val ack = backendClient.ackDirectTransfer(serverUrl, deviceId, transfer.id, verifiedHashes)
            preferencesStore.clearPendingAck(transfer.id)
            DirectTransferReceiveResult.Completed(
                transferId = transfer.id,
                senderName = transfer.senderName,
                fileCount = savedNames.size,
                savedNames = savedNames,
                alreadyCompleted = ack.alreadyCompleted,
                firstFile = firstFile,
                folderTreeUri = saver.folderTreeUri,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: ArielApiException) {
            if (e.isPermanentReceiveError()) {
                preferencesStore.clearPendingAck(transfer.id)
                DirectTransferReceiveResult.PermanentFailure(e.message, e)
            } else {
                DirectTransferReceiveResult.RetryableFailure(e.message, e)
            }
        } catch (e: Exception) {
            DirectTransferReceiveResult.RetryableFailure(e.message ?: "수신 완료 확인을 전송하지 못했습니다", e)
        }
    }

    private fun ArielApiException.isPermanentReceiveError(): Boolean =
        statusCode in setOf(401, 403, 404, 409, 410)

    private fun cleanupDirectory(dir: File) {
        runCatching {
            if (dir.exists()) {
                dir.deleteRecursively()
            }
            val parent = dir.parentFile
            if (parent != null && parent.isDirectory && parent.list().isNullOrEmpty()) {
                parent.delete()
            }
        }
    }

    companion object {
        private val transferMutexes = ConcurrentHashMap<String, Mutex>()
    }
}
