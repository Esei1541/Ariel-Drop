package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.ui.components.ArielAlertDialog
import com.arieldrop.app.ui.components.ArielBottomSheet
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.SheetPanel
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.rememberCopyAction
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.SHARE_MAX_DAYS
import com.arieldrop.app.ui.state.SHARE_MAX_DOWNLOADS
import com.arieldrop.app.ui.state.ShareExpiry
import com.arieldrop.app.ui.state.ShareExpiryUnit
import com.arieldrop.app.ui.state.ShareFormUiState
import com.arieldrop.app.ui.state.ShareLimit
import com.arieldrop.app.ui.state.SharesUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.ArielToggle
import com.arieldrop.app.ui.theme.FilterTab
import com.arieldrop.app.ui.theme.RoseNotice

/** Sheets and questions that make, change or revoke a link, above whatever screen asked for them. */
@Composable
internal fun ShareOverlays(shares: SharesUiState, onIntent: (ArielIntent) -> Unit, bottomInset: Dp) {
    val created = shares.created
    val form = shares.form
    if (created != null || form != null) {
        ArielBottomSheet(
            onDismiss = { onIntent(ArielIntent.CloseShareSheet) },
            dismissible = form?.isBusy != true,
            avoidsKeyboard = true,
        ) {
            // The keyboard covers the navigation bar, whose inset is then no longer needed.
            val keyboard = WindowInsets.ime.asPaddingValues().calculateBottomPadding()
            SheetPanel(
                bottomInset = bottomInset - keyboard,
                modifier = Modifier
                    .leaveAbove(48.dp)
                    .testTag("share_sheet"),
                scrollState = rememberScrollState(),
            ) {
                if (created != null) {
                    ShareCreated(created, onIntent)
                } else if (form != null) {
                    ShareForm(form, rememberServerNow(shares.clockOffsetMs), onIntent)
                }
            }
        }
    }
    if (shares.needsAddress) {
        ArielAlertDialog(
            title = "외부 공유 주소를 먼저 정해 주세요",
            text = null,
            confirmText = "설정",
            onConfirm = { onIntent(ArielIntent.OpenShareAddressSettings) },
            onDismiss = { onIntent(ArielIntent.CloseShareAddressNotice) },
            tag = "share_address_notice",
            icon = ArielIcon.LINK,
            gold = true,
        )
    }
    shares.revokeTarget?.let { share ->
        ArielAlertDialog(
            title = "'${bundleDisplayTitle(share.title, share.bundleCreatedAt)}' 링크를 회수할까요?",
            text = "이 링크로는 더 이상 받을 수 없게 됩니다.",
            confirmText = "회수",
            onConfirm = { onIntent(ArielIntent.ConfirmRevokeShare) },
            onDismiss = { onIntent(ArielIntent.CancelRevokeShare) },
            tag = "share_revoke_alert",
        )
    }
}

/** CSS `max-height: calc(100% - <distance>)`. */
private fun Modifier.leaveAbove(distance: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(
        if (constraints.hasBoundedHeight) {
            val maxHeight = (constraints.maxHeight - distance.roundToPx()).coerceAtLeast(0)
            constraints.copy(minHeight = minOf(constraints.minHeight, maxHeight), maxHeight = maxHeight)
        } else {
            constraints
        },
    )
    layout(placeable.width, placeable.height) { placeable.place(0, 0) }
}

@Composable
private fun ShareSheetTitle(text: String) {
    ArielText(
        text = text,
        size = 17f,
        weight = FontWeight.ExtraBold,
        lineHeight = 22.95f,
        align = TextAlign.Center,
        modifier = Modifier.testTag("share_sheet_title"),
    )
}

/** The shared bundle below the title. */
@Composable
private fun ShareTarget(title: String?, createdAt: Long, fileCount: Int, totalSize: Long) {
    Row(
        modifier = Modifier
            .padding(top = 4.dp)
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    ) {
        ArielText(
            text = bundleDisplayTitle(title, createdAt),
            size = 13f,
            color = ArielColors.InkSub,
            lineHeight = 18.2f,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f, fill = false)
                .testTag("share_target_name"),
        )
        ArielText(
            text = "${fileCount}개, ${formatBytes(totalSize)}",
            size = 13f,
            color = ArielColors.InkSub,
            lineHeight = 18.2f,
            tabular = true,
            maxLines = 1,
            modifier = Modifier.testTag("share_target_meta"),
        )
    }
}

