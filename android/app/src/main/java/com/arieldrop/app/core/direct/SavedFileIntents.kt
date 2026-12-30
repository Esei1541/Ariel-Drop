package com.arieldrop.app.core.direct

import android.app.DownloadManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import com.arieldrop.app.core.model.SavedFileRef

/** What a notification about saved files opens. Every intent is null when no app can take it. */
internal object SavedFileIntents {
    const val OPEN_FOLDER_LABEL = "폴더 열기"

    fun file(context: Context, file: SavedFileRef): Intent? =
        Intent(Intent.ACTION_VIEW)
            .setDataAndType(file.uri, file.mimeType)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            .takeIfHandled(context)

    /** The picked folder, or the downloads of the system for `Download/ArielDrop` when [folderTreeUri] is null. */
    fun folder(context: Context, folderTreeUri: Uri?): Intent? {
        if (folderTreeUri == null) {
            return Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .takeIfHandled(context)
        }
        val directory = runCatching {
            DocumentsContract.buildDocumentUriUsingTree(
                folderTreeUri,
                DocumentsContract.getTreeDocumentId(folderTreeUri),
            )
        }.getOrNull() ?: return null
        return Intent(Intent.ACTION_VIEW)
            .setDataAndType(directory, DocumentsContract.Document.MIME_TYPE_DIR)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            .takeIfHandled(context)
    }

    fun pendingIntent(context: Context, requestCode: Int, intent: Intent): PendingIntent = PendingIntent.getActivity(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun Intent.takeIfHandled(context: Context): Intent? =
        takeIf { it.resolveActivity(context.packageManager) != null }
}
