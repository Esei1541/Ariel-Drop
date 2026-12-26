package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.ui.components.StatusPill
import com.arieldrop.app.ui.components.rememberRevealRequester
import com.arieldrop.app.ui.components.revealTarget
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ShareAddressCheck
import com.arieldrop.app.ui.state.ShareAddressUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.FilterTab
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.innerCard

/** Design `.share-set`: the address external links begin with, either the one of the server or an own domain. */
@Composable
internal fun ShareAddressCard(state: ShareAddressUiState, onIntent: (ArielIntent) -> Unit) {
    val address = state.address
    val reveal = rememberRevealRequester()
    val inputFocus = remember { FocusRequester() }
    LaunchedEffect(state.hasFailed, state.focusInput, address != null) {
        if (address == null) return@LaunchedEffect
        if (state.focusInput) inputFocus.requestFocus()
        if (state.focusInput || state.hasFailed) reveal.reveal()
    }
    Column(
        modifier = Modifier
            .testTag("settings_share_card")
            .revealTarget(reveal)
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("SHARE LINK", Modifier.padding(bottom = 10.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 26.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = "외부 공유 주소",
                size = 15.5f,
                weight = FontWeight.Bold,
                lineHeight = 20.925f,
                maxLines = 1,
                modifier = Modifier.weight(1f),
            )
            if (address != null) ShareAddressStatus(state, address)
        }
        if (address != null) {
            ShareTabs(
                Modifier
                    .padding(top = 10.dp)
                    .fillMaxWidth(),
            ) {
                ShareAddressMode.entries.forEach { mode ->
                    FilterTab(
                        text = if (mode == ShareAddressMode.DEFAULT) "기본 주소" else "내 도메인",
                        active = state.tab == mode,
                        onClick = { onIntent(ArielIntent.SetShareAddressTab(mode)) },
                        enabled = !state.isSaving,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("share_address_tab_${mode.name.lowercase()}"),
                    )
                }
            }
            if (state.tab == ShareAddressMode.DEFAULT) {
                DefaultAddress(address.defaultUrl)
            } else {
                OwnDomain(state, address, inputFocus, onIntent)
            }
        }
        state.errorMessage?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 10.dp)
                    .testTag("share_address_error"),
            )
        }
    }
}

@Composable
private fun ShareAddressStatus(state: ShareAddressUiState, address: ShareAddressDto) {
    val isDefault = state.tab == ShareAddressMode.DEFAULT
    if (!isDefault && state.isInvalid) {
        ShareHint(
            text = "https 주소를 입력해 주세요",
            isError = true,
            modifier = Modifier
                .offset(y = 1.dp)
                .testTag("share_address_hint"),
        )
        return
    }
    val status = when {
        isDefault -> if (address.defaultUrl != null) "연결됨" to ArielColors.Green else null
        state.check == ShareAddressCheck.CHECKING -> "확인 중" to ArielColors.GoldRoyal
        state.hasFailed -> "연결 불가" to ArielColors.Rose
        state.isVerified -> "연결됨" to ArielColors.Green
        state.isInUse -> "확인 불가" to ArielColors.InkMuted
        else -> null
    }
    status?.let { (text, dot) ->
        StatusPill(text, dot, compact = true, modifier = Modifier.testTag("share_address_status"))
    }
}

