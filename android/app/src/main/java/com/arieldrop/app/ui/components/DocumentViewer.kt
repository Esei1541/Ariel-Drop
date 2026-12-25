package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.PillShape
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/*
 * Design `.docv`: the document viewer inside the lightbox and in full screen. Both use the same parts
 * in the size of `--vs`, which is the `vs` parameter here: 1 in the lightbox, 1.18 in full screen.
 */

private const val FULL_VS = 1.18f
private const val COPIED_MS = 1_600L

/** The server takes no longer one. */
private const val PASSWORD_MAX_LENGTH = 1_000

private val BarSurface = Color(0xFF1B1419)
private val BarLine = ArielColors.GoldLine.copy(alpha = 0.26f)
private val ActiveGold = Color(0xFFEED082)
private val InlinePagesSurface = Color(0xFF2A2127)
private val FullPagesSurface = Color(0xFF1F181D)

/** Design `.docv.inline`. A document beside the current one has no [controller] and shows an empty frame. */
@Composable
internal fun DocumentLightboxViewer(controller: DocumentController?, modifier: Modifier = Modifier) {
    val phase = controller?.phase
    Column(
        modifier
            .fillMaxSize()
            // Taps between the buttons must not reach the background, which closes the lightbox.
            .pointerInput(Unit) { detectTapGestures {} }
            .clip(RoundedCornerShape(12.dp))
            .background(BarSurface)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.34f), RoundedCornerShape(12.dp))
            .padding(1.dp)
            .clip(RoundedCornerShape(11.dp))
            .keepSidewaysScroll(),
    ) {
        val body = Modifier.weight(1f).fillMaxWidth()
        when (phase) {
            null -> Unit
            DocumentPhase.Opening -> OpeningNotice(body)
            DocumentPhase.Failed -> FailedNotice(onRetry = { controller.open() }, modifier = body)
            is DocumentPhase.Locked -> LockedNotice(phase.isWrong, controller::unlock, body)
            is DocumentPhase.Paged -> PagedDocumentView(phase.state, vs = 1f, modifier = body.background(InlinePagesSurface))
            is DocumentPhase.Text -> TextDocumentView(phase.state, vs = 1f, modifier = body)
        }
        if (phase is DocumentPhase.Paged || phase is DocumentPhase.Text) {
            DocumentBar(Modifier.lineAt(top = true).padding(top = 1.dp).padding(horizontal = 8.dp, vertical = 4.dp)) {
                if (phase is DocumentPhase.Paged) PageButtons(phase.state, vs = 1f)
                if (phase is DocumentPhase.Text) CopyButton(phase.state, vs = 1f, withLabel = true)
                VideoButton(
                    icon = ArielIcon.MAXIMIZE,
                    description = "전체화면",
                    vs = 1f,
                    onClick = controller::enterFullscreen,
                    modifier = Modifier.testTag("document_fullscreen_button"),
                )
            }
        }
    }
}

