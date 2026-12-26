package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.cssLineBox
import com.arieldrop.app.ui.theme.cssShadow
import com.arieldrop.app.ui.theme.cssTextStyle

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
    DeviceStatus.APPROVED -> ArielColors.Green
    DeviceStatus.PENDING -> ArielColors.GoldRoyal
    DeviceStatus.REVOKED -> ArielColors.Rose
    DeviceStatus.UNREGISTERED -> ArielColors.InkMuted
}

/** Design `.status-pill` with a colored dot. */
@Composable
fun StatusPill(
    text: String,
    dotColor: Color,
    modifier: Modifier = Modifier,
    /** The small one beside the title of a settings card. */
    compact: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val textSize = if (compact) 11.5f else 12.5f
    Row(
        modifier = modifier
            .height(if (compact) 26.dp else 34.dp)
            .cssShadow(PillShape, 2.dp, 8.dp, ArielColors.ShadowGold.copy(alpha = 0.08f))
            .clip(PillShape)
            .background(ArielColors.PanelSurface)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.44f), PillShape)
            .then(
                if (onClick != null) {
                    Modifier.clickable(role = Role.Button, onClick = onClick)
                } else {
                    Modifier.semantics(mergeDescendants = true) {}
                },
            )
            .padding(horizontal = if (compact) 11.dp else 14.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(8.dp)
                .background(dotColor, CircleShape),
        )
        ArielText(
            text = text,
            size = textSize,
            weight = FontWeight.Bold,
            lineHeight = textSize,
            maxLines = 1,
            modifier = Modifier.offset(y = (-0.5).dp),
        )
    }
}

@Composable
fun ArielTitleBar(
    status: DeviceStatus,
    onConnectionClick: () -> Unit,
    modifier: Modifier = Modifier,
    horizontalArrangement: Arrangement.Horizontal = Arrangement.SpaceBetween,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 12.dp),
        horizontalArrangement = horizontalArrangement,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .testTag("title_logo")
                .semantics(mergeDescendants = true) {},
        ) {
            val style = cssTextStyle(24f, FontWeight.ExtraBold, lineHeight = 24f, letterSpacingEm = 0.055f)
            val line = Modifier.cssLineBox(24f, 24f)
            Text(text = "ARIEL", style = style, maxLines = 1, softWrap = false, modifier = line)
            Text(
                text = "DROP",
                style = style.copy(brush = ArielBrushes.LogoGold),
                maxLines = 1,
                softWrap = false,
                modifier = line,
            )
        }
        StatusPill(
            text = status.headerStatusLabel(),
            dotColor = status.indicatorColor(),
            onClick = onConnectionClick,
            modifier = Modifier.testTag("header_connection_button"),
        )
    }
}
