package com.arieldrop.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.components.StatusPill
import com.arieldrop.app.ui.components.indicatorColor
import com.arieldrop.app.ui.components.label
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.Pretendard
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.cssTextStyle
import com.arieldrop.app.ui.theme.innerCard

private const val SERVER_URL_PLACEHOLDER = "https://your-server.example.com:10000"

@Composable
fun ConnectionScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val busy = state.isRegistering || state.isRenamingDevice || state.isRefreshing
    InnerScreen(title = "기기 연결", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        val scrollState = rememberScrollState()
        Column(
            modifier = bodyModifier
                .verticalEdgeFade(scrollState)
                .verticalScroll(scrollState)
                .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(
                modifier = Modifier
                    .testTag("connection_status_card")
                    .fillMaxWidth()
                    .innerCard()
                    .padding(16.dp),
            ) {
                DeviceStatusHeader(state)
                if (state.deviceStatus != DeviceStatus.UNREGISTERED) {
                    state.fingerprint?.let { FingerprintLine(it) }
                }
                if (state.deviceStatus == DeviceStatus.APPROVED) {
                    ApprovedActions(state, busy, onIntent)
                } else {
                    RegistrationForm(state, busy, onIntent)
                }
            }
            if (state.deviceStatus == DeviceStatus.REVOKED) {
                ArielText(
                    text = "차단된 기기입니다",
                    size = 15f,
                    weight = FontWeight.Bold,
                    color = ArielColors.RoseStrong,
                    modifier = Modifier
                        .testTag("connection_revoked_panel")
                        .fillMaxWidth()
                        .innerCard(background = ArielColors.RoseSurface, borderColor = ArielColors.RoseLine)
                        .padding(16.dp),
                )
            }
            if (!state.needsServerAddress) {
                ServerAddressCard(state, busy, onIntent)
            }
        }
    }
}

@Composable
private fun DeviceStatusHeader(state: ArielUiState) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            SectionKicker("DEVICE STATUS", Modifier.padding(bottom = 4.dp))
            if (state.deviceStatus == DeviceStatus.APPROVED) {
                ArielText(
                    text = state.registeredDeviceName ?: state.deviceNameInput,
                    size = 17f,
                    weight = FontWeight.ExtraBold,
                    overflow = TextOverflow.Ellipsis,
                    maxLines = 2,
                    modifier = Modifier.testTag("connection_device_name"),
                )
                state.deviceModel?.takeIf { it.isNotBlank() }?.let {
                    ArielText(
                        text = it,
                        size = 12.5f,
                        color = ArielColors.InkSub,
                        modifier = Modifier
                            .padding(top = 2.dp)
                            .testTag("connection_device_model"),
                    )
                }
            }
        }
        StatusPill(
            text = state.deviceStatus.label(),
            dotColor = state.deviceStatus.indicatorColor(),
            modifier = Modifier.testTag("connection_status_badge"),
        )
    }
}

@Composable
private fun FingerprintLine(fingerprint: String) {
    Text(
        text = buildAnnotatedString {
            withStyle(SpanStyle(fontFamily = Pretendard, letterSpacing = 0.em)) { append("키 지문") }
            append(" ")
            append(fingerprint.chunked(4).joinToString(" "))
        },
        style = cssTextStyle(
            size = 11.5f,
            color = ArielColors.InkMuted,
            letterSpacingEm = 0.02f,
            family = FontFamily.Monospace,
        ),
        modifier = Modifier
            .padding(top = 4.dp)
            .testTag("connection_fingerprint"),
    )
}

