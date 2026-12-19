package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.components.ArielChevronDownIcon
import com.arieldrop.app.ui.components.indicatorColor
import com.arieldrop.app.ui.components.label
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.frostedPanel

@Composable
fun ConnectionScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val busy = state.isRegistering || state.isRenamingDevice || state.isRefreshing || state.isRotatingKey
    val normalizedServerInput = state.serverUrlInput.trim().trimEnd('/')
    val serverChanged = normalizedServerInput != state.serverUrl
    // A revoked key may still register on a different server, so only the current server is locked.
    val revokedHere = state.deviceStatus == DeviceStatus.REVOKED && !serverChanged
    val isApprovedHere = state.deviceStatus == DeviceStatus.APPROVED && !serverChanged
    val trimmedDeviceName = state.deviceNameInput.trim()
    val canRename = !busy && trimmedDeviceName.isNotEmpty() && trimmedDeviceName != state.registeredDeviceName
    var showAdvancedSettings by rememberSaveable { mutableStateOf(false) }
    val showDirectServerField = !state.hasDefaultServerUrl
    val advancedExpanded = showAdvancedSettings || serverChanged || state.serverUrl.isBlank()

    InnerScreen(title = "기기 연결", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        Column(
            modifier = bodyModifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .frostedPanel()
                    .padding(14.dp),
            ) {
                StatusBadge(status = state.deviceStatus)

                if (showDirectServerField) {
                    if (state.serverUrl.isBlank()) {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = "먼저 연결할 서버 주소를 입력하세요",
                            color = ArielColors.TextSecondary,
                            fontSize = 12.sp,
                            lineHeight = 17.sp,
                            modifier = Modifier.testTag("connection_server_setup_hint"),
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = state.serverUrlInput,
                        onValueChange = { onIntent(ArielIntent.ServerUrlChanged(it)) },
                        label = { Text("서버 주소") },
                        placeholder = { Text("https://your-server.example.com:10000") },
                        singleLine = true,
                        enabled = !busy,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                        shape = RoundedCornerShape(14.dp),
                        colors = arielTextFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("connection_server_input"),
                    )
                }

                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = state.deviceNameInput,
                    onValueChange = { onIntent(ArielIntent.DeviceNameChanged(it)) },
                    label = { Text("기기 이름") },
                    singleLine = true,
                    enabled = !busy,
                    shape = RoundedCornerShape(14.dp),
                    colors = arielTextFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("connection_name_input"),
                )

                state.fingerprint?.let { fingerprint ->
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "키 지문",
                        color = ArielColors.TextSecondary,
                        fontSize = 11.sp,
                    )
                    Text(
                        text = fingerprint.chunked(4).joinToString(" "),
                        color = ArielColors.TextPrimary,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                        fontFamily = FontFamily.Monospace,
                        modifier = Modifier.testTag("connection_fingerprint"),
                    )
                }

                if (state.pendingSharedFiles.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "대기 중인 파일 ${state.pendingSharedFiles.size}개",
                        color = ArielColors.TextSecondary,
                        fontSize = 13.sp,
                        modifier = Modifier.testTag("connection_pending_files"),
                    )
                }

                Spacer(Modifier.height(14.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (isApprovedHere) {
                        ArielButton(
                            text = if (state.isRenamingDevice) "변경 중" else "이름 변경",
                            onClick = { onIntent(ArielIntent.RenameDevice) },
                            style = ArielButtonStyle.ROYAL,
                            enabled = canRename,
                            singleLine = true,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("connection_rename_button"),
                        )
                    } else {
                        ArielButton(
                            text = if (state.isRegistering) "등록 중" else "기기 등록",
                            onClick = { onIntent(ArielIntent.RegisterDevice) },
                            style = ArielButtonStyle.ROYAL,
                            enabled = !busy && !revokedHere,
                            singleLine = true,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("connection_register_button"),
                        )
                    }
                    ArielButton(
                        text = if (state.isRefreshing) "확인 중" else "상태 새로고침",
                        onClick = { onIntent(ArielIntent.RefreshConnection) },
                        enabled = !busy,
                        singleLine = true,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("connection_refresh_button"),
                    )
                }

                if (!showDirectServerField) {
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(role = Role.Button) {
                                showAdvancedSettings = !advancedExpanded
                            }
                            .padding(horizontal = 4.dp, vertical = 6.dp)
                            .testTag("connection_advanced_toggle"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "고급 설정 (서버 주소)",
                            color = ArielColors.TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        ArielChevronDownIcon(
                            color = ArielColors.TextSecondary,
                            expanded = advancedExpanded,
                        )
                    }

                    if (advancedExpanded) {
                        Spacer(Modifier.height(6.dp))
                        OutlinedTextField(
                            value = state.serverUrlInput,
                            onValueChange = { onIntent(ArielIntent.ServerUrlChanged(it)) },
                            label = { Text("서버 주소") },
                            singleLine = true,
                            enabled = !busy,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                            shape = RoundedCornerShape(14.dp),
                            colors = arielTextFieldColors(),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("connection_server_input"),
                        )
                    }
                }
            }

            if (state.deviceStatus == DeviceStatus.REVOKED) {
                Spacer(Modifier.height(12.dp))
                val shape = RoundedCornerShape(20.dp)
                Column(
                    modifier = Modifier
                        .testTag("connection_revoked_panel")
                        .fillMaxWidth()
                        .clip(shape)
                        .background(ArielColors.RoseSoft)
                        .border(1.dp, ArielColors.Rose.copy(alpha = 0.45f), shape)
                        .padding(14.dp),
                ) {
                    Text(
                        text = "차단된 기기입니다",
                        color = ArielColors.RoseDeep,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(10.dp))
                    ArielButton(
                        text = if (state.isRotatingKey) "발급 중" else "새 키 발급 후 재등록",
                        onClick = { onIntent(ArielIntent.RequestKeyRotation) },
                        style = ArielButtonStyle.ROSE,
                        enabled = !busy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("connection_rotate_button"),
                    )
                }
            }
        }
    }

    if (state.showKeyRotationConfirm) {
        AlertDialog(
            onDismissRequest = { onIntent(ArielIntent.DismissKeyRotation) },
            modifier = Modifier.testTag("key_rotation_dialog"),
            containerColor = ArielColors.BackgroundMiddle,
            titleContentColor = ArielColors.TextPrimary,
            textContentColor = ArielColors.TextSecondary,
            title = { Text("새 키를 발급할까요?") },
            text = { Text("현재 키는 폐기되며 새 키는 관리자 승인을 다시 받아야 합니다.") },
            confirmButton = {
                ArielButton(
                    text = "새 키 발급 후 재등록",
                    onClick = { onIntent(ArielIntent.ConfirmKeyRotation) },
                    style = ArielButtonStyle.ROSE,
                    modifier = Modifier.testTag("key_rotation_confirm_button"),
                )
            },
            dismissButton = {
                ArielButton(
                    text = "취소",
                    onClick = { onIntent(ArielIntent.DismissKeyRotation) },
                    modifier = Modifier.testTag("key_rotation_cancel_button"),
                )
            },
        )
    }
}

@Composable
private fun StatusBadge(status: DeviceStatus) {
    val shape = RoundedCornerShape(999.dp)
    Row(
        modifier = Modifier
            .testTag("connection_status_badge")
            .semantics(mergeDescendants = true) {}
            .clip(shape)
            .background(if (status == DeviceStatus.REVOKED) ArielColors.RoseSoft else ArielColors.PearlMiddle)
            .border(1.dp, status.indicatorColor().copy(alpha = 0.55f), shape)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(9.dp)
                .clip(CircleShape)
                .background(status.indicatorColor()),
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = status.label(),
            color = ArielColors.TextPrimary,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
