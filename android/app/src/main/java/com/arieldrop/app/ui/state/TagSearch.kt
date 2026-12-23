package com.arieldrop.app.ui.state

import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.TagSuggestion
import java.text.Normalizer

/** A tag holds neither spaces nor commas, so both of them end it. */
internal val TagSeparator = Regex("[\\s\\p{Z},]+")

/** Spaces that separate tags in a search query, matching the backend without splitting commas. */
internal val SearchWhitespace = Regex("[\\s\\p{Z}]+")

internal fun separatorCount(text: String): Int = TagSeparator.findAll(text).sumOf { it.value.length }

/** Ignores case and joins the split letters that macOS uses in file names, like the server does. */
internal fun foldSearchText(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFC).lowercase()

/** Drops the leading `#` and the spaces around a tag. Nothing is left of a lone `#`. */
internal fun normalizeTag(text: String): String = text.trimStart { it == '#' || it.isWhitespace() }.trimEnd()

internal fun List<String>.hasTag(tag: String): Boolean = foldSearchText(tag).let { key -> any { foldSearchText(it) == key } }

/** The tags of [texts] that [picked] does not hold yet, each of them once. */
private fun newTags(picked: List<String>, texts: List<String>): List<String> =
    texts.fold(emptyList()) { added, text ->
        val tag = normalizeTag(text)
        if (tag.isEmpty() || picked.hasTag(tag) || added.hasTag(tag)) added else added + tag
    }

/**
 * Tags of [bundles] that contain [typed], the most used first, without the ones in [excluded]. Spellings
 * that differ only in case count as one tag, shown the way that sorts first, like the server does.
 */
internal fun countTags(bundles: List<BundleDto>, typed: String, excluded: List<String>): List<TagSuggestion> {
    val query = foldSearchText(normalizeTag(typed))
    val excludedKeys = excluded.mapTo(HashSet()) { foldSearchText(it) }
    return bundles
        .flatMap { bundle -> bundle.tags.distinctBy { foldSearchText(it) } }
        .groupBy { foldSearchText(it) }
        .filterKeys { query in it && it !in excludedKeys }
        .entries
        .sortedWith(compareByDescending<Map.Entry<String, List<String>>> { it.value.size }.thenBy { it.key })
        .map { (_, spellings) -> TagSuggestion(spellings.min(), spellings.size) }
}

// The tag search is a line of slots and pills: slot 0, tag 0, slot 1, tag 1, ... and a last slot.

/** Every change of the pills goes through here. [focus] also asks the editor to take the focus. */
private fun ArielUiState.withSearchTokens(
    tags: List<String>,
    slots: List<String>,
    activeSlot: Int,
    caret: Int,
    focus: Boolean,
): ArielUiState = copy(
    searchTags = tags,
    searchSlots = slots,
    searchActiveSlot = activeSlot,
    searchCaretOffset = caret,
    searchFocusTick = if (focus) searchFocusTick + 1 else searchFocusTick,
)

internal fun ArielUiState.withoutSearchInput(): ArielUiState =
    copy(searchQuery = "").withSearchTokens(emptyList(), listOf(""), activeSlot = 0, caret = 0, focus = false)

/** The clear button of the search bar. The tag editor stays ready for the next tag. */
internal fun ArielUiState.withClearedSearch(): ArielUiState {
    val cleared = withoutSearchInput()
    if (searchCategory != BundleSearchCategory.TAG) return cleared
    return cleared.copy(
        searchFocusTick = searchFocusTick + 1,
        searchDropdownOpen = false,
        searchSuggestOpen = true,
    )
}

/**
 * Leaving the tag category turns pills and typed words into one query. Entering it turns several words into
 * pills, while a single word stays editable, so that its suggestions show up.
 */
internal fun ArielUiState.withSearchCategory(category: BundleSearchCategory): ArielUiState {
    val isTag = category == BundleSearchCategory.TAG
    val wasTag = searchCategory == BundleSearchCategory.TAG
    val converted = when {
        wasTag && !isTag -> {
            val words = searchSlots.flatMapIndexed { index, text -> listOfNotNull(searchTags.getOrNull(index - 1), text) }
            withoutSearchInput().copy(searchQuery = words.map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" "))
        }
        !wasTag && isTag && TagSeparator.containsMatchIn(searchQuery) -> {
            val tags = newTags(emptyList(), searchQuery.split(TagSeparator))
            copy(searchQuery = "")
                .withSearchTokens(tags, List(tags.size + 1) { "" }, activeSlot = tags.size, caret = 0, focus = true)
        }
        !wasTag && isTag -> copy(searchQuery = "")
            .withSearchTokens(emptyList(), listOf(searchQuery), activeSlot = 0, caret = searchQuery.length, focus = true)
        isTag -> withSearchCaret(searchActiveSlot, searchSlots[searchActiveSlot].length)
        else -> this
    }
    return converted.copy(searchCategory = category, searchDropdownOpen = false, searchSuggestOpen = isTag)
}

