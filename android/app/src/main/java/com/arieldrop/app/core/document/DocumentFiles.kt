package com.arieldrop.app.core.document

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

private const val PDF_CACHE_LIMIT_BYTES = 256L * 1024L * 1024L
private const val PDF_CACHE_DIR = "document_pdfs"
private const val TEMPORARY_DIR = "document_temporary"

/** `res/xml/file_paths.xml` shares this folder with the app that pastes. */
private const val COPIES_DIR = "document_copies"
private const val PDF_SUFFIX = ".pdf"
private const val PART_SUFFIX = ".part"

/** Files of the document viewer inside the cache folder of the app. */
internal class DocumentFiles(
    private val cacheDir: File,
    private val pdfLimitBytes: Long = PDF_CACHE_LIMIT_BYTES,
) {
    private val pdfs = File(cacheDir, PDF_CACHE_DIR)
    private val temporary = File(cacheDir, TEMPORARY_DIR)
    private val copies = File(cacheDir, COPIES_DIR)

    private fun File.ready(): File = apply { mkdirs() }

    private fun pdfFile(key: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray())
        return File(pdfs, digest.joinToString("") { "%02x".format(it) } + PDF_SUFFIX)
    }

    /** The kept PDF of a stored document. */
    fun cachedPdf(key: String): File? = pdfFile(key).takeIf { it.isFile && it.length() > 0L }
        ?.also { it.setLastModified(System.currentTimeMillis()) }

    /** Keeps what [write] puts into a file. A half written one never takes the place of the PDF. */
    suspend fun cachePdf(key: String, write: suspend (File) -> Unit): File {
        pdfs.ready()
        val part = File.createTempFile("new", PART_SUFFIX, pdfs)
        try {
            write(part)
            val target = pdfFile(key)
            if (!part.renameTo(target)) part.copyTo(target, overwrite = true)
            return target
        } finally {
            part.delete()
        }
    }

    fun forgetPdf(key: String) {
        pdfFile(key).delete()
    }

    /** Deletes the PDFs that were not used for the longest time, but never [keep]. */
    fun trimPdfs(keep: File? = null) {
        val files = pdfs.listFiles { file -> file.name.endsWith(PDF_SUFFIX) }.orEmpty().sortedBy { it.lastModified() }
        var total = files.sumOf { it.length() }
        for (file in files) {
            if (total <= pdfLimitBytes) return
            if (file == keep) continue
            val length = file.length()
            if (file.delete()) total -= length
        }
    }

    /** For what must not outlive the viewer. The caller deletes it. */
    fun newTemporaryFile(): File = File.createTempFile("document", null, temporary.ready())

    /** An empty file for the clipboard. */
    fun newCopy(): File = File.createTempFile("document", ".txt", copies.ready())

    /** Deletes what an earlier copy left for the clipboard, once [current] or a plain text took its place. */
    fun forgetOlderCopies(current: File?) {
        copies.listFiles()?.forEach { if (it != current) it.delete() }
    }

    /** Files an earlier run of the app left behind. The kept PDFs are no such files. */
    private fun leftovers(): List<File> =
        listOf(temporary, copies).flatMap { it.listFiles().orEmpty().toList() } +
            pdfs.listFiles { file -> file.name.endsWith(PART_SUFFIX) }.orEmpty()

    companion object {
        private val isCleaned = AtomicBoolean(false)

        fun of(context: Context) = DocumentFiles(context.cacheDir)

        fun shareableUri(context: Context, copy: File): Uri =
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", copy)

        /** Once per process: later on the same folders hold files that are in use. */
        fun deleteLeftovers(context: Context) {
            if (isCleaned.compareAndSet(false, true)) of(context).deleteLeftovers()
        }
    }

    internal fun deleteLeftovers() = leftovers().forEach { it.delete() }
}
