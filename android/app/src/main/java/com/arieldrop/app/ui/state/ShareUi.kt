package com.arieldrop.app.ui.state

import com.arieldrop.app.core.model.NewValue
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareChange
import com.arieldrop.app.core.model.ShareDto
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.Locale

const val SHARE_MAX_DAYS = 30
const val SHARE_MAX_DOWNLOADS = 99
const val SHARE_PASSWORD_MAX_LENGTH = 32
internal const val SHARE_NUMBER_MAX_DIGITS = 3
private const val HTTPS_PREFIX = "https://"
private const val MS_PER_HOUR = 3_600_000L

enum class TransferTab {
    SHARE,
    RECEIVE,
}

enum class ShareExpiry(val label: String, val hours: Int? = null) {
    /** Only for a link that exists already. */
    KEEP("그대로"),
    ONE_HOUR("1시간", 1),
    ONE_DAY("24시간", 24),
    SEVEN_DAYS("7일", 7 * 24),
    CUSTOM("직접 입력"),
}

enum class ShareExpiryUnit(val label: String, val hours: Int) {
    HOURS("시간", 1),
    DAYS("일", 24),
}

enum class ShareLimit(val label: String, val maxDownloads: Int? = null) {
    ONCE("1회", 1),
    FIVE_TIMES("5회", 5),
    UNLIMITED("무제한"),
    CUSTOM("직접 입력"),
}

/** Values of the sheet that makes a link or, with [share], changes one. */
data class ShareFormUiState(
    val bundleId: String,
    val title: String?,
    val bundleCreatedAt: Long,
    val fileCount: Int,
    val totalSize: Long,
    val share: ShareDto? = null,
    val expiry: ShareExpiry = ShareExpiry.ONE_DAY,
    val expiryInput: String = "",
    val expiryUnit: ShareExpiryUnit = ShareExpiryUnit.HOURS,
    val limit: ShareLimit = ShareLimit.ONCE,
    val limitInput: String = "",
    val passwordOn: Boolean = false,
    val password: String = "",
    /** Counting starts again when the change is saved. */
    val resetDownloads: Boolean = false,
    val isBusy: Boolean = false,
    val errorMessage: String? = null,
) {
    private val hadPassword: Boolean
        get() = share?.hasPassword == true

    /** An existing password stays unless another one is typed. */
    val keepsPassword: Boolean
        get() = hadPassword && password.isEmpty()

    /** Downloads that will count against the new limit. */
    val usedDownloads: Int
        get() = if (resetDownloads) 0 else share?.usedDownloads ?: 0

    private val hours: Int
        get() = expiry.hours ?: ((expiryInput.toIntOrNull() ?: 0) * expiryUnit.hours)

    val exceedsMaxExpiry: Boolean
        get() = expiry == ShareExpiry.CUSTOM && hours > SHARE_MAX_DAYS * 24

    /** Null for an unlimited link and while nothing is typed. */
    val maxDownloads: Int?
        get() = if (limit == ShareLimit.CUSTOM) limitInput.toIntOrNull()?.takeIf { it > 0 } else limit.maxDownloads

    val exceedsMaxDownloads: Boolean
        get() = limit == ShareLimit.CUSTOM && (maxDownloads ?: 0) > SHARE_MAX_DOWNLOADS

    /** An unchanged limit may be used up, so that the rest of such a link can still be changed. */
    val isLimitBelowUsed: Boolean
        get() = maxDownloads.let { it != null && it <= usedDownloads && it != share?.maxDownloads }

    /** Null while no usable time is picked. A new time counts from [nowMs] on. */
    fun expiresAt(nowMs: Long): Long? = when {
        expiry == ShareExpiry.KEEP -> share?.expiresAt
        hours > 0 && !exceedsMaxExpiry -> nowMs + hours * MS_PER_HOUR
        else -> null
    }

    val canSubmit: Boolean
        get() = !isBusy &&
            expiresAt(0L) != null &&
            (limit == ShareLimit.UNLIMITED || maxDownloads != null) &&
            !exceedsMaxDownloads &&
            !isLimitBelowUsed &&
            (!passwordOn || password.isNotEmpty() || hadPassword)

    val expiresInSec: Long
        get() = hours * 3_600L

    /** What differs from [share]. */
    fun change(): ShareChange = ShareChange(
        expiresInSec = expiresInSec.takeIf { expiry != ShareExpiry.KEEP },
        maxDownloads = NewValue(maxDownloads).takeIf { it.value != share?.maxDownloads },
        password = when {
            !passwordOn -> NewValue<String?>(null).takeIf { hadPassword }
            password.isNotEmpty() -> NewValue(password)
            else -> null
        },
        resetDownloads = resetDownloads,
    )
}

