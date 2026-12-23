package com.arieldrop.app.ui.components

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.TagSeparator
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.cssTextStyle

/**
 * Character without a width that stays in front of the text of every slot behind a pill. A software
 * keyboard only reports a Backspace that removes something, and this is what it can remove there.
 */
private const val GUARD = "\u200B"

/** Room around the cursor that keeps it out of the edge fade. */
private val CursorMargin = 8.dp
private val CursorWidth = 2.dp

/** Remembers which focus request was answered, beyond the life of the editor. */
internal class SearchFocusRequests(tick: Int) {
    var answeredTick by mutableIntStateOf(tick)
}

/** One line in which typed text and tag pills flow together. */
@Composable
internal fun TagSearchEditor(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    focused: Boolean,
    focusRequests: SearchFocusRequests,
    modifier: Modifier = Modifier,
) {
    val scrollState = rememberScrollState()
    val tags = state.searchTags
    val slots = state.searchSlots
    val moveCaret by rememberUpdatedState { slot: Int, offset: Int ->
        onIntent(ArielIntent.MoveSearchCaret(slot, offset))
    }
    val lastSlot by rememberUpdatedState(slots.lastIndex)
    val lastLength by rememberUpdatedState(slots.last().length)
    BoxWithConstraints(
        modifier = modifier
            .testTag("tag_search_editor")
            // Pills and text answer their own taps, so this is the empty space behind them.
            .pointerInput(Unit) { detectTapGestures { moveCaret(lastSlot, lastLength) } },
        contentAlignment = Alignment.CenterStart,
    ) {
        val viewport = maxWidth
        if (!state.hasSearchInput) {
            ArielText(
                text = state.searchCategory.placeholder,
                size = 13.5f,
                color = Color(0xFF757575),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            modifier = Modifier
                .fillMaxHeight()
                .horizontalEdgeFade(scrollState, 8.dp)
                .horizontalScroll(scrollState),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            slots.forEachIndexed { index, text ->
                // Counted from the end: pills are added and removed right before the cursor, so the field
                // that is being typed in stays the same and keeps its keyboard connection.
                key(slots.size - index) {
                    if (index > 0) {
                        val tag = tags[index - 1]
                        SearchPill(
                            tag = tag,
                            maxWidth = viewport,
                            startGap = if (index == 1 && slots[0].isEmpty()) 0.dp else 3.dp,
                            onTapStart = { onIntent(ArielIntent.MoveSearchCaret(index - 1, slots[index - 1].length)) },
                            onTapEnd = { onIntent(ArielIntent.MoveSearchCaret(index, 0)) },
                            onRemove = { onIntent(ArielIntent.RemoveSearchTag(tag, focus = focused)) },
                        )
                    }
                    SearchSlot(
                        state = state,
                        slot = index,
                        text = text,
                        editorFocused = focused,
                        focusRequests = focusRequests,
                        // Without pills the only field is as wide as the bar, like any other text field.
                        minWidth = if (tags.isEmpty()) viewport - CursorMargin else 0.dp,
                        onIntent = onIntent,
                    )
                }
            }
            Spacer(Modifier.width(CursorMargin))
        }
    }
}

@Composable
private fun SearchPill(
    tag: String,
    maxWidth: Dp,
    startGap: Dp,
    onTapStart: () -> Unit,
    onTapEnd: () -> Unit,
    onRemove: () -> Unit,
) {
    val currentTapStart by rememberUpdatedState(onTapStart)
    val currentTapEnd by rememberUpdatedState(onTapEnd)
    val removePress = remember { MutableInteractionSource() }
    val viewConfiguration = LocalViewConfiguration.current
    // The usual 48dp touch target of the remove button would cover the half that places the cursor.
    val exactTouch = remember(viewConfiguration) { ExactTouchTargets(viewConfiguration) }
    CompositionLocalProvider(LocalViewConfiguration provides exactTouch) {
        Box(
            modifier = Modifier
                .testTag("search_pill_$tag")
                .fillMaxHeight()
                .widthIn(max = maxWidth)
                .pointerInput(Unit) {
                    detectTapGestures { if (it.x < size.width / 2f) currentTapStart() else currentTapEnd() }
                },
            contentAlignment = Alignment.CenterStart,
        ) {
            Row(
                modifier = Modifier
                    .padding(start = startGap, end = 3.dp)
                    .background(ChipSurface, PillShape)
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.38f), PillShape)
                    .padding(start = 9.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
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
                Box(
                    modifier = Modifier
                        .size(16.dp)
                        .clip(CircleShape)
                        .indication(removePress, LocalIndication.current),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielIconImage(ArielIcon.CLOSE, ChipText, 11.dp)
                }
            }
            // As high as the bar and as wide as the icon with the space behind it.
            Box(
                Modifier
                    .testTag("search_pill_remove_$tag")
                    .align(Alignment.CenterEnd)
                    .width(23.dp)
                    .fillMaxHeight()
                    .semantics { contentDescription = "$tag 태그 제거" }
                    .clickable(removePress, indication = null, role = Role.Button, onClick = onRemove),
            )
        }
    }
}

