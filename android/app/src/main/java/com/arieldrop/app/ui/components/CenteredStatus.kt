package com.arieldrop.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielText

/** Message in the middle of its card, with an optional picture [above] or button [below] it. */
@Composable
fun CenteredStatus(
    text: String,
    modifier: Modifier = Modifier,
    above: (@Composable () -> Unit)? = null,
    below: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        above?.invoke()
        ArielText(text = text, size = 15f, weight = FontWeight.Bold, align = TextAlign.Center)
        below?.invoke()
    }
}
