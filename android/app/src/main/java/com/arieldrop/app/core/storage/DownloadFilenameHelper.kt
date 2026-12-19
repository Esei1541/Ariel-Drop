package com.arieldrop.app.core.storage

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

object DownloadFilenameHelper {
    fun parseContentDispositionFilename(headerValue: String?): String? {
        if (headerValue.isNullOrBlank()) return null
        val parameters = parseParameters(headerValue)

        parameters["filename*"]?.let { extended ->
            decodeExtendedValue(extended)?.takeIf { it.isNotEmpty() }?.let { return it }
        }
        return parameters["filename"]?.takeIf { it.isNotEmpty() }
    }

    private const val EXTERNAL_STORAGE_UNSAFE_CHARS = ":*?\"<>|"

    fun sanitizeDownloadFilename(rawName: String?, fallback: String = "file"): String {
        if (rawName == null) return fallback
        val basename = rawName.substring(rawName.lastIndexOfAny(charArrayOf('/', '\\')) + 1)
        val cleaned = basename
            .filterNot { it.isISOControl() }
            .map { if (it in EXTERNAL_STORAGE_UNSAFE_CHARS) '_' else it }
            .joinToString("")
            .trim()
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") fallback else cleaned
    }

    fun deduplicateFilename(desiredName: String, exists: (String) -> Boolean): String {
        if (!exists(desiredName)) return desiredName

        val isBareDotfile = desiredName.startsWith('.') && desiredName.indexOf('.', 1) < 0
        val dotIndex = desiredName.lastIndexOf('.')
        val ext = if (isBareDotfile || dotIndex <= 0) "" else desiredName.substring(dotIndex)
        val base = desiredName.substring(0, desiredName.length - ext.length)

        var counter = 1
        while (true) {
            val candidate = "$base ($counter)$ext"
            if (!exists(candidate)) return candidate
            counter += 1
        }
    }

    /**
     * 세미콜론으로 구분된 헤더 매개변수를 따옴표 범위를 지키며 읽는다.
     * 따옴표 안에 들어 있는 `; filename*=...` 같은 문자열은 매개변수로 취급하지 않는다.
     */
    private fun parseParameters(header: String): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        var index = header.indexOf(';')
        if (index < 0) return result

        while (index < header.length) {
            index += 1
            val nameStart = index
            while (index < header.length && header[index] != '=' && header[index] != ';') index += 1
            if (index >= header.length) break
            if (header[index] == ';') continue

            val name = header.substring(nameStart, index).trim().lowercase()
            index += 1
            while (index < header.length && header[index].isWhitespace()) index += 1

            val value: String
            if (index < header.length && header[index] == '"') {
                index += 1
                val builder = StringBuilder()
                while (index < header.length && header[index] != '"') {
                    if (header[index] == '\\' && index + 1 < header.length) index += 1
                    builder.append(header[index])
                    index += 1
                }
                value = builder.toString()
                while (index < header.length && header[index] != ';') index += 1
            } else {
                val valueStart = index
                while (index < header.length && header[index] != ';') index += 1
                value = header.substring(valueStart, index).trim()
            }
            if (name.isNotEmpty() && name !in result) result[name] = value
        }
        return result
    }

    private fun decodeExtendedValue(value: String): String? {
        val firstQuote = value.indexOf('\'')
        if (firstQuote < 0) return null
        val secondQuote = value.indexOf('\'', firstQuote + 1)
        if (secondQuote < 0) return null
        if (!value.substring(0, firstQuote).equals("UTF-8", ignoreCase = true)) return null

        val encoded = value.substring(secondQuote + 1)
        val bytes = ByteArrayOutputStream(encoded.length)
        var index = 0
        while (index < encoded.length) {
            val char = encoded[index]
            if (char == '%') {
                if (index + 2 >= encoded.length) return null
                val high = hexValue(encoded[index + 1])
                val low = hexValue(encoded[index + 2])
                if (high < 0 || low < 0) return null
                bytes.write((high shl 4) or low)
                index += 3
            } else {
                if (char.code > 0x7f) return null
                bytes.write(char.code)
                index += 1
            }
        }

        return try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes.toByteArray()))
                .toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun hexValue(char: Char): Int = when (char) {
        in '0'..'9' -> char - '0'
        in 'a'..'f' -> char - 'a' + 10
        in 'A'..'F' -> char - 'A' + 10
        else -> -1
    }
}
