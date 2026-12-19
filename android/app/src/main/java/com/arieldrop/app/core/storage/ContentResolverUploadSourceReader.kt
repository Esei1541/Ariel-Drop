package com.arieldrop.app.core.storage

import android.content.Context
import android.net.Uri
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.UploadFileDraft
import java.io.IOException
import java.io.InputStream

class ContentResolverUploadSourceReader(context: Context) : UploadSourceReader {
    private val contentResolver = context.applicationContext.contentResolver

    override fun openInputStream(draft: UploadFileDraft): InputStream {
        val uri = Uri.parse(draft.uriString)
        return contentResolver.openInputStream(uri)
            ?: throw IOException("파일을 열 수 없습니다: ${draft.displayName}")
    }
}
