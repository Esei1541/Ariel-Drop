package com.arieldrop.app.core.dialogue

import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import kotlinx.serialization.Serializable

enum class DialogueCategory {
    IDLE,
    DAWN,
    MORNING,
    AFTERNOON,
    EVENING,
    NIGHT,
    MONDAY,
    TUESDAY,
    WEDNESDAY,
    THURSDAY,
    FRIDAY,
    WEEKEND,
    SPRING,
    SUMMER,
    AUTUMN,
    WINTER,
    NEWYEAR,
    SEOLLAL,
    VALENTINE,
    WHITEDAY,
    APRILFOOLS,
    CHUSEOK,
    HALLOWEEN,
    PEPERO,
    CHRISTMAS,
    YEAREND,
}

@Serializable
data class DialogueActionsDto(
    val enterUpload: List<DialogueLine>,
    val enterDownload: List<DialogueLine>,
    val uploadSuccess: List<DialogueLine>,
    val uploadFail: List<DialogueLine>,
    val manyFiles: List<DialogueLine>,
    val emptyUpload: List<DialogueLine>,
    val dlZip: List<DialogueLine>,
    val dlAll: List<DialogueLine>,
    val dlOne: List<DialogueLine>,
    val askDelete: List<DialogueLine>,
    val cancelDelete: List<DialogueLine>,
    val doneDelete: List<DialogueLine>,
    val pendingDevice: List<DialogueLine>,
    val devicesIdle: List<DialogueLine>,
    val approveDevice: List<DialogueLine>,
    val revokeDevice: List<DialogueLine>,
    val androidPending: List<DialogueLine>,
    val androidApproved: List<DialogueLine>,
    val storageHigh: List<DialogueLine>,
    val returnHome: List<DialogueLine>,
    val enterDeleteMode: List<DialogueLine> = emptyList(),
) {
    /**
     * 앱 동작에 대응하는 대사 목록. revokeDevice, approveDevice, devicesIdle, pendingDevice는
     * 기기 관리 화면용 대사이므로 어떤 동작에도 연결하지 않는다.
     */
    fun linesFor(action: DialogueAction): List<DialogueLine> = when (action) {
        DialogueAction.ENTER_UPLOAD -> enterUpload
        DialogueAction.ENTER_DOWNLOAD -> enterDownload
        DialogueAction.UPLOAD_SUCCESS -> uploadSuccess
        DialogueAction.UPLOAD_FAIL -> uploadFail
        DialogueAction.MANY_FILES -> manyFiles
        DialogueAction.EMPTY_UPLOAD -> emptyUpload
        DialogueAction.DL_ZIP -> dlZip
        DialogueAction.DL_ALL -> dlAll
        DialogueAction.DL_ONE -> dlOne
        DialogueAction.ENTER_DELETE_MODE -> enterDeleteMode
        DialogueAction.ASK_DELETE -> askDelete
        DialogueAction.CANCEL_DELETE -> cancelDelete
        DialogueAction.DONE_DELETE -> doneDelete
        DialogueAction.ANDROID_PENDING -> androidPending
        DialogueAction.ANDROID_APPROVED -> androidApproved
        DialogueAction.STORAGE_HIGH -> storageHigh
        DialogueAction.RETURN_HOME -> returnHome
    }

    fun allLines(): List<DialogueLine> = listOf(
        enterUpload, enterDownload, uploadSuccess, uploadFail, manyFiles,
        emptyUpload, dlZip, dlAll, dlOne, askDelete,
        cancelDelete, doneDelete, pendingDevice, devicesIdle, approveDevice,
        revokeDevice, androidPending, androidApproved, storageHigh, returnHome,
        enterDeleteMode,
    ).flatten()
}

@Serializable
data class DialoguePoolDto(
    val idle: List<DialogueLine>,
    val dawn: List<DialogueLine>,
    val morning: List<DialogueLine>,
    val afternoon: List<DialogueLine>,
    val evening: List<DialogueLine>,
    val night: List<DialogueLine>,
    val monday: List<DialogueLine>,
    val tuesday: List<DialogueLine>,
    val wednesday: List<DialogueLine>,
    val thursday: List<DialogueLine>,
    val friday: List<DialogueLine>,
    val weekend: List<DialogueLine>,
    val spring: List<DialogueLine>,
    val summer: List<DialogueLine>,
    val autumn: List<DialogueLine>,
    val winter: List<DialogueLine>,
    val newyear: List<DialogueLine>,
    val seollal: List<DialogueLine>,
    val valentine: List<DialogueLine>,
    val whiteday: List<DialogueLine>,
    val aprilfools: List<DialogueLine>,
    val chuseok: List<DialogueLine>,
    val halloween: List<DialogueLine>,
    val pepero: List<DialogueLine>,
    val christmas: List<DialogueLine>,
    val yearend: List<DialogueLine>,
    val actions: DialogueActionsDto,
) {
    fun linesFor(category: DialogueCategory): List<DialogueLine> = when (category) {
        DialogueCategory.IDLE -> idle
        DialogueCategory.DAWN -> dawn
        DialogueCategory.MORNING -> morning
        DialogueCategory.AFTERNOON -> afternoon
        DialogueCategory.EVENING -> evening
        DialogueCategory.NIGHT -> night
        DialogueCategory.MONDAY -> monday
        DialogueCategory.TUESDAY -> tuesday
        DialogueCategory.WEDNESDAY -> wednesday
        DialogueCategory.THURSDAY -> thursday
        DialogueCategory.FRIDAY -> friday
        DialogueCategory.WEEKEND -> weekend
        DialogueCategory.SPRING -> spring
        DialogueCategory.SUMMER -> summer
        DialogueCategory.AUTUMN -> autumn
        DialogueCategory.WINTER -> winter
        DialogueCategory.NEWYEAR -> newyear
        DialogueCategory.SEOLLAL -> seollal
        DialogueCategory.VALENTINE -> valentine
        DialogueCategory.WHITEDAY -> whiteday
        DialogueCategory.APRILFOOLS -> aprilfools
        DialogueCategory.CHUSEOK -> chuseok
        DialogueCategory.HALLOWEEN -> halloween
        DialogueCategory.PEPERO -> pepero
        DialogueCategory.CHRISTMAS -> christmas
        DialogueCategory.YEAREND -> yearend
    }

    fun allLines(): List<DialogueLine> =
        DialogueCategory.entries.flatMap { linesFor(it) } + actions.allLines()
}
