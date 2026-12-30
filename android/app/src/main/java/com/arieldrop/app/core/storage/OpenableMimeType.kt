package com.arieldrop.app.core.storage

import android.webkit.MimeTypeMap
import java.util.Locale

private const val BINARY_MIME_TYPE = "application/octet-stream"

/** The type to open a saved file with. A missing or generic [mimeType] is replaced by what the name says. */
internal fun openableMimeType(fileName: String, mimeType: String): String {
    if (mimeType.isNotBlank() && mimeType != BINARY_MIME_TYPE) return mimeType
    val extension = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: BINARY_MIME_TYPE
}