private class ExactTouchTargets(base: ViewConfiguration) : ViewConfiguration by base {
    override val minimumTouchTargetSize: DpSize = DpSize.Zero
}

@Composable
private fun SearchSlot(
    state: ArielUiState,
    slot: Int,
    text: String,
    editorFocused: Boolean,
    focusRequests: SearchFocusRequests,
    minWidth: Dp,
    onIntent: (ArielIntent) -> Unit,
) {
    val active = slot == state.searchActiveSlot
    val field = remember { SlotField(slot, text, if (active) state.searchCaretOffset else text.length, state.searchFocusTick) }
    field.sync(slot, text, state.searchFocusTick, state.searchCaretOffset.takeIf { active })

    val focusManager = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    val bringIntoView = remember { BringIntoViewRequester() }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    var focused by remember { mutableStateOf(false) }
    val density = LocalDensity.current
    val cursorMargin = with(density) { CursorMargin.toPx() }
    val textStyle = cssTextStyle(13.5f)
    val textMeasurer = rememberTextMeasurer(cacheSize = 1)
    // Measured here, because a text field on its own is never narrower than about ten letters.
    val width = when {
        field.content.isNotEmpty() -> {
            val measured = textMeasurer.measure(field.value.text, textStyle, softWrap = false, maxLines = 1)
            maxOf(minWidth, with(density) { measured.size.width.toDp() } + CursorWidth)
        }
        active -> maxOf(minWidth, CursorWidth)
        // An empty slot takes no room unless the cursor can be in it.
        else -> 0.dp
    }

    if (active) {
        // Runs after the slot is attached. A focused editor also follows the cursor to another slot.
        LaunchedEffect(state.searchFocusTick, slot, state.searchTags.size) {
            val requested = state.searchFocusTick != focusRequests.answeredTick
            focusRequests.answeredTick = state.searchFocusTick
            if (requested || editorFocused) focusRequester.requestFocus()
        }
    }
    if (focused) {
        LaunchedEffect(field.value.text, field.value.selection, slot, state.searchTags) {
            // The slot has moved and its text is laid out only after this frame.
            withFrameNanos { }
            val result = layout ?: return@LaunchedEffect
            val end = field.value.selection.end.coerceAtMost(result.layoutInput.text.length)
            val x = result.getCursorRect(end).left
            bringIntoView.bringIntoView(Rect(x - cursorMargin, 0f, x + cursorMargin, result.size.height.toFloat()))
        }
    }

    fun onKey(event: KeyEvent): Boolean {
        val value = field.value
        if (event.type != KeyEventType.KeyDown || value.composition != null) return false
        val atStart = value.selection.collapsed && field.caret == 0
        val atEnd = value.selection.collapsed && field.caret == field.content.length
        val last = state.searchTags.size
        val modified = event.isShiftPressed || event.isCtrlPressed || event.isAltPressed || event.isMetaPressed
        val intent = when {
            event.key == Key.Backspace && atStart && slot > 0 ->
                ArielIntent.RemoveSearchTag(state.searchTags[slot - 1], focus = true)
            event.key == Key.Delete && atEnd && slot < last ->
                ArielIntent.RemoveSearchTag(state.searchTags[slot], focus = true)
            modified -> null
            event.key == Key.DirectionLeft && atStart && slot > 0 ->
                ArielIntent.MoveSearchCaret(slot - 1, state.searchSlots[slot - 1].length)
            event.key == Key.DirectionRight && atEnd && slot < last -> ArielIntent.MoveSearchCaret(slot + 1, 0)
            event.key == Key.MoveHome -> ArielIntent.MoveSearchCaret(0, 0)
            event.key == Key.MoveEnd -> ArielIntent.MoveSearchCaret(last, state.searchSlots[last].length)
            else -> null
        } ?: return false
        onIntent(intent)
        return true
    }

    BasicTextField(
        value = field.value,
        onValueChange = { next ->
            when (val edit = field.edit(next)) {
                SlotEdit.None -> Unit
                SlotEdit.RemovePill ->
                    state.searchTags.getOrNull(slot - 1)?.let { onIntent(ArielIntent.RemoveSearchTag(it, focus = true)) }
                is SlotEdit.Text ->
                    onIntent(ArielIntent.SearchSlotChanged(slot, edit.text, edit.caret, edit.composing))
            }
        },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(
            onSearch = { if (text.isBlank()) focusManager.clearFocus() else onIntent(ArielIntent.CommitSearchSlot) },
        ),
        cursorBrush = SolidColor(ArielColors.GoldDeep),
        textStyle = textStyle,
        onTextLayout = { layout = it },
        modifier = Modifier
            .testTag(if (active) "tag_search_active_slot" else "tag_search_slot_$slot")
            .fillMaxHeight()
            .width(width)
            .bringIntoViewRequester(bringIntoView)
            .focusRequester(focusRequester)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused && !active) onIntent(ArielIntent.SearchSlotFocused(slot))
            }
            .onPreviewKeyEvent(::onKey),
        decorationBox = { inner ->
            Box(Modifier.fillMaxHeight(), contentAlignment = Alignment.CenterStart) { inner() }
        },
    )
}