/** Design `.share-default-url`. */
@Composable
private fun DefaultAddress(url: String?) {
    val shape = RoundedCornerShape(12.dp)
    val line = ArielColors.GoldLine.copy(alpha = 0.38f)
    Box(
        modifier = Modifier
            .padding(top = 10.dp)
            .testTag("share_default_url")
            .fillMaxWidth()
            .height(42.dp)
            .then(
                if (url != null) {
                    Modifier
                        .background(ArielColors.NoteSurface, shape)
                        .border(1.dp, line, shape)
                } else {
                    Modifier.drawBehind {
                        val stroke = 1.dp.toPx()
                        drawRoundRect(
                            color = line,
                            topLeft = Offset(stroke / 2, stroke / 2),
                            size = Size(size.width - stroke, size.height - stroke),
                            cornerRadius = CornerRadius(12.dp.toPx() - stroke / 2),
                            style = Stroke(
                                stroke,
                                pathEffect = PathEffect.dashPathEffect(floatArrayOf(stroke * 3, stroke * 3)),
                            ),
                        )
                    }
                },
            )
            .padding(horizontal = 15.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        ArielText(
            text = url ?: "승인된 앱이 외부에서 접속하면 정해져요",
            size = if (url != null) 13.5f else 12.5f,
            weight = if (url != null) FontWeight.SemiBold else FontWeight.Medium,
            color = if (url != null) ArielColors.Ink else ArielColors.InkSub,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun OwnDomain(
    state: ShareAddressUiState,
    address: ShareAddressDto,
    inputFocus: FocusRequester,
    onIntent: (ArielIntent) -> Unit,
) {
    val isChecking = state.check == ShareAddressCheck.CHECKING
    Row(
        modifier = Modifier
            .padding(top = 10.dp)
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ArielTextField(
            value = state.text,
            onValueChange = { onIntent(ArielIntent.ShareAddressInputChanged(it)) },
            placeholder = "https://files.example.com/share",
            enabled = !state.isSaving,
            isError = state.isInvalid,
            height = 42.dp,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(
                onDone = {
                    defaultKeyboardAction(ImeAction.Done)
                    onIntent(ArielIntent.SaveShareAddress)
                },
            ),
            modifier = Modifier
                .weight(1f)
                .focusRequester(inputFocus)
                .semantics { contentDescription = "내 도메인" }
                .testTag("share_address_input"),
        )
        ArielButton(
            text = when {
                isChecking -> "확인 중"
                state.hasFailed || (state.isInUse && !state.isVerified) -> "다시 확인"
                else -> "저장"
            },
            onClick = { onIntent(ArielIntent.SaveShareAddress) },
            style = ArielButtonStyle.ROYAL,
            enabled = state.canSave,
            height = 42.dp,
            horizontalPadding = 14.dp,
            modifier = Modifier
                .widthIn(min = 88.dp)
                .testTag("share_address_save"),
        )
    }
    if (state.hasFailed) AddressFailure(state, address, onIntent)
}

/** Design `.share-addr-fail`: why the address does not work, where it has to lead to, and a way to keep it. */
@Composable
private fun AddressFailure(state: ShareAddressUiState, address: ShareAddressDto, onIntent: (ArielIntent) -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        modifier = Modifier
            .padding(top = 10.dp)
            .testTag("share_address_failure")
            .fillMaxWidth()
            .background(ArielColors.RoseSurface, shape)
            .border(1.dp, ArielColors.RoseLine, shape)
            .padding(start = 15.dp, end = 15.dp, top = 14.dp, bottom = 15.dp),
    ) {
        ArielText(
            text = if (state.check == ShareAddressCheck.PRIVATE) {
                "외부에서 접속할 수 없는 주소예요"
            } else {
                "이 서버로 연결되지 않는 주소예요"
            },
            size = 13.5f,
            weight = FontWeight.Bold,
            color = ArielColors.RoseText,
            lineHeight = 18.9f,
        )
        ArielText(
            text = "도메인을 서버의 이 주소로 연결해 주세요",
            size = 12.5f,
            color = ArielColors.InkSub,
            lineHeight = 18.125f,
            modifier = Modifier.padding(top = 3.dp),
        )
        CopyLine(
            text = address.connectTarget,
            copied = address.connectTarget,
            contentDescription = "주소 복사",
            tag = "share_connect_target",
            background = ArielColors.FieldSurface,
            modifier = Modifier.padding(top = 9.dp),
        )
        if (!state.isInUse) {
            ArielButton(
                text = "그대로 저장",
                onClick = { onIntent(ArielIntent.KeepShareAddress) },
                enabled = !state.isSaving,
                height = 40.dp,
                modifier = Modifier
                    .padding(top = 10.dp)
                    .fillMaxWidth()
                    .testTag("share_address_keep"),
            )
        }
    }
}