@Composable
private fun ApprovedActions(
    state: ArielUiState,
    busy: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    var editing by rememberSaveable { mutableStateOf(false) }
    var nameBeforeEdit by rememberSaveable { mutableStateOf<String?>(null) }
    val registeredName = state.registeredDeviceName
    // The field closes once the server accepted the new name, and stays open after a failure.
    LaunchedEffect(registeredName) {
        if (registeredName != nameBeforeEdit) editing = false
    }
    if (editing) {
        Row(
            modifier = Modifier
                .padding(top = 14.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielTextField(
                value = state.deviceNameInput,
                onValueChange = { onIntent(ArielIntent.DeviceNameChanged(it)) },
                placeholder = "기기 이름",
                enabled = !busy,
                height = 40.dp,
                modifier = Modifier
                    .weight(1f)
                    .testTag("connection_name_input"),
            )
            ArielButton(
                text = "저장",
                onClick = {
                    if (state.deviceNameInput.trim() == registeredName) {
                        editing = false
                    } else {
                        onIntent(ArielIntent.RenameDevice)
                    }
                },
                style = ArielButtonStyle.ROYAL,
                enabled = !busy,
                height = 40.dp,
                modifier = Modifier
                    .widthIn(min = 72.dp)
                    .testTag("connection_name_save_button"),
            )
        }
    } else {
        Row(
            modifier = Modifier
                .padding(top = 16.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ArielButton(
                text = "이름 변경",
                onClick = {
                    nameBeforeEdit = registeredName
                    registeredName?.let { onIntent(ArielIntent.DeviceNameChanged(it)) }
                    editing = true
                },
                enabled = !busy,
                modifier = Modifier
                    .weight(1f)
                    .testTag("connection_rename_button"),
            )
            RefreshButton(state, busy, onIntent, ArielButtonStyle.ROYAL, Modifier.weight(1f))
        }
    }
}

@Composable
private fun RegistrationForm(
    state: ArielUiState,
    busy: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    if (state.needsServerAddress) {
        if (state.serverUrl.isBlank()) {
            ArielText(
                text = "먼저 연결할 서버 주소를 입력하세요",
                size = 12.5f,
                color = ArielColors.InkSub,
                modifier = Modifier
                    .padding(top = 10.dp)
                    .testTag("connection_server_setup_hint"),
            )
        }
        ServerUrlField(
            state = state,
            enabled = !busy,
            onIntent = onIntent,
            modifier = Modifier.padding(top = 8.dp),
        )
    }
    ArielTextField(
        value = state.deviceNameInput,
        onValueChange = { onIntent(ArielIntent.DeviceNameChanged(it)) },
        placeholder = "기기 이름",
        enabled = !busy,
        modifier = Modifier
            .padding(top = if (state.needsServerAddress) 8.dp else 12.dp)
            .testTag("connection_name_input"),
    )
    if (state.pendingSharedFiles.isNotEmpty()) {
        ArielText(
            text = "대기 중인 파일 ${state.pendingSharedFiles.size}개",
            size = 12.5f,
            color = ArielColors.InkSub,
            modifier = Modifier
                .padding(top = 10.dp)
                .testTag("connection_pending_files"),
        )
    }
    Row(
        modifier = Modifier
            .padding(top = 14.dp)
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        ArielButton(
            text = if (state.isRegistering) "등록 중" else "기기 등록",
            onClick = { onIntent(ArielIntent.RegisterDevice) },
            style = ArielButtonStyle.ROYAL,
            enabled = !busy && state.deviceStatus != DeviceStatus.REVOKED,
            modifier = Modifier
                .weight(1f)
                .testTag("connection_register_button"),
        )
        RefreshButton(state, busy, onIntent, ArielButtonStyle.PEARL, Modifier.weight(1f))
    }
}

@Composable
private fun RefreshButton(
    state: ArielUiState,
    busy: Boolean,
    onIntent: (ArielIntent) -> Unit,
    style: ArielButtonStyle,
    modifier: Modifier,
) {
    ArielButton(
        text = if (state.isRefreshing) "확인 중" else "연결 확인",
        onClick = { onIntent(ArielIntent.RefreshConnection) },
        style = style,
        enabled = !busy,
        modifier = modifier.testTag("connection_refresh_button"),
    )
}

@Composable
private fun ServerUrlField(
    state: ArielUiState,
    enabled: Boolean,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    ArielTextField(
        value = state.serverUrlInput,
        onValueChange = { onIntent(ArielIntent.ServerUrlChanged(it)) },
        placeholder = SERVER_URL_PLACEHOLDER,
        enabled = enabled,
        height = if (compact) 40.dp else 44.dp,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        modifier = modifier.testTag("connection_server_input"),
    )
}

@Composable
private fun ServerAddressCard(
    state: ArielUiState,
    busy: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .testTag("connection_server_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("connection_advanced_toggle")
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    role = Role.Button,
                    onClick = { expanded = !expanded },
                ),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText("고급 설정 (서버 주소)", size = 14f, weight = FontWeight.Bold)
            ArielText(
                text = if (expanded) "접기" else "열기",
                size = 12f,
                weight = FontWeight.Bold,
                color = ArielColors.GoldDeep,
            )
        }
        if (expanded) {
            Row(
                modifier = Modifier
                    .padding(top = 12.dp)
                    .fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ServerUrlField(
                    state = state,
                    enabled = !busy,
                    onIntent = onIntent,
                    modifier = Modifier.weight(1f),
                    compact = true,
                )
                ArielButton(
                    text = "저장",
                    onClick = { onIntent(ArielIntent.SaveServerUrl) },
                    style = ArielButtonStyle.ROYAL,
                    enabled = !busy,
                    height = 40.dp,
                    modifier = Modifier
                        .widthIn(min = 72.dp)
                        .testTag("connection_server_save_button"),
                )
            }
            ArielText(
                text = "연결 실패 시 같은 호스트의 포트를 자동으로 확인해요.",
                size = 12f,
                color = ArielColors.InkSub,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}