/** Puts [texts] as pills where [slot] is, and [rest] into the slot behind them. */
private fun ArielUiState.withInsertedSearchTags(
    slot: Int,
    texts: List<String>,
    rest: String = "",
    caret: Int = 0,
): ArielUiState {
    val added = newTags(searchTags, texts)
    return withSearchTokens(
        tags = searchTags.take(slot) + added + searchTags.drop(slot),
        slots = searchSlots.take(slot) + added.map { "" } + rest + searchSlots.drop(slot + 1),
        activeSlot = slot + added.size,
        caret = caret,
        focus = true,
    ).copy(searchDropdownOpen = false, searchSuggestOpen = rest.isNotEmpty())
}

/** Typing in a slot. A separator turns the words before it into pills, but never within a composition. */
internal fun ArielUiState.withSearchSlotText(slot: Int, text: String, caret: Int, composing: Boolean): ArielUiState {
    if (searchCategory != BundleSearchCategory.TAG || slot !in searchSlots.indices) return this
    val parts = text.split(TagSeparator)
    if (!composing && parts.size > 1) {
        val rest = parts.last()
        val caretInRest = (rest.length - (text.length - caret)).coerceIn(0, rest.length)
        return withInsertedSearchTags(slot, parts.dropLast(1), rest, caretInRest)
    }
    if (searchSlots[slot] == text) return this
    return copy(
        searchSlots = searchSlots.mapIndexed { index, old -> if (index == slot) text else old },
        searchActiveSlot = slot,
        searchDropdownOpen = false,
        searchSuggestOpen = true,
    )
}

/** Turns the text of the active slot into pills. */
internal fun ArielUiState.withCommittedSearchSlot(): ArielUiState {
    if (searchCategory != BundleSearchCategory.TAG) return this
    return withInsertedSearchTags(searchActiveSlot, searchSlots[searchActiveSlot].split(TagSeparator))
}

/** A suggestion replaces what is typed in the active slot. */
internal fun ArielUiState.withPickedSearchTag(tag: String): ArielUiState {
    if (searchCategory != BundleSearchCategory.TAG) return this
    return withInsertedSearchTags(searchActiveSlot, listOf(tag))
}

/** Removes one pill and joins the text on both sides of it, with the cursor in between. */
internal fun ArielUiState.withoutSearchTag(tag: String, focus: Boolean): ArielUiState {
    val index = searchTags.indexOf(tag)
    if (index < 0) return this
    return withSearchTokens(
        tags = searchTags - tag,
        slots = searchSlots.take(index) + (searchSlots[index] + searchSlots[index + 1]) + searchSlots.drop(index + 2),
        activeSlot = index,
        caret = searchSlots[index].length,
        focus = focus,
    )
}

internal fun ArielUiState.withSearchCaret(slot: Int, offset: Int): ArielUiState {
    val text = searchSlots.getOrNull(slot) ?: return this
    return withSearchTokens(searchTags, searchSlots, slot, offset.coerceIn(0, text.length), focus = true)
}

/**
 * A tag tapped on a card starts a new tag search, or narrows the running one. Typed text that is part of
 * the tag has served its purpose, while any other text keeps its place.
 */
internal fun ArielUiState.withBundleTagSearch(tag: String): ArielUiState {
    val searched = if (searchCategory != BundleSearchCategory.TAG) {
        copy(searchQuery = "", searchCategory = BundleSearchCategory.TAG)
            .withSearchTokens(listOf(tag), listOf("", ""), activeSlot = 1, caret = 0, focus = false)
    } else {
        val isNew = !searchTags.hasTag(tag)
        val key = foldSearchText(tag)
        val kept = searchSlots.map { text ->
            val typed = foldSearchText(normalizeTag(text))
            if (typed.isNotEmpty() && typed !in key) text else ""
        }
        val slots = if (isNew) kept + "" else kept
        val active = if (slots[searchActiveSlot].isNotEmpty()) searchActiveSlot else slots.lastIndex
        withSearchTokens(
            tags = if (isNew) searchTags + tag else searchTags,
            slots = slots,
            activeSlot = active,
            caret = slots[active].length,
            focus = false,
        )
    }
    return searched.copy(searchDropdownOpen = false, searchSuggestOpen = false)
}