/** What a change reported by the keyboard means for the search. */
private sealed interface SlotEdit {
    data object None : SlotEdit
    data object RemovePill : SlotEdit
    data class Text(val text: String, val caret: Int, val composing: Boolean) : SlotEdit
}

/**
 * Text, cursor and composition of one slot. The keyboard owns them while typing: the state only replaces
 * them when it holds something that was not typed here, because that would end a composition.
 */
private class SlotField(slot: Int, text: String, caret: Int, private var tick: Int) {
    private var guarded = slot > 0
    private var shown = text

    /** Typed texts that the state has not returned yet. */
    private val typed = ArrayDeque<String>()

    var value by mutableStateOf(fieldValue(text, TextRange(caret)))
        private set

    /** The text without the guard, which nothing outside of the field knows. */
    val content: String get() = value.text.replace(GUARD, "")
    val caret: Int get() = contentOffset(value, value.selection.end)

    /** Takes over [text], and the cursor position [caret] once for every new [tick]. */
    fun sync(slot: Int, text: String, tick: Int, caret: Int?) {
        val requested = tick != this.tick && caret != null
        this.tick = tick
        guarded = slot > 0
        if (requested) {
            typed.clear()
            shown = text
            value = fieldValue(text, TextRange(caret))
            return
        }
        if (text != shown) {
            shown = text
            val echo = typed.indexOf(text)
            if (echo >= 0) {
                repeat(echo + 1) { typed.removeFirst() }
            } else {
                typed.clear()
                if (text != content) value = fieldValue(text, TextRange(text.length))
            }
        }
        if (value.composition == null) value = tidy(value)
    }

    fun edit(next: TextFieldValue): SlotEdit {
        val old = value
        val oldContent = content
        val newContent = next.text.replace(GUARD, "")
        val wasAtStart = old.composition == null && old.selection.collapsed && caret == 0
        if (guarded && wasAtStart && next.composition == null &&
            old.text.startsWith(GUARD) && !next.text.startsWith(GUARD) && newContent == oldContent
        ) {
            return SlotEdit.RemovePill
        }
        value = if (next.composition == null) tidy(next) else next
        val composing = next.composition != null
        val composedSeparator = old.composition != null && !composing && TagSeparator.containsMatchIn(newContent)
        if (newContent == oldContent && !composedSeparator) return SlotEdit.None
        typed.addLast(newContent)
        return SlotEdit.Text(newContent, caret, composing)
    }

    /** Puts the guard back in its place and the cursor behind it. */
    private fun tidy(value: TextFieldValue): TextFieldValue {
        val selection = TextRange(contentOffset(value, value.selection.start), contentOffset(value, value.selection.end))
        val tidied = fieldValue(value.text.replace(GUARD, ""), selection)
        return if (tidied.text == value.text && tidied.selection == value.selection) value else tidied
    }

    private fun fieldValue(content: String, selection: TextRange): TextFieldValue {
        val guard = if (guarded) GUARD else ""
        return TextFieldValue(guard + content, TextRange(selection.start + guard.length, selection.end + guard.length))
    }

    private fun contentOffset(value: TextFieldValue, offset: Int): Int = value.text.take(offset).replace(GUARD, "").length
}
