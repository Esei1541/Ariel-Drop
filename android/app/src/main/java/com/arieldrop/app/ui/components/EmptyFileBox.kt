package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText

/** Design `.empty-dashed-box` with an icon. Without [onClick] it is a plain message. */
@Composable
fun DashedBox(
    icon: ArielIcon,
    text: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    DashedFrame(modifier = modifier, onClick = onClick) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .background(ArielColors.GoldLine.copy(alpha = 0.16f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            ArielIconImage(icon, ArielColors.GoldDeep, 20.dp)
        }
        DashedBoxText(text)
    }
}

/** [DashedBox] with a spinner in place of the icon. With [onCancel] it can stop what it waits for. */
@Composable
fun DashedLoadingBox(
    text: String,
    modifier: Modifier = Modifier,
    cancelTag: String = "",
    onCancel: (() -> Unit)? = null,
) {
    DashedFrame(modifier = modifier, spacing = if (onCancel == null) 10.dp else 8.dp) {
        ArielSpinner(size = 34.dp, strokeWidth = 3.5.dp)
        DashedBoxText(text)
        if (onCancel != null) {
            ArielButton(
                text = "취소",
                onClick = onCancel,
                height = 32.dp,
                fontSize = 12.5f,
                horizontalPadding = 16.dp,
                modifier = Modifier.testTag(cancelTag),
            )
        }
    }
}

@Composable
private fun DashedBoxText(text: String) {
    ArielText(
        text = text,
        size = 12.5f,
        weight = FontWeight.SemiBold,
        color = ArielColors.InkSub,
        align = TextAlign.Center,
    )
}

@Composable
private fun DashedFrame(
    modifier: Modifier,
    spacing: Dp = 8.dp,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .height(136.dp)
            .clip(shape)
            .background(Color(255, 250, 238).copy(alpha = 0.58f))
            .drawBehind {
                val line = 1.33f.dp.toPx()
                val radius = 16.dp.toPx() - line / 2f
                drawRoundRect(
                    color = ArielColors.GoldLine.copy(alpha = 0.56f),
                    topLeft = Offset(line / 2f, line / 2f),
                    size = Size(size.width - line, size.height - line),
                    cornerRadius = CornerRadius(radius, radius),
                    style = Stroke(
                        width = line,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(line * 3f, line * 2f)),
                    ),
                )
            }
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(spacing, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
        content = content,
    )
}