/** Design `.docv.full.mobile`. */
@Composable
internal fun DocumentFullscreen(controller: DocumentController) {
    val insets = WindowInsets.safeDrawing
    val bars = insets.asPaddingValues()
    BoxWithConstraints(Modifier.fillMaxSize().background(LightboxInk).testTag("document_fullscreen")) {
        // The buttons of the lower bar need this much room at their full size.
        val vs = if (maxWidth < 360.dp) 1f else FULL_VS
        val phase = controller.phase
        val sides = Modifier.windowInsetsPadding(insets.only(WindowInsetsSides.Horizontal))
        Column(Modifier.fillMaxSize()) {
            DocumentBar(
                Modifier
                    .lineAt(top = false)
                    .then(sides)
                    .padding(
                        start = 10.dp,
                        end = 10.dp,
                        top = maxOf(6.dp, bars.calculateTopPadding() + 2.dp),
                        bottom = 7.dp,
                    ),
                gap = 12f * vs,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(6.dp * vs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    VideoButton(
                        icon = ArielIcon.ARROW_LEFT,
                        description = "전체화면 나가기",
                        vs = vs,
                        onClick = controller::exitFullscreen,
                        modifier = Modifier.testTag("document_exit_fullscreen_button"),
                    )
                    ArielText(
                        text = controller.document.name,
                        size = 13.5f * vs,
                        weight = FontWeight.Bold,
                        color = ArielColors.OnRoyal,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f).testTag("document_name"),
                    )
                }
                if (phase is DocumentPhase.Text) CopyButton(phase.state, vs, withLabel = false)
            }
            val body = Modifier.weight(1f).fillMaxWidth()
            when (phase) {
                is DocumentPhase.Paged ->
                    PagedDocumentView(phase.state, vs, body.background(FullPagesSurface).then(sides))
                is DocumentPhase.Text -> TextDocumentView(phase.state, vs, body.background(DocumentPaper).then(sides))
                else -> Box(body)
            }
            DocumentBar(
                Modifier
                    .lineAt(top = true)
                    .then(sides)
                    .padding(
                        start = 10.dp,
                        end = 10.dp,
                        top = 7.dp,
                        bottom = maxOf(20.dp, bars.calculateBottomPadding()),
                    ),
                gap = 12f * vs,
            ) {
                when (phase) {
                    is DocumentPhase.Paged -> {
                        PageButtons(phase.state, vs)
                        ZoomButtons(phase.state, vs)
                    }
                    is DocumentPhase.Text -> {
                        if (phase.state.isMarkdown) FormatSwitch(phase.state, vs)
                        if (phase.state.showsSource) WrapButton(phase.state, vs)
                        TextSizeButtons(phase.state, vs)
                    }
                    else -> Unit
                }
            }
        }
    }
}