internal fun ShareDto.toForm(): ShareFormUiState {
    val limit = ShareLimit.entries.find { it != ShareLimit.CUSTOM && it.maxDownloads == maxDownloads }
        ?: ShareLimit.CUSTOM
    return ShareFormUiState(
        bundleId = bundleId,
        title = title,
        bundleCreatedAt = bundleCreatedAt,
        fileCount = fileCount,
        totalSize = totalSize,
        share = this,
        expiry = ShareExpiry.KEEP,
        limit = limit,
        limitInput = if (limit == ShareLimit.CUSTOM) maxDownloads.toString() else "",
        passwordOn = hasPassword,
    )
}

/** The links of the share tab and everything that opens above a screen to make or change one. */
data class SharesUiState(
    val items: List<ShareDto> = emptyList(),
    /** What the clock of the server is ahead of the one of the device. */
    val clockOffsetMs: Long = 0L,
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    /** The list could not be loaded. */
    val errorMessage: String? = null,
    /** A link of the list could not be changed or revoked. */
    val changeError: String? = null,
    val form: ShareFormUiState? = null,
    /** The link that has just been made. */
    val created: ShareDto? = null,
    /** Nothing can be shared before there is an address for links. */
    val needsAddress: Boolean = false,
    /** Link to be revoked, while that has to be confirmed. */
    val revokeTarget: ShareDto? = null,
    val revokingIds: Set<String> = emptySet(),
) {
    fun withoutOverlays(): SharesUiState =
        copy(form = null, created = null, needsAddress = false, revokeTarget = null)
}

enum class ShareAddressCheck {
    CHECKING,

    /** Nothing outside can reach the address. */
    PRIVATE,

    /** The address leads elsewhere. */
    OTHER,
}

/** The settings card for the address of external links. */
data class ShareAddressUiState(
    /** What the server has stored. */
    val address: ShareAddressDto? = null,
    /** Picked tab. Null for the address in use. */
    val pickedTab: ShareAddressMode? = null,
    /** Null until the stored domain is changed. */
    val input: String? = null,
    val check: ShareAddressCheck? = null,
    /** A change is on its way to the server. */
    val isSaving: Boolean = false,
    /** The card was opened to type a domain. */
    val focusInput: Boolean = false,
    val errorMessage: String? = null,
) {
    val tab: ShareAddressMode
        get() = pickedTab ?: address?.mode ?: ShareAddressMode.DEFAULT

    val text: String
        get() = input ?: address?.customUrl.orEmpty()

    val isEmpty: Boolean
        get() = text.isBlank()

    /** The typed address as it is stored. */
    val url: String?
        get() = parseShareAddress(text)

    /** Still typing the scheme is no mistake. */
    val isInvalid: Boolean
        get() = url == null && !HTTPS_PREFIX.startsWith(text.trim().lowercase(Locale.ROOT))

    /** The typed address is the one links use already. */
    val isInUse: Boolean
        get() = address != null && address.mode == ShareAddressMode.CUSTOM && url != null && url == address.customUrl

    val isVerified: Boolean
        get() = isInUse && address?.verified == true

    val hasFailed: Boolean
        get() = check == ShareAddressCheck.PRIVATE || check == ShareAddressCheck.OTHER

    val canSave: Boolean
        get() = !isSaving && check != ShareAddressCheck.CHECKING &&
            if (isEmpty) address?.mode == ShareAddressMode.CUSTOM else url != null && !isVerified

    /** Forgets what was picked and typed, but not what is on its way to the server. */
    fun withoutEdits(): ShareAddressUiState = ShareAddressUiState(address = address, isSaving = isSaving)
}

private val ShareAddressPattern = Regex("""^https://[^\s/?#@]+(/[^\s?#]*)?$""", RegexOption.IGNORE_CASE)

/** An https address with any port and path, without the slashes at its end. Null for everything else. */
internal fun parseShareAddress(text: String): String? {
    val value = text.trim()
    if (!ShareAddressPattern.matches(value)) return null
    val url = value.toHttpUrlOrNull() ?: return null
    val host = if (':' in url.host) "[${url.host}]" else url.host
    val port = if (url.port == 443) "" else ":${url.port}"
    return "$HTTPS_PREFIX$host$port${url.encodedPath.trimEnd('/')}"
}
