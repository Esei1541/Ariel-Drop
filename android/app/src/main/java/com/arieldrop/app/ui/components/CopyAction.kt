package com.arieldrop.app.ui.components

import android.content.ClipData
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val COPIED_DURATION_MS = 1_600L

@Composable
internal fun rememberCopyAction(): CopyAction {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    return remember(clipboard, scope) { CopyAction(clipboard, scope) }
}

/** Copies a text and says for a moment that it did. */
internal class CopyAction(private val clipboard: Clipboard, private val scope: CoroutineScope) {
    var isCopied by mutableStateOf(false)
        private set

    fun copy(text: String) {
        scope.launch {
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(null, text)))
            if (isCopied) return@launch
            isCopied = true
            delay(COPIED_DURATION_MS)
            isCopied = false
        }
    }
}

/** Design `.share-link-row` button: copies [text], or is off without one. */
@Composable
internal fun CopyIconButton(text: String?, contentDescription: String, tag: String) {
    val copy = rememberCopyAction()
    ArielFramelessIconButton(
        contentDescription = contentDescription,
        onClick = { if (text != null) copy.copy(text) },
        enabled = text != null,
        touchSize = 34.dp,
        disabledAlpha = 0.4f,
        modifier = Modifier.testTag(tag),
    ) {
        ArielIconImage(if (copy.isCopied) ArielIcon.CHECK else ArielIcon.COPY, ArielColors.GoldDeep, 16.dp)
    }
}