private enum class ShareInput { EXPIRY, LIMIT, PASSWORD }

@Composable
private fun ShareForm(form: ShareFormUiState, nowMs: Long, onIntent: (ArielIntent) -> Unit) {
    val enabled = !form.isBusy
    val isEdit = form.share != null
    // Only a field that a touch has opened takes the focus.
    var opened by remember { mutableStateOf<ShareInput?>(null) }

    ShareSheetTitle(if (isEdit) "공유 수정" else "외부 공유")
    ShareTarget(form.title, form.bundleCreatedAt, form.fileCount, form.totalSize)

    ShareFieldHead(
        label = "만료 시간",
        hint = when {
            form.exceedsMaxExpiry -> "최대 ${SHARE_MAX_DAYS}일"
            else -> form.expiresAt(nowMs)?.let { "${formatBundleDate(it)}까지" }
        },
        isError = form.exceedsMaxExpiry,
        hintTag = "share_expiry_hint",
    )
    ShareTabs(Modifier.fillMaxWidth()) {
        ShareExpiry.entries.filter { isEdit || it != ShareExpiry.KEEP }.forEach { expiry ->
            FilterTab(
                text = expiry.label,
                active = form.expiry == expiry,
                onClick = {
                    if (expiry == ShareExpiry.CUSTOM) opened = ShareInput.EXPIRY
                    onIntent(ArielIntent.SetShareExpiry(expiry))
                },
                enabled = enabled,
                modifier = Modifier
                    .weight(1f)
                    .testTag("share_expiry_${expiry.name.lowercase()}"),
            )
        }
    }
    if (form.expiry == ShareExpiry.CUSTOM) {
        Row(
            modifier = Modifier.padding(top = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ShareTextField(
                value = form.expiryInput,
                onValueChange = { onIntent(ArielIntent.ShareExpiryInputChanged(it)) },
                label = "만료 시간",
                tag = "share_expiry_input",
                enabled = enabled,
                isError = form.exceedsMaxExpiry,
                isNumber = true,
                takesFocus = opened == ShareInput.EXPIRY,
                modifier = Modifier.weight(1f),
            )
            ShareTabs(Modifier.weight(1f)) {
                ShareExpiryUnit.entries.forEach { unit ->
                    FilterTab(
                        text = unit.label,
                        active = form.expiryUnit == unit,
                        onClick = { onIntent(ArielIntent.SetShareExpiryUnit(unit)) },
                        enabled = enabled,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("share_unit_${unit.name.lowercase()}"),
                    )
                }
            }
        }
    }

    val isLimitError = form.exceedsMaxDownloads || form.isLimitBelowUsed
    ShareFieldHead(
        label = "최대 다운로드 횟수",
        hint = when {
            form.exceedsMaxDownloads -> "최대 ${SHARE_MAX_DOWNLOADS}회"
            form.isLimitBelowUsed -> "이미 ${form.usedDownloads}회 받았어요"
            isEdit -> form.maxDownloads?.let { "남은 횟수 ${it - form.usedDownloads}회" }
            else -> null
        },
        isError = isLimitError,
        hintTag = "share_limit_hint",
    )
    ShareTabs(Modifier.fillMaxWidth()) {
        ShareLimit.entries.forEach { limit ->
            FilterTab(
                text = limit.label,
                active = form.limit == limit,
                onClick = {
                    if (limit == ShareLimit.CUSTOM) opened = ShareInput.LIMIT
                    onIntent(ArielIntent.SetShareLimit(limit))
                },
                enabled = enabled,
                modifier = Modifier
                    .weight(1f)
                    .testTag("share_limit_${limit.name.lowercase()}"),
            )
        }
    }
    if (form.limit == ShareLimit.CUSTOM) {
        ShareTextField(
            value = form.limitInput,
            onValueChange = { onIntent(ArielIntent.ShareLimitInputChanged(it)) },
            label = "최대 다운로드 횟수",
            tag = "share_limit_input",
            enabled = enabled,
            isError = isLimitError,
            isNumber = true,
            suffix = "회",
            takesFocus = opened == ShareInput.LIMIT,
            modifier = Modifier.padding(top = 8.dp),
        )
    }
    if (form.share != null) UsedDownloads(form, form.share.usedDownloads, onIntent)

    ShareFieldHead(
        label = "비밀번호",
        gapBelow = if (form.passwordOn) 8.dp else 0.dp,
        end = {
            ArielToggle(
                checked = form.passwordOn,
                onCheckedChange = {
                    opened = if (it) ShareInput.PASSWORD else null
                    onIntent(ArielIntent.SetSharePasswordOn(it))
                },
                enabled = enabled,
                modifier = Modifier
                    .semantics { contentDescription = "비밀번호" }
                    .testTag("share_password_switch"),
            )
        },
    )
    if (form.passwordOn) {
        ShareTextField(
            value = form.password,
            onValueChange = { onIntent(ArielIntent.SharePasswordChanged(it)) },
            label = "비밀번호",
            placeholder = if (form.share?.hasPassword == true) "바꿀 때만 입력" else "비밀번호 입력",
            tag = "share_password_input",
            enabled = enabled,
            takesFocus = opened == ShareInput.PASSWORD,
        )
    }

    form.errorMessage?.let {
        RoseNotice(
            message = it,
            modifier = Modifier
                .padding(top = 10.dp)
                .testTag("share_form_notice"),
        )
    }
    ShareButtons(
        dismissText = "취소",
        onDismiss = { onIntent(ArielIntent.CloseShareSheet) },
        dismissEnabled = enabled,
    ) { buttonModifier ->
        ArielButton(
            text = if (isEdit) "저장" else "링크 만들기",
            onClick = { onIntent(ArielIntent.SubmitShareForm) },
            style = ArielButtonStyle.ROYAL,
            enabled = form.canSubmit,
            height = 46.dp,
            modifier = buttonModifier.testTag("share_form_submit"),
        )
    }
}

/** Design `.share-field-head`: label on the left, a [hint] or [end] on the right. */
@Composable
private fun ShareFieldHead(
    label: String,
    hint: String? = null,
    isError: Boolean = false,
    hintTag: String = "",
    gapBelow: Dp = 8.dp,
    end: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .padding(top = 18.dp, bottom = gapBelow)
            .fillMaxWidth()
            .heightIn(min = 20.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = label,
            size = 13f,
            weight = FontWeight.Bold,
            maxLines = 1,
            modifier = Modifier
                .weight(1f)
                .padding(start = 2.dp),
        )
        if (hint != null) ShareHint(hint, isError, Modifier.testTag(hintTag))
        end?.invoke()
    }
}

