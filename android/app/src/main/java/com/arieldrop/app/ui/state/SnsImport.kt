package com.arieldrop.app.ui.state

import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsSourceRef
import com.arieldrop.app.core.model.SnsStagedFileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.UploadItemOrderEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

const val SNS_KEY_PREFIX = "sns:"

/** A file that waits in the staging of the server until it is uploaded or sent. */
data class SnsStagedItem(
    val jobId: String,
    /** The shared link the job was made from. */
    val requestUrl: String,
    val file: SnsStagedFileDto,
    val expiresAt: Long = 0L,
) {
    val key: String get() = "$SNS_KEY_PREFIX$jobId:${file.id}"

    /** The viewers of stored files show a staged one with this. Its id is [key]. */
    fun toFileDto(): FileDto {
        val base = "/api/v1/sns/jobs/$jobId/files/${file.id}"
        val isVideo = file.mimeType.startsWith("video/")
        return FileDto(
            id = key,
            bundleId = jobId,
            originalName = file.originalName,
            mimeType = file.mimeType,
            size = file.size,
            sha256 = file.sha256,
            hasThumbnail = file.hasThumbnail,
            width = file.width,
            height = file.height,
            sortOrder = file.sortOrder,
            createdAt = 0L,
            downloadUrl = "$base/download",
            durationSec = file.durationSec,
            videoStreamUrl = if (isVideo) "$base/preview" else null,
        )
    }
}

/** The extracted media of one screen, which stand beside its picked files. */
data class SnsPickUiState(
    val files: List<SnsStagedItem> = emptyList(),
    /** Keys of picked and extracted files as they came in. What is not named here follows at the end. */
    val order: List<String> = emptyList(),
    val isExtracting: Boolean = false,
    val errorMessage: String? = null,
) {
    val totalBytes: Long
        get() = files.sumOf { it.file.size }

    fun without(isRemoved: (SnsStagedItem) -> Boolean): SnsPickUiState {
        val removed = files.filter(isRemoved).mapTo(HashSet()) { it.key }
        return copy(files = files.filterNot { it.key in removed }, order = order - removed, errorMessage = null)
    }

    /** Drops expired items, or every SNS item when the server no longer holds them (for instance after a restart). */
    fun withoutExpired(nowMs: Long): SnsPickUiState {
        val hasExpired = files.any { it.expiresAt in 1L..nowMs }
        return without { item -> !hasExpired || item.expiresAt in 1L..nowMs }
    }

    /** Adds [extracted] behind everything that is picked by now. */
    fun with(local: List<UploadFileDraft>, extracted: List<SnsStagedItem>): SnsPickUiState = copy(
        files = files + extracted,
        order = pickedItems(local, this).map { it.key } + extracted.map { it.key },
    )
}

sealed interface PickedItem {
    val key: String

    data class Local(val draft: UploadFileDraft) : PickedItem {
        override val key: String get() = draft.uriString
    }

    data class Sns(val item: SnsStagedItem) : PickedItem {
        override val key: String get() = item.key
    }
}

/** Picked and extracted files in the order they are shown, uploaded and sent. */
fun pickedItems(local: List<UploadFileDraft>, sns: SnsPickUiState): List<PickedItem> {
    val items = local.map { PickedItem.Local(it) } + sns.files.map { PickedItem.Sns(it) }
    if (sns.files.isEmpty() || sns.order.isEmpty()) return items
    val places = sns.order.withIndex().associate { (index, key) -> key to index }
    // The sort is stable, so what has no place keeps its order behind the rest.
    return items.sortedBy { places[it.key] ?: Int.MAX_VALUE }
}

/** `snsSources` of an upload: the taken files of every job. */
internal fun snsSourcesOf(items: List<PickedItem>): List<SnsSourceRef> =
    items.filterIsInstance<PickedItem.Sns>()
        .groupBy({ it.item.jobId }, { it.item.file.id })
        .map { (jobId, fileIds) -> SnsSourceRef(jobId, fileIds) }

/** `itemOrder` of an upload, or nothing when the server needs none. [items] name the local parts in order. */
internal fun itemOrderOf(bundleFileIds: List<String>, items: List<PickedItem>): List<UploadItemOrderEntry> {
    if (items.none { it is PickedItem.Sns }) return emptyList()
    var localIndex = 0
    return bundleFileIds.map(UploadItemOrderEntry::bundle) + items.map { item ->
        when (item) {
            is PickedItem.Local -> UploadItemOrderEntry.local(localIndex++)
            is PickedItem.Sns -> UploadItemOrderEntry.sns(item.item.jobId, item.item.file.id)
        }
    }
}

/** The SNS login card of the settings screen. */
data class SnsSettingsUiState(
    /** Null until the server has answered. */
    val sessions: SnsSessionsResponse? = null,
    val busyProvider: String? = null,
    val errorMessage: String? = null,
    /** The card has to be scrolled into view. */
    val reveal: Boolean = false,
)

/** Reads shared links one after another, so that a later share adds to the earlier one. */
internal class SnsImportQueue(
    private val scope: CoroutineScope,
    private val onBusyChanged: (Boolean) -> Unit,
    /** Every link was read and nothing was cancelled. */
    private val onFinished: () -> Unit,
    private val load: suspend (String) -> Unit,
) {
    private val waiting = ArrayDeque<String>()
    private var current: String? = null
    private var job: Job? = null

    fun add(url: String) {
        if (url == current || url in waiting) return
        waiting.addLast(url)
        if (job != null) return
        onBusyChanged(true)
        val started = scope.launch(start = CoroutineStart.LAZY) {
            val own = currentCoroutineContext().job
            while (job === own) {
                val next = waiting.removeFirstOrNull() ?: break
                current = next
                load(next)
                currentCoroutineContext().ensureActive()
            }
            if (job !== own) return@launch
            job = null
            current = null
            onBusyChanged(false)
            onFinished()
        }
        job = started
        started.start()
    }

    fun cancel() {
        val running = job ?: return
        job = null
        current = null
        waiting.clear()
        running.cancel()
        onBusyChanged(false)
    }
}
