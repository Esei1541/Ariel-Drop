package com.arieldrop.app.core.dialogue

import android.content.Context
import kotlinx.serialization.json.Json

class AssetDialogueRepository(context: Context) {
    private val assets = context.applicationContext.assets

    fun load(): DialoguePoolDto =
        assets.open(ASSET_PATH).bufferedReader(Charsets.UTF_8).use { parse(it.readText()) }

    companion object {
        const val ASSET_PATH = "character/dialogues.json"

        // 알 수 없는 키를 허용하지 않아 에셋과 DTO가 어긋나면 바로 드러난다.
        fun parse(text: String): DialoguePoolDto = Json.decodeFromString(DialoguePoolDto.serializer(), text)
    }
}