/** Design `.share-hint`. */
@Composable
internal fun ShareHint(text: String, isError: Boolean, modifier: Modifier = Modifier) {
    ArielText(
        text = text,
        size = 12f,
        weight = FontWeight.SemiBold,
        color = if (isError) ArielColors.Rose else ArielColors.GoldDeep,
        lineHeight = 15.6f,
        tabular = true,
        maxLines = 1,
        modifier = modifier,
    )
}

/** Design `.share-tabs`: chips of equal width. */
@Composable
internal fun ShareTabs(
    modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit,
) {
    Row(
        modifier = modifier.selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        content = content,
    )
}

@Composable
private fun ShareTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    tag: String,
    enabled: Boolean,
    takesFocus: Boolean,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    isError: Boolean = false,
    isNumber: Boolean = false,
    suffix: String? = null,
) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        if (takesFocus) focus.requestFocus()
    }
    ArielTextField(
        value = value,
        onValueChange = onValueChange,
        placeholder = placeholder,
        enabled = enabled,
        isError = isError,
        suffix = suffix,
        tabular = true,
        keyboardOptions = if (isNumber) {
            KeyboardOptions(keyboardType = KeyboardType.Number)
        } else {
            KeyboardOptions(autoCorrectEnabled = false)
        },
        modifier = modifier
            .focusRequester(focus)
            .semantics { contentDescription = label }
            .testTag(tag),
    )
}

