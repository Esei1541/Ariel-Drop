package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape

internal val ChipSurface = Color(0xFFFFF9EC)
internal val ChipText = Color(0xFF8A5E14)

/** Wrapping row of `#tag` chips. They get a remove button when [onRemove] is given, and answer taps with [onTagClick]. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TagChips(
    tags: List<String>,
    modifier: Modifier = Modifier,
    removeEnabled: Boolean = true,
    onRemove: ((String) -> Unit)? = null,
    onTagClick: ((String) -> Unit)? = null,
) {
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        tags.forEach { tag ->
            Row(
                modifier = Modifier
                    .background(ChipSurface, PillShape)
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.38f), PillShape)
                    .then(
                        if (onTagClick != null) {
                            Modifier
                                .testTag("tag_chip_$tag")
                                .clip(PillShape)
                                .clickable(role = Role.Button, onClickLabel = "$tag 태그로 검색") { onTagClick(tag) }
                        } else {
                            Modifier
                        },
                    )
                    .padding(start = 10.dp, end = if (onRemove != null) 5.dp else 10.dp, top = 3.dp, bottom = 3.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielText(
                    text = "#$tag",
                    size = 11.5f,
                    weight = FontWeight.SemiBold,
                    color = ChipText,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (onRemove != null) {
                    Box(
                        modifier = Modifier
                            .testTag("tag_remove_$tag")
                            .size(18.dp)
                            .alpha(if (removeEnabled) 1f else 0.45f)
                            .clip(CircleShape)
                            .semantics { contentDescription = "$tag 제거" }
                            .clickable(enabled = removeEnabled, role = Role.Button) { onRemove(tag) },
                        contentAlignment = Alignment.Center,
                    ) {
                        ArielIconImage(ArielIcon.CLOSE, ChipText, 11.dp)
                    }
                }
            }
        }
    }
}
