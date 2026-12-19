package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors

fun DeviceStatus.label(): String = when (this) {
    DeviceStatus.APPROVED -> "승인됨"
    DeviceStatus.PENDING -> "대기"
    DeviceStatus.REVOKED -> "차단"
    DeviceStatus.UNREGISTERED -> "미등록"
}

fun DeviceStatus.headerStatusLabel(): String = when (this) {
    DeviceStatus.APPROVED -> "연결됨"
    DeviceStatus.PENDING -> "승인 대기"
    DeviceStatus.REVOKED -> "차단됨"
    DeviceStatus.UNREGISTERED -> "미연결"
}

fun DeviceStatus.indicatorColor(): Color = when (this) {
    DeviceStatus.APPROVED -> Color(0xFF5E9B6E)
    DeviceStatus.PENDING -> ArielColors.GaugeEnd
    DeviceStatus.REVOKED -> ArielColors.Rose
    DeviceStatus.UNREGISTERED -> ArielColors.TextMuted
}

@Composable
fun ArielTitleBar(
    status: DeviceStatus,
    onConnectionClick: () -> Unit,
    modifier: Modifier = Modifier,
    onHomeClick: (() -> Unit)? = null,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = buildAnnotatedString {
                withStyle(SpanStyle(color = ArielColors.TextPrimary)) { append("ARIEL") }
                withStyle(SpanStyle(brush = ArielBrushes.LogoGold)) { append("DROP") }
            },
            fontSize = 23.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.5.sp,
            modifier = Modifier
                .testTag("title_logo")
                .then(
                    if (onHomeClick != null) {
                        Modifier.clickable(role = Role.Button, onClick = onHomeClick)
                    } else {
                        Modifier
                    },
                ),
        )

        val shape = RoundedCornerShape(999.dp)
        Row(
            modifier = Modifier
                .testTag("header_connection_button")
                .defaultMinSize(minHeight = 40.dp)
                .clip(shape)
                .background(ArielBrushes.Pearl)
                .border(1.dp, ArielColors.PearlBorder, shape)
                .clickable(role = Role.Button, onClick = onConnectionClick)
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(status.indicatorColor()),
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = status.headerStatusLabel(),
                color = ArielColors.TextPrimary,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                softWrap = false,
                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
            )
        }
    }
}