/** Design `.docv-bar`. */
@Composable
private fun DocumentBar(modifier: Modifier, gap: Float = 12f, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(BarSurface)
            .then(modifier)
            // Taps beside the buttons do nothing.
            .pointerInput(Unit) { detectTapGestures {} },
        horizontalArrangement = object : Arrangement.Horizontal by Arrangement.SpaceBetween {
            override val spacing = gap.dp
        },
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** A gold line on the inner edge of a bar. */
private fun Modifier.lineAt(top: Boolean): Modifier = drawBehind {
    val line = 1.dp.toPx()
    val y = if (top) line / 2f else size.height - line / 2f
    drawLine(BarLine, Offset(0f, y), Offset(size.width, y), line)
}

@Composable
private fun ButtonGroup(vs: Float, content: @Composable RowScope.() -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(2.dp * vs),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** Design `.docv-num`. */
@Composable
private fun BarNumber(text: String, vs: Float, tag: String, minWidth: Float = 46f) {
    Box(Modifier.widthIn(min = minWidth.dp * vs), contentAlignment = Alignment.Center) {
        VideoText(text, 12f * vs, FontWeight.SemiBold, Modifier.testTag(tag))
    }
}

@Composable
private fun PageButtons(state: PagedDocumentState, vs: Float) {
    val scope = rememberCoroutineScope()
    ButtonGroup(vs) {
        VideoButton(
            icon = ArielIcon.CHEVRON_LEFT,
            description = "이전 쪽",
            vs = vs,
            enabled = state.page > 1,
            onClick = { scope.launch { state.showPage(state.page - 1) } },
            modifier = Modifier.testTag("document_prev_page"),
        )
        BarNumber("${state.page} / ${state.pageCount}", vs, "document_page_number")
        VideoButton(
            icon = ArielIcon.CHEVRON_RIGHT,
            description = "다음 쪽",
            vs = vs,
            enabled = state.page < state.pageCount,
            onClick = { scope.launch { state.showPage(state.page + 1) } },
            modifier = Modifier.testTag("document_next_page"),
        )
    }
}

@Composable
private fun ZoomButtons(state: PagedDocumentState, vs: Float) {
    val scope = rememberCoroutineScope()
    ButtonGroup(vs) {
        VideoButton(
            icon = ArielIcon.MINUS,
            description = "축소",
            vs = vs,
            enabled = state.canZoomOut,
            onClick = { scope.launch { state.stepZoom(-1) } },
            modifier = Modifier.testTag("document_zoom_out"),
        )
        VideoButton(
            text = "${(state.zoom * 100).roundToInt()}%",
            description = "원래 크기로",
            vs = vs,
            onClick = { scope.launch { state.showOriginalSize() } },
            textWeight = FontWeight.SemiBold,
            minWidth = 46.dp * vs,
            modifier = Modifier.testTag("document_zoom"),
        )
        VideoButton(
            icon = ArielIcon.PLUS,
            description = "확대",
            vs = vs,
            enabled = state.canZoomIn,
            onClick = { scope.launch { state.stepZoom(1) } },
            modifier = Modifier.testTag("document_zoom_in"),
        )
    }
}

/** Turns into a check mark for a moment once the text is copied. */
@Composable
private fun CopyButton(state: TextDocumentState, vs: Float, withLabel: Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var isBusy by remember(state) { mutableStateOf(false) }
    var isCopied by remember(state) { mutableStateOf(false) }
    VideoButton(
        icon = if (isCopied) ArielIcon.CHECK else ArielIcon.COPY,
        text = if (!withLabel) null else if (isCopied) "복사됨" else "복사",
        description = "내용 복사",
        vs = vs,
        color = if (isCopied) ActiveGold else ArielColors.OnRoyal,
        onClick = {
            if (!isBusy) {
                isBusy = true
                scope.launch {
                    try {
                        state.copyTo(context)
                        isCopied = true
                        delay(COPIED_MS)
                    } catch (cancellation: CancellationException) {
                        throw cancellation
                    } catch (_: Exception) {
                        // Nothing was copied, and the button says nothing else.
                    } finally {
                        isCopied = false
                        isBusy = false
                    }
                }
            }
        },
        modifier = Modifier.testTag(if (isCopied) "document_copied" else "document_copy_button"),
    )
}

@Composable
private fun WrapButton(state: TextDocumentState, vs: Float) {
    VideoButton(
        icon = ArielIcon.WRAP_TEXT,
        text = "줄바꿈",
        description = "줄바꿈",
        vs = vs,
        color = if (state.isWrapped) ActiveGold else ArielColors.OnRoyal,
        onClick = { state.isWrapped = !state.isWrapped },
        modifier = Modifier
            .testTag("document_wrap_button")
            .semantics { selected = state.isWrapped },
    )
}

@Composable
private fun TextSizeButtons(state: TextDocumentState, vs: Float) {
    ButtonGroup(vs) {
        ArielIconImage(
            icon = ArielIcon.LETTER_SIZE,
            color = ArielColors.OnRoyal.copy(alpha = 0.72f),
            size = evenVideoSize(18f, vs),
            modifier = Modifier.padding(end = 2.dp * vs),
        )
        VideoButton(
            icon = ArielIcon.MINUS,
            description = "글자 작게",
            vs = vs,
            enabled = state.textSize > MIN_TEXT_SIZE,
            onClick = { state.changeTextSize(-1) },
            modifier = Modifier.testTag("document_text_smaller"),
        )
        BarNumber("${state.textSize}", vs, "document_text_size", minWidth = 22f)
        VideoButton(
            icon = ArielIcon.PLUS,
            description = "글자 크게",
            vs = vs,
            enabled = state.textSize < MAX_TEXT_SIZE,
            onClick = { state.changeTextSize(1) },
            modifier = Modifier.testTag("document_text_larger"),
        )
    }
}

/** Design `.docv-seg`. */
@Composable
private fun FormatSwitch(state: TextDocumentState, vs: Float) {
    Row(
        Modifier
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.44f), PillShape)
            .padding(1.dp + 2.dp * vs)
            .semantics { contentDescription = "보기 방식" },
    ) {
        listOf(false to "서식", true to "원문").forEach { (source, label) ->
            val isActive = state.showsSource == source
            Box(
                Modifier
                    .height(26.dp * vs)
                    .clip(PillShape)
                    .then(if (isActive) Modifier.background(ArielBrushes.RoyalButton) else Modifier)
                    .semantics { selected = isActive }
                    .clickable(role = Role.Button) { state.showsSource = source }
                    .padding(horizontal = 13.dp * vs)
                    .testTag(if (source) "document_source" else "document_formatted"),
                contentAlignment = Alignment.Center,
            ) {
                VideoText(label, 12f * vs, FontWeight.Bold)
            }
        }
    }
}