/** Design `.share-used`: how often the link was used, which can start again from zero. */
@Composable
private fun UsedDownloads(form: ShareFormUiState, usedBefore: Int, onIntent: (ArielIntent) -> Unit) {
    Row(
        modifier = Modifier
            .padding(top = 10.dp)
            .testTag("share_used")
            .fillMaxWidth()
            .background(ArielColors.GoldLine.copy(alpha = 0.1f), RoundedCornerShape(12.dp))
            .padding(start = 13.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText("받은 횟수", size = 13f, color = ArielColors.InkSub, maxLines = 1)
        ArielText(
            text = "${form.usedDownloads}회",
            size = 13f,
            weight = FontWeight.Bold,
            tabular = true,
            maxLines = 1,
            modifier = Modifier
                .weight(1f)
                .testTag("share_used_count"),
        )
        if (usedBefore > 0) {
            ArielButton(
                text = if (form.resetDownloads) "되돌리기" else "초기화",
                onClick = { onIntent(ArielIntent.ToggleShareReset) },
                enabled = !form.isBusy,
                height = 32.dp,
                fontSize = 12.5f,
                horizontalPadding = 14.dp,
                iconGap = 5.dp,
                icon = if (form.resetDownloads) {
                    null
                } else {
                    { ArielIconImage(ArielIcon.ROTATE_CCW, it, 13.dp, strokeWidth = 2.2f) }
                },
                modifier = Modifier.testTag("share_used_reset"),
            )
        }
    }
}

/** Design `.share-btns`: the main button is the wider one. */
@Composable
private fun ShareButtons(
    dismissText: String,
    onDismiss: () -> Unit,
    dismissEnabled: Boolean = true,
    main: @Composable (Modifier) -> Unit,
) {
    Row(
        modifier = Modifier
            .padding(top = 22.dp)
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        ArielButton(
            text = dismissText,
            onClick = onDismiss,
            enabled = dismissEnabled,
            height = 46.dp,
            modifier = Modifier
                .weight(1f)
                .testTag("share_sheet_close"),
        )
        main(Modifier.weight(1.5f))
    }
}

@Composable
private fun ShareCreated(share: ShareDto, onIntent: (ArielIntent) -> Unit) {
    Box(
        modifier = Modifier
            .padding(bottom = 12.dp)
            .testTag("share_created_icon")
            .size(46.dp)
            .background(ArielColors.GoldLine.copy(alpha = 0.16f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        ArielIconImage(ArielIcon.LINK, ArielColors.GoldDeep, 24.dp)
    }
    ShareSheetTitle("링크를 만들었어요")
    ShareTarget(share.title, share.bundleCreatedAt, share.fileCount, share.totalSize)
    val shape = RoundedCornerShape(12.dp)
    Box(
        Modifier
            .padding(top = 18.dp)
            .testTag("share_created_url")
            .fillMaxWidth()
            .background(ArielColors.NoteSurface, shape)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.38f), shape)
            .padding(horizontal = 15.dp, vertical = 13.dp),
    ) {
        SelectionContainer {
            ArielText(share.url.orEmpty(), size = 13.5f, weight = FontWeight.SemiBold, lineHeight = 20.25f)
        }
    }
    ShareFacts(share, Modifier.padding(top = 16.dp))
    val copy = rememberCopyAction()
    ShareButtons(dismissText = "닫기", onDismiss = { onIntent(ArielIntent.CloseShareSheet) }) { buttonModifier ->
        ArielButton(
            text = if (copy.isCopied) "복사됨" else "링크 복사",
            onClick = { share.url?.let(copy::copy) },
            style = ArielButtonStyle.ROYAL,
            height = 46.dp,
            icon = { ArielIconImage(if (copy.isCopied) ArielIcon.CHECK else ArielIcon.COPY, it, 16.dp) },
            modifier = buttonModifier.testTag("share_created_copy"),
        )
    }
}
