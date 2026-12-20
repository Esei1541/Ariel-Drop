package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.cssShadow

/** Dark medallion count: 26dp floating on the lobby tile, 24dp inline in the download header. */
@Composable
fun FloatingCountBadge(
    count: Int,
    modifier: Modifier = Modifier,
    tag: String = "download_count_badge",
    size: Dp = 26.dp,
    floating: Boolean = true,
) {
    Box(
        modifier = modifier
            .testTag(tag)
            .semantics(mergeDescendants = true) {}
            .height(size)
            .widthIn(min = size)
            .then(
                if (floating) {
                    Modifier.cssShadow(PillShape, 4.dp, 10.dp, ArielColors.Ink.copy(alpha = 0.24f))
                } else {
                    Modifier
                },
            )
            .background(ArielBrushes.Badge, PillShape)
            .border(1.dp, Color(0xFFE5C16D), PillShape)
            .padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        ArielText(
            text = count.toString(),
            size = 12f,
            weight = FontWeight.Bold,
            color = Color(0xFFFCE6A6),
            lineHeight = 12f,
            tabular = true,
            maxLines = 1,
        )
    }
}