/** Design `.docv-state`. It scrolls when the keyboard leaves it too little room. */
@Composable
private fun DocumentNotice(modifier: Modifier, tag: String, content: @Composable () -> Unit) {
    BoxWithConstraints(modifier.testTag(tag)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .heightIn(min = maxHeight)
                .padding(horizontal = 18.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            content()
        }
    }
}

@Composable
private fun NoticeTitle(text: String) {
    ArielText(
        text = text,
        size = 14.5f,
        weight = FontWeight.Bold,
        color = ArielColors.OnRoyal,
        lineHeight = 14.5f * 1.45f,
        align = TextAlign.Center,
    )
}

@Composable
private fun OpeningNotice(modifier: Modifier) {
    DocumentNotice(modifier.semantics { liveRegion = LiveRegionMode.Polite }, "document_opening") {
        NoticeTitle("문서를 여는 중")
        ArielIndeterminateBar(Modifier.widthIn(max = 210.dp), trackColor = ArielColors.OnRoyal.copy(alpha = 0.16f))
    }
}

@Composable
private fun FailedNotice(onRetry: () -> Unit, modifier: Modifier) {
    DocumentNotice(modifier, "document_failed") {
        ArielIconImage(ArielIcon.CIRCLE_ALERT, ActiveGold, 34.dp)
        NoticeTitle("문서를 열지 못했습니다.")
        ArielButton(
            text = "다시 시도",
            onClick = onRetry,
            height = 38.dp,
            fontSize = 13f,
            icon = { ArielIconImage(ArielIcon.ROTATE, it, 15.dp) },
            modifier = Modifier.testTag("document_retry_button"),
        )
    }
}

/** The password only lives in this field and is gone with it. */
@Composable
private fun LockedNotice(isWrong: Boolean, onUnlock: (String) -> Unit, modifier: Modifier) {
    var password by remember { mutableStateOf("") }
    val submit = {
        val entered = password
        password = ""
        onUnlock(entered)
    }
    DocumentNotice(modifier, "document_locked") {
        ArielIconImage(ArielIcon.LOCK, ActiveGold, 34.dp)
        NoticeTitle("암호가 걸린 문서입니다.")
        Column(
            modifier = Modifier.widthIn(max = 250.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ArielTextField(
                value = password,
                onValueChange = { password = it.take(PASSWORD_MAX_LENGTH) },
                placeholder = "문서 암호",
                height = 40.dp,
                keyboardOptions = KeyboardOptions(
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Password,
                    imeAction = ImeAction.Go,
                ),
                keyboardActions = KeyboardActions(onGo = { submit() }),
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier
                    // A finger that slides over the field stays with this file.
                    .draggable(rememberDraggableState {}, Orientation.Horizontal)
                    .semantics { contentDescription = "문서 암호" }
                    .testTag("document_password"),
            )
            if (isWrong) {
                ArielText(
                    text = "암호가 맞지 않습니다.",
                    size = 12.5f,
                    weight = FontWeight.SemiBold,
                    color = Color(0xFFFFA9BB),
                    lineHeight = 12.5f * 1.4f,
                    align = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { liveRegion = LiveRegionMode.Assertive }
                        .testTag("document_wrong_password"),
                )
            }
            ArielButton(
                text = "열기",
                onClick = submit,
                style = ArielButtonStyle.ROYAL,
                height = 38.dp,
                fontSize = 13f,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("document_unlock_button"),
            )
        }
    }
}
