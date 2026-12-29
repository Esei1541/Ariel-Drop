package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.document.DocumentPiece
import com.arieldrop.app.core.model.AckDirectTransferRequest
import com.arieldrop.app.core.model.ApiErrorEnvelope
import com.arieldrop.app.core.model.AppUpdateCheckResponse
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.BatchDeleteBundlesRequest
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CheckShareAddressRequest
import com.arieldrop.app.core.model.CheckShareAddressResponse
import com.arieldrop.app.core.model.CreateDirectTransferResponse
import com.arieldrop.app.core.model.CreateStorageRequest
import com.arieldrop.app.core.model.CreateStorageResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceMeResponse
import com.arieldrop.app.core.model.DirectStorageStatsDto
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDetailResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.DirectTransferTargetsResponse
import com.arieldrop.app.core.model.DownloadedCacheFile
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.HealthzResponse
import com.arieldrop.app.core.model.PendingDirectTransfersResponse
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.RegisterDeviceRequest
import com.arieldrop.app.core.model.RegisterDeviceResponse
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SetBundleBookmarkRequest
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressFailureDto
import com.arieldrop.app.core.model.ShareChange
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.core.model.ShareListResponse
import com.arieldrop.app.core.model.ShareResponse
import com.arieldrop.app.core.model.SnsExtractRequest
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsSessionSaveRequest
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsSourceRef
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UnlockDocumentRequest
import com.arieldrop.app.core.model.UpdateDeviceNameRequest
import com.arieldrop.app.core.model.UpdateStorageRequest
import com.arieldrop.app.core.model.UpdateStorageResponse
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.UploadItemOrderEntry
import com.arieldrop.app.core.model.VerifiedFileHash
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.storage.DownloadFilenameHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer
import okio.BufferedSink
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

class DeviceAuthTag(
    val deviceId: String,
    val allowUnsignedMultipart: Boolean = false,
)

private const val TITLE_MAX_LENGTH = 200
private const val MEMO_MAX_LENGTH = 4000
private const val REGISTER_PATH = "/api/v1/devices/register"
private const val COPY_CHUNK_SIZE = 64 * 1024
private const val MAX_ERROR_BODY_BYTES = 64L * 1024L
/** 서버는 아직 인코딩되지 않은 구간을 60초까지 기다렸다가 응답한다. */
private const val VIDEO_READ_TIMEOUT_SECONDS = 75L
/** 서버는 문서 변환을 120초까지 기다렸다가 응답한다. */
private const val DOCUMENT_READ_TIMEOUT_SECONDS = 150L
/** 문서 조회가 네트워크 문제로 끊겼을 때 다시 요청하는 횟수. */
private const val DOCUMENT_RETRIES = 2
private const val DOCUMENT_RETRY_DELAY_MS = 500L
/** 서버는 SNS 미디어를 가져오는 데 120초까지 쓴 뒤 응답한다. */
private const val SNS_EXTRACT_READ_TIMEOUT_SECONDS = 150L
private val SHA256_HEX = Regex("[0-9a-f]{64}")
private const val API_PATH_PREFIX = "/api/v1/"
private const val MAX_PROBE_BODY_BYTES = 4L * 1024L
private const val OCTET_STREAM = "application/octet-stream"
internal const val STORAGE_NOT_FOUND = "STORAGE_NOT_FOUND"
internal const val SHARE_NOT_FOUND = "SHARE_NOT_FOUND"
internal const val SHARE_ADDRESS_MISSING = "SHARE_ADDRESS_MISSING"
internal const val SHARE_LIMIT_BELOW_USED = "SHARE_LIMIT_BELOW_USED"

/** 태그, 북마크, 스토리지, 외부 공유 때문에 서버가 거절했을 때의 안내 문구. 다른 오류 코드는 null이다. */
internal fun apiErrorMessage(code: String): String? = when (code) {
    "BOOKMARK_STORAGE_FULL" -> "북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다"
    "TAG_TOO_LONG" -> "태그는 50자까지 입력할 수 있습니다"
    "TAG_CONTAINS_WHITESPACE" -> "태그에는 띄어쓰기를 넣을 수 없습니다"
    "TOO_MANY_TAGS" -> "태그는 20개까지 추가할 수 있습니다"
    "INVALID_TAGS" -> "태그 형식이 올바르지 않습니다"
    STORAGE_NOT_FOUND -> "스토리지를 찾을 수 없습니다"
    "LAST_STORAGE" -> "마지막 스토리지는 삭제할 수 없습니다"
    "INVALID_STORAGE_NAME" -> "별명은 1자 이상 10자 이하로 입력해 주세요"
    "INVALID_STORAGE_CAPACITY" -> "용량은 1 GB 단위로 입력해 주세요"
    "STORAGE_EXCEEDS_DISK" -> "서버 용량보다 크게 저장할 수 없습니다"
    "STORAGE_BELOW_BOOKMARKS" -> "북마크된 묶음보다 작게 줄일 수 없습니다"
    SHARE_NOT_FOUND -> "공유 링크를 찾을 수 없습니다"
    SHARE_LIMIT_BELOW_USED -> "이미 받은 횟수보다 크게 입력해 주세요"
    "INVALID_SHARE_ADDRESS" -> "https 주소를 입력해 주세요"
    "SHARE_ADDRESS_CHECK_EXPIRED" -> "연결 확인이 만료됐습니다. 다시 확인해 주세요"
    else -> snsErrorMessage(code)
}

/**
 * SNS 요청을 서버가 거절했을 때의 안내 문구. [service]는 게시물이 있는 서비스 이름이다. 다른 오류 코드는 null이다.
 * `SNS_AUTH_*`의 401은 기기 인증이 아니라 SNS 로그인 문제다.
 */
internal fun snsErrorMessage(code: String, service: String? = null): String? {
    val name = service ?: "SNS"
    return when (code) {
        "SNS_AUTH_REQUIRED" -> "로그인이 필요한 게시물이에요. 설정에서 $name 로그인을 연결해 주세요"
        "SNS_AUTH_EXPIRED" -> "$name 로그인 세션이 만료됐어요. 설정에서 다시 로그인해 주세요"
        "SNS_IP_BLOCKED" -> "$name 서버에서 요청이 차단되어 미디어를 가져오지 못했어요"
        "SNS_UNSUPPORTED_URL" -> "지원하지 않는 SNS 링크예요"
        "SNS_URL_BLOCKED" -> "허용되지 않는 주소로 연결되는 링크예요"
        "INVALID_SNS_SESSION" -> "로그인 정보를 확인하지 못했어요. 다시 로그인해 주세요"
        "INVALID_SNS_SOURCES", "INVALID_ITEM_ORDER" -> "SNS 미디어 정보가 올바르지 않아요. 비우고 다시 불러와 주세요"
        "SNS_POST_RESTRICTED" -> "비공개이거나 제한된 게시물이에요"
        "SNS_JOB_NOT_FOUND" -> "불러온 SNS 미디어의 보관 시간이 지나 목록에서 뺐어요. 링크를 다시 공유해 주세요"
        "SNS_POST_NOT_FOUND" -> "게시물을 찾을 수 없어요"
        "SNS_MEDIA_TOO_LARGE" -> "게시물의 미디어가 서버가 받을 수 있는 용량보다 커요"
        "SNS_STAGING_FULL" -> "서버의 임시 저장 공간이 가득 찼어요. 잠시 후 다시 시도해 주세요"
        "SNS_NO_MEDIA" -> "게시물에 이미지나 영상이 없어요"
        "SNS_EXTRACT_CANCELLED" -> "미디어 불러오기가 취소됐어요"
        "SNS_UPSTREAM_ERROR" -> "$name 서버가 정상적으로 응답하지 않았어요. 잠시 후 다시 시도해 주세요"
        "SNS_EXTRACTION_FAILED" -> "$name 미디어를 가져오지 못했어요"
        "SNS_EXTRACTOR_UNAVAILABLE" -> "서버에 필요한 프로그램이 설치되어 있지 않아요"
        "SNS_RATE_LIMITED" -> "$name 서버가 요청을 제한하고 있어요. 잠시 후 다시 시도해 주세요"
        "SNS_EXTRACT_TIMEOUT" -> "미디어를 불러오는 시간이 너무 오래 걸렸어요"
        else -> null
    }
}

/** 묶음 수정을 서버가 거절했을 때의 안내 문구. 다른 오류 코드는 null이다. */
internal fun bundleEditErrorMessage(code: String): String? = when (code) {
    "BOOKMARK_STORAGE_FULL" -> "북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다"
    "BUNDLE_EXCEEDS_MAX_STORAGE" -> "단일 묶음 상한을 초과했습니다 (413)"
    "EMPTY_BUNDLE" -> "묶음에는 파일이 한 개 이상 있어야 합니다"
    "INVALID_KEEP_FILES" -> "파일 목록이 서버와 다릅니다. 새로고침한 뒤 다시 수정해 주세요"
    "BUNDLE_NOT_FOUND" -> "수정할 묶음을 찾을 수 없습니다 (404)"
    "TITLE_TOO_LONG" -> "제목은 ${TITLE_MAX_LENGTH}자까지 입력할 수 있습니다"
    "MEMO_TOO_LONG" -> "메모는 ${MEMO_MAX_LENGTH}자까지 입력할 수 있습니다"
    else -> apiErrorMessage(code)
}

internal class DestinationIOException(cause: IOException) : IOException(cause.message, cause)

private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

@OptIn(ExperimentalSerializationApi::class)
private val apiJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

/** 서버는 알 수 없는 값을 null로 보내므로, null이 될 수 없는 필드는 기본값으로 읽는다. */
@OptIn(ExperimentalSerializationApi::class)
private val manifestJson = Json(apiJson) { coerceInputValues = true }

/** 확인 없이는 묶음을 지울 수 없다고 서버가 거절했을 때, 지워질 묶음의 수와 용량. 다른 오류는 null이다. */
internal fun ArielApiException.requiredEviction(): EvictionDto? =
    detailsOf("EVICTION_CONFIRMATION_REQUIRED", EvictionDto.serializer())

/** 외부 공유 주소로 서버에 닿지 않았을 때의 이유와 지금 저장된 주소. 다른 오류는 null이다. */
internal fun ArielApiException.shareAddressFailure(): ShareAddressFailureDto? =
    detailsOf("SHARE_ADDRESS_UNREACHABLE", ShareAddressFailureDto.serializer())

private fun <T> ArielApiException.detailsOf(expectedCode: String, serializer: KSerializer<T>): T? {
    if (code != expectedCode) return null
    return try {
        details?.let { apiJson.decodeFromJsonElement(serializer, it) }
    } catch (_: IllegalArgumentException) {
        null
    }
}

@Serializable
private data class BundleEnvelope(val bundle: BundleDto)

/**
 * 네트워크 인터셉터로 동작하므로 실제로 전송되는 시도마다 새 timestamp와 nonce로 서명된다.
 */
internal class DeviceSigningInterceptor(
    private val keyStore: DeviceKeyStore,
    private val clockSeconds: () -> Long,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        if (request.method == "POST" && url.encodedPath == REGISTER_PATH) {
            return chain.proceed(request)
        }
        val tag = request.tag(DeviceAuthTag::class.java) ?: return chain.proceed(request)

        val builder = request.newBuilder()
        val body = request.body
        val bodySha256 = when {
            request.method == "GET" || request.method == "HEAD" || body == null ->
                RequestSigner.EMPTY_BODY_SHA256

            (request.method == "POST" || request.method == "PATCH") &&
                tag.allowUnsignedMultipart &&
                body.contentType().isMultipartFormData() ->
                RequestSigner.UNSIGNED_PAYLOAD_MARKER

            else -> {
                // 해시한 바이트와 전송하는 바이트가 같도록 한 번만 읽고 그 사본을 전송한다.
                val bytes = Buffer().also { body.writeTo(it) }.readByteString()
                builder.method(request.method, bytes.toRequestBody(body.contentType()))
                RequestSigner.sha256Hex(bytes.toByteArray())
            }
        }

        val pathAndQuery = url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "")
        val headers = try {
            RequestSigner.signRequestHeaders(
                method = request.method,
                urlPathAndQuery = pathAndQuery,
                bodySha256 = bodySha256,
                deviceId = tag.deviceId,
                keyStore = keyStore,
                timestampSec = clockSeconds(),
            )
        } catch (failure: Exception) {
            throw IOException("요청 서명에 실패했습니다", failure)
        }
        headers.forEach { (name, value) -> builder.header(name, value) }
        return chain.proceed(builder.build())
    }

    private fun MediaType?.isMultipartFormData(): Boolean =
        this != null &&
            type.equals("multipart", ignoreCase = true) &&
            subtype.equals("form-data", ignoreCase = true)
}

private fun HttpUrl.hasSameOrigin(other: HttpUrl): Boolean =
    scheme == other.scheme && host == other.host && port == other.port

/** 기기 서명을 붙여도 되는 주소: [origin] 서버의 API뿐이다. */
private fun HttpUrl.isSignableApi(origin: HttpUrl): Boolean =
    hasSameOrigin(origin) && encodedPath.startsWith(API_PATH_PREFIX)

/**
 * 동영상 플레이어의 요청에 서명한다. 플레이어가 여는 주소는 재생 목록에서도 나오므로, 서버의 API가 아닌
 * 주소에는 기기 정보를 붙이지 않는다. 네트워크 인터셉터라서 시도마다 새 timestamp와 nonce로 서명된다.
 */
internal class VideoSigningInterceptor(
    serverUrl: String,
    private val deviceId: String,
    private val keyStore: DeviceKeyStore,
    private val clockSeconds: () -> Long,
) : Interceptor {
    private val origin: HttpUrl? = serverUrl.trim().toHttpUrlOrNull()

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        val signable = origin != null &&
            (request.method == "GET" || request.method == "HEAD") &&
            url.isSignableApi(origin)
        if (!signable) return chain.proceed(request)

        val headers = try {
            RequestSigner.signRequestHeaders(
                method = request.method,
                urlPathAndQuery = url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: ""),
                bodySha256 = RequestSigner.EMPTY_BODY_SHA256,
                deviceId = deviceId,
                keyStore = keyStore,
                timestampSec = clockSeconds(),
            )
        } catch (failure: Exception) {
            throw IOException("요청 서명에 실패했습니다", failure)
        }
        val builder = request.newBuilder()
        headers.forEach { (name, value) -> builder.header(name, value) }
        return chain.proceed(builder.build())
    }
}

internal class CountingStreamRequestBody(
    private val draft: UploadFileDraft,
    private val sourceReader: UploadSourceReader,
    private val onBytesWritten: (Long) -> Unit,
    private val onComplete: () -> Unit,
) : RequestBody() {
    override fun contentType(): MediaType =
        draft.mimeType.toMediaTypeOrNull() ?: OCTET_STREAM.toMediaType()

    override fun contentLength(): Long = draft.sizeBytes.takeIf { it >= 0L } ?: -1L

    override fun isOneShot(): Boolean = true

    override fun writeTo(sink: BufferedSink) {
        val declared = contentLength()
        val input = try {
            sourceReader.openInputStream(draft)
        } catch (failure: IOException) {
            throw failure
        } catch (failure: Exception) {
            throw IOException("파일을 열 수 없습니다: ${draft.displayName}", failure)
        }

        input.use { stream ->
            val buffer = ByteArray(COPY_CHUNK_SIZE)
            var total = 0L
            while (true) {
                val read = try {
                    stream.read(buffer)
                } catch (failure: IOException) {
                    throw failure
                } catch (failure: Exception) {
                    throw IOException("파일을 읽을 수 없습니다: ${draft.displayName}", failure)
                }
                if (read < 0) break
                if (read == 0) continue
                if (declared >= 0L && total + read > declared) {
                    throw IOException("전송 중 파일 크기가 늘어났습니다: ${draft.displayName}")
                }
                sink.write(buffer, 0, read)
                total += read
                onBytesWritten(read.toLong())
            }
            if (declared >= 0L && total != declared) {
                throw IOException("전송 중 파일 크기가 줄어들었습니다: ${draft.displayName}")
            }
        }
        onComplete()
    }
}

class OkHttpArielBackendClient(
    private val keyStore: DeviceKeyStore,
    baseClient: OkHttpClient = OkHttpClient(),
    private val clockSeconds: () -> Long = { System.currentTimeMillis() / 1000L },
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : ArielBackendClient {

    // 리다이렉트를 따라가면 서명 헤더가 다른 주소로 전송될 수 있으므로 끈다.
    internal val apiClient: OkHttpClient = baseClient.newBuilder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .followSslRedirects(false)
        .addNetworkInterceptor(DeviceSigningInterceptor(keyStore, clockSeconds))
        .build()

    internal val transferClient: OkHttpClient = apiClient.newBuilder()
        .readTimeout(10, TimeUnit.MINUTES)
        .writeTimeout(10, TimeUnit.MINUTES)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    internal val probeClient: OkHttpClient = apiClient.newBuilder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .writeTimeout(4, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.SECONDS)
        .build()

    internal val documentClient: OkHttpClient = apiClient.newBuilder()
        .readTimeout(DOCUMENT_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(DOCUMENT_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    internal val snsClient: OkHttpClient = apiClient.newBuilder()
        .readTimeout(SNS_EXTRACT_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    /** 동영상 플레이어 전용. 플레이어는 요청에 태그를 붙일 수 없어 주소를 보고 서명한다. */
    fun createVideoHttpClient(serverUrl: String, deviceId: String): OkHttpClient {
        val builder = apiClient.newBuilder()
            .readTimeout(VIDEO_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
        builder.networkInterceptors().removeAll { it is DeviceSigningInterceptor }
        return builder
            .addNetworkInterceptor(VideoSigningInterceptor(serverUrl, deviceId, keyStore, clockSeconds))
            .build()
    }

    override suspend fun fetchVideoManifest(
        serverUrl: String,
        deviceId: String,
        manifestPath: String,
        preferQuality: String?,
    ): VideoManifestDto {
        val url = resolveApiPath(serverUrl, manifestPath)
            ?: throw ArielApiException(0, "INVALID_VIDEO_URL", "동영상 주소가 올바르지 않습니다")
        val request = signedRequest(
            url.newBuilder().apply { if (preferQuality != null) setQueryParameter("prefer", preferQuality) }.build(),
            deviceId,
        ).get().build()
        return requestJson(apiClient, request, VideoManifestDto.serializer(), json = manifestJson)
    }

    override suspend fun downloadDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        destinationFile: File,
    ) = getDocument(
        signedRequest(documentUrl(serverUrl, documentPath), deviceId)
            .header("Accept-Encoding", "identity"),
    ) { response ->
        if (!response.isSuccessful) throw response.toApiException()
        response.saveBody(destinationFile)
    }

    override suspend fun readDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        offset: Long,
        maxBytes: Int,
    ): DocumentPiece = getDocument(
        signedRequest(documentUrl(serverUrl, documentPath), deviceId)
            .header("Range", "bytes=$offset-${offset + maxBytes - 1}"),
    ) { response ->
        // 빈 파일이거나 정확히 끝에서 이어 읽을 때다.
        if (response.code == 416) return@getDocument DocumentPiece(ByteArray(0), isLast = true)
        if (!response.isSuccessful) throw response.toApiException()
        val bytes = response.body?.bytes() ?: throw IOException("문서 응답이 비어 있습니다")
        if (response.code != 206) {
            if (offset > 0L) throw IOException("서버가 문서를 나눠 보내지 않았습니다")
            return@getDocument DocumentPiece(bytes, isLast = true)
        }
        val total = response.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
            ?: throw IOException("문서 크기를 알 수 없습니다")
        DocumentPiece(bytes, isLast = bytes.isEmpty() || offset + bytes.size >= total)
    }

    override suspend fun unlockDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        password: String,
        destinationFile: File,
    ) {
        val url = documentUrl(serverUrl, documentPath).newBuilder().addPathSegment("unlock").build()
        val payload = apiJson.encodeToString(UnlockDocumentRequest.serializer(), UnlockDocumentRequest(password))
        val request = signedRequest(url, deviceId).post(payload.toRequestBody(JSON_MEDIA_TYPE)).build()
        savePdf(request, destinationFile)
    }

    override suspend fun convertDocument(
        serverUrl: String,
        deviceId: String,
        draft: UploadFileDraft,
        sourceReader: UploadSourceReader,
        password: String?,
        destinationFile: File,
    ) {
        // 서버가 파일을 받기 전에 암호를 알아야 하므로 암호를 먼저 넣는다.
        val multipart = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .apply { if (password != null) addFormDataPart("password", password) }
            .addFormDataPart(
                "file",
                multipartFilename(draft.displayName),
                CountingStreamRequestBody(draft, sourceReader, onBytesWritten = {}, onComplete = {}),
            )
            .build()
        val request = signedRequest(
            apiUrl(serverUrl, "documents", "convert").build(),
            deviceId,
            allowUnsignedMultipart = true,
        ).post(multipart).build()
        savePdf(request, destinationFile)
    }

    private fun documentUrl(serverUrl: String, documentPath: String): HttpUrl =
        resolveApiPath(serverUrl, documentPath)
            ?: throw ArielApiException(0, "INVALID_DOCUMENT_URL", "문서 주소가 올바르지 않습니다")

    private suspend fun savePdf(request: Request, destinationFile: File) =
        execute(documentClient, request) { response ->
            if (!response.isSuccessful) throw response.toApiException()
            response.saveBody(destinationFile)
        }

    /** 서버가 응답하지 못한 요청만 다시 보낸다. HTTP 오류와 저장 실패는 다시 보내도 같다. */
    private suspend fun <T> getDocument(request: Request.Builder, handle: suspend (Response) -> T): T {
        var retries = 0
        while (true) {
            try {
                return execute(documentClient, request.get().build(), handle)
            } catch (failure: IOException) {
                if (failure is DestinationIOException || retries == DOCUMENT_RETRIES) throw failure
                retries++
                delay(DOCUMENT_RETRY_DELAY_MS * retries)
            }
        }
    }

    private suspend fun Response.saveBody(destinationFile: File) {
        val body = body ?: throw IOException("문서 응답이 비어 있습니다")
        val output = try {
            destinationFile.outputStream()
        } catch (failure: IOException) {
            throw DestinationIOException(failure)
        }
        output.use {
            body.byteStream().use { input ->
                val buffer = ByteArray(COPY_CHUNK_SIZE)
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val read = input.read(buffer)
                    if (read < 0) break
                    try {
                        it.write(buffer, 0, read)
                    } catch (failure: IOException) {
                        throw DestinationIOException(failure)
                    }
                }
            }
        }
    }

    override suspend fun registerDevice(
        serverUrl: String,
        deviceName: String,
        model: String?,
        publicKeyBase64: String,
    ): PublicDeviceDto {
        val payload = apiJson.encodeToString(
            RegisterDeviceRequest.serializer(),
            RegisterDeviceRequest(name = deviceName, model = model, publicKey = publicKeyBase64),
        )
        val request = Request.Builder()
            .url(apiUrl(serverUrl, "devices", "register").build())
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, RegisterDeviceResponse.serializer()).device
    }

    override suspend fun getDeviceMe(serverUrl: String, deviceId: String): PublicDeviceDto {
        val request = signedRequest(apiUrl(serverUrl, "devices", "me").build(), deviceId).get().build()
        return requestJson(apiClient, request, DeviceMeResponse.serializer()).device
    }

    override suspend fun updateDeviceName(
        serverUrl: String,
        deviceId: String,
        deviceName: String,
    ): PublicDeviceDto = updateDevicePreferences(
        serverUrl = serverUrl,
        deviceId = deviceId,
        name = deviceName,
    )

    override suspend fun updateDevicePreferences(
        serverUrl: String,
        deviceId: String,
        name: String?,
        directReceiveEnabled: Boolean?,
        fcmToken: String?,
        includeFcmToken: Boolean,
    ): PublicDeviceDto {
        val bodyObject = buildJsonObject {
            if (name != null) put("name", JsonPrimitive(name))
            if (directReceiveEnabled != null) put("directReceiveEnabled", JsonPrimitive(directReceiveEnabled))
            if (includeFcmToken) {
                put("fcmToken", if (fcmToken == null) JsonNull else JsonPrimitive(fcmToken))
            }
        }
        val payload = bodyObject.toString()
        val request = signedRequest(apiUrl(serverUrl, "devices", "me").build(), deviceId)
            .patch(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, DeviceMeResponse.serializer()).device
    }

    override suspend fun listDirectTransferTargets(
        serverUrl: String,
        deviceId: String,
    ): List<DirectTransferTargetDto> {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", "targets").build(), deviceId)
            .get()
            .build()
        return requestJson(apiClient, request, DirectTransferTargetsResponse.serializer()).items
    }

    override suspend fun getDirectStorageStats(
        serverUrl: String,
        deviceId: String,
    ): DirectStorageStatsDto {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", "storage").build(), deviceId)
            .get()
            .build()
        return requestJson(apiClient, request, DirectStorageStatsDto.serializer())
    }

    override suspend fun createDirectTransfer(
        serverUrl: String,
        deviceId: String,
        targetDeviceId: String,
        files: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        onProgress: (TransferProgress) -> Unit,
        sourceBundleId: String?,
        sourceFileIds: List<String>,
        snsSources: List<SnsSourceRef>,
        itemOrder: List<UploadItemOrderEntry>,
    ): CreateDirectTransferResponse {
        val normalizedTarget = targetDeviceId.trim()
        if (normalizedTarget.isEmpty()) {
            throw ArielApiException(400, "TARGET_DEVICE_REQUIRED", "수신 기기를 선택해 주세요")
        }
        val normalizedBundleId = sourceBundleId?.trim()?.takeIf { it.isNotEmpty() }
        val hasSourceFiles = normalizedBundleId != null && sourceFileIds.isNotEmpty()
        if (!hasSourceFiles && files.isEmpty() && snsSources.isEmpty()) {
            throw ArielApiException(400, "EMPTY_DIRECT_TRANSFER", "전송할 파일을 한 개 이상 선택해 주세요")
        }

        val totalBytes = if (files.all { it.sizeBytes >= 0L }) files.sumOf { it.sizeBytes } else -1L
        var transferred = 0L
        val multipart = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .apply {
                addFormDataPart("targetDeviceId", normalizedTarget)
                if (normalizedBundleId != null && sourceFileIds.isNotEmpty()) {
                    addFormDataPart("sourceBundleId", normalizedBundleId)
                    addFormDataPart(
                        "sourceFileIds",
                        apiJson.encodeToString(ListSerializer(String.serializer()), sourceFileIds),
                    )
                }
                addSnsParts(snsSources, itemOrder)
                for (draft in files) {
                    addFormDataPart(
                        "files",
                        multipartFilename(draft.displayName),
                        CountingStreamRequestBody(
                            draft = draft,
                            sourceReader = sourceReader,
                            onBytesWritten = { count ->
                                transferred += count
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                            onComplete = {
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                        ),
                    )
                }
            }
            .build()

        val request = signedRequest(
            apiUrl(serverUrl, "direct-transfers").build(),
            deviceId,
            allowUnsignedMultipart = true,
        ).post(multipart).build()
        return requestJson(transferClient, request, CreateDirectTransferResponse.serializer())
    }

    override suspend fun listPendingDirectTransfers(
        serverUrl: String,
        deviceId: String,
    ): List<DirectTransferDto> {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", "pending").build(), deviceId)
            .get()
            .build()
        return requestJson(apiClient, request, PendingDirectTransfersResponse.serializer()).items
    }

    override suspend fun getDirectTransferInbox(
        serverUrl: String,
        deviceId: String,
    ): DirectTransferInboxResponse {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", "inbox").build(), deviceId)
            .get()
            .build()
        return requestJson(apiClient, request, DirectTransferInboxResponse.serializer())
    }

    override suspend fun getDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
    ): DirectTransferDto {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", transferId).build(), deviceId)
            .get()
            .build()
        return requestJson(apiClient, request, DirectTransferDetailResponse.serializer()).transfer
    }

    override suspend fun downloadDirectTransferFileToCache(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
        expectedSize: Long,
        destinationFile: File,
        onProgress: (Long) -> Unit,
    ): DownloadedCacheFile {
        val url = apiUrl(serverUrl, "direct-transfers", transferId, "files", fileId, "download").build()
        val request = signedRequest(url, deviceId)
            .header("Accept-Encoding", "identity")
            .get()
            .build()

        return execute(transferClient, request) { response ->
            if (!response.isSuccessful) throw response.toApiException()
            val body = response.body ?: throw IOException("직접 전송 파일 응답이 비어 있습니다")
            val parent = destinationFile.parentFile
                ?: throw IOException("임시 캐시 경로를 확인할 수 없습니다")
            if (!parent.exists() && !parent.mkdirs() && !parent.isDirectory) {
                throw IOException("임시 캐시 폴더를 생성할 수 없습니다")
            }

            val partFile = File(parent, "${destinationFile.name}.part")
            if (partFile.exists()) partFile.delete()

            val digest = MessageDigest.getInstance("SHA-256")
            var totalRead = 0L
            try {
                body.byteStream().use { input ->
                    partFile.outputStream().use { output ->
                        val buffer = ByteArray(COPY_CHUNK_SIZE)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val read = input.read(buffer)
                            if (read < 0) break
                            if (read == 0) continue
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            totalRead += read
                            onProgress(totalRead)
                        }
                        output.flush()
                    }
                }
                if (expectedSize >= 0L && totalRead != expectedSize) {
                    throw IOException("직접 전송 파일 크기가 일치하지 않습니다 ($totalRead / $expectedSize)")
                }
                val sha256 = digest.digest().joinToString("") { "%02x".format(it) }
                if (destinationFile.exists() && !destinationFile.delete()) {
                    throw IOException("기존 임시 캐시 파일을 교체할 수 없습니다")
                }
                if (!partFile.renameTo(destinationFile)) {
                    partFile.copyTo(destinationFile, overwrite = true)
                    partFile.delete()
                }
                DownloadedCacheFile(destinationFile, sha256, totalRead)
            } catch (failure: Throwable) {
                partFile.delete()
                destinationFile.delete()
                throw failure
            }
        }
    }

    override suspend fun fetchDirectThumbnailBytes(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
    ): ByteArray? {
        val url = apiUrl(serverUrl, "direct-transfers", transferId, "files", fileId, "thumb").build()
        val request = signedRequest(url, deviceId).get().build()
        return execute(apiClient, request) { response ->
            when {
                response.code == 404 -> null
                !response.isSuccessful -> throw response.toApiException()
                else -> response.body?.bytes() ?: throw IOException("직접 전송 썸네일 응답이 비어 있습니다")
            }
        }
    }

    override suspend fun fetchDirectPreviewBytes(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
        maxBytes: Long,
    ): ByteArray? {
        return when (
            val preview = fetchBoundedBytes(
                url = apiUrl(serverUrl, "direct-transfers", transferId, "files", fileId, "preview").build(),
                deviceId = deviceId,
                maxBytes = maxBytes,
            )
        ) {
            is BoundedFetchResult.Success -> preview.bytes
            BoundedFetchResult.Rejected -> null
            BoundedFetchResult.NotFound -> when (
                val fallback = fetchBoundedBytes(
                    url = apiUrl(serverUrl, "direct-transfers", transferId, "files", fileId, "download").build(),
                    deviceId = deviceId,
                    maxBytes = maxBytes,
                )
            ) {
                is BoundedFetchResult.Success -> fallback.bytes
                BoundedFetchResult.NotFound, BoundedFetchResult.Rejected -> null
            }
        }
    }

    override suspend fun ackDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        verifiedFiles: List<VerifiedFileHash>,
    ): DirectTransferActionResponse {
        val payload = apiJson.encodeToString(
            AckDirectTransferRequest.serializer(),
            AckDirectTransferRequest(verifiedFiles = verifiedFiles),
        )
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", transferId, "ack").build(), deviceId)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, DirectTransferActionResponse.serializer())
    }

    override suspend fun rejectDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
    ): DirectTransferActionResponse {
        val request = signedRequest(apiUrl(serverUrl, "direct-transfers", transferId, "reject").build(), deviceId)
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, DirectTransferActionResponse.serializer())
    }

    override suspend fun probeExternalListener(serverUrl: String): Boolean {
        val base = serverUrl.trim().trimEnd('/').toHttpUrlOrNull() ?: return false
        val url = base.newBuilder()
            .query(null)
            .fragment(null)
            .addPathSegment("healthz")
            .build()
        val request = Request.Builder().url(url).get().build()
        return try {
            execute(probeClient, request) { response ->
                if (!response.isSuccessful) return@execute false
                val text = try {
                    response.peekBody(MAX_PROBE_BODY_BYTES).string()
                } catch (_: IOException) {
                    return@execute false
                }
                val health = try {
                    apiJson.decodeFromString(HealthzResponse.serializer(), text)
                } catch (_: IllegalArgumentException) {
                    return@execute false
                }
                health.ok && health.listener == "external"
            }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            false
        }
    }

    override suspend fun listStorages(serverUrl: String, deviceId: String): StorageListResponse {
        val request = signedRequest(apiUrl(serverUrl, "storages").build(), deviceId).get().build()
        return requestJson(apiClient, request, StorageListResponse.serializer())
    }

    override suspend fun createStorage(
        serverUrl: String,
        deviceId: String,
        name: String,
        maxBytes: Long,
    ): CreateStorageResponse {
        val payload = apiJson.encodeToString(CreateStorageRequest.serializer(), CreateStorageRequest(name, maxBytes))
        val request = signedRequest(apiUrl(serverUrl, "storages").build(), deviceId)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, CreateStorageResponse.serializer())
    }

    override suspend fun updateStorage(
        serverUrl: String,
        deviceId: String,
        storageId: String,
        name: String?,
        maxBytes: Long?,
        confirmEviction: Boolean,
    ): UpdateStorageResponse {
        val payload = apiJson.encodeToString(
            UpdateStorageRequest.serializer(),
            UpdateStorageRequest(name, maxBytes, confirmEviction = if (confirmEviction) true else null),
        )
        val request = signedRequest(apiUrl(serverUrl, "storages", storageId).build(), deviceId)
            .patch(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, UpdateStorageResponse.serializer())
    }

    override suspend fun deleteStorage(serverUrl: String, deviceId: String, storageId: String) {
        val request = signedRequest(apiUrl(serverUrl, "storages", storageId).build(), deviceId)
            .delete(null)
            .build()
        requestUnit(request)
    }

    override suspend fun getEvictions(
        serverUrl: String,
        deviceId: String,
        storageId: String,
        addBytes: Long,
        bundleId: String?,
    ): EvictionDto {
        val url = apiUrl(serverUrl, "storages", storageId, "evictions")
            .addQueryParameter("addBytes", addBytes.toString())
            .apply { if (bundleId != null) addQueryParameter("bundleId", bundleId) }
            .build()
        val request = signedRequest(url, deviceId).get().build()
        return requestJson(apiClient, request, EvictionDto.serializer())
    }

    override suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String) {
        val request = signedRequest(apiUrl(serverUrl, "storages", storageId, "seen").build(), deviceId)
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()
        requestUnit(request)
    }

    override suspend fun listShares(serverUrl: String, deviceId: String): ShareListResponse {
        val request = signedRequest(apiUrl(serverUrl, "shares").build(), deviceId).get().build()
        return requestJson(apiClient, request, ShareListResponse.serializer())
    }

    override suspend fun createShare(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
        expiresInSec: Long,
        maxDownloads: Int?,
        password: String?,
    ): ShareDto {
        // null도 뜻이 있어 생략하지 않는다.
        val body = buildJsonObject {
            put("expiresInSec", JsonPrimitive(expiresInSec))
            put("maxDownloads", JsonPrimitive(maxDownloads))
            put("password", JsonPrimitive(password))
        }
        val request = signedRequest(apiUrl(serverUrl, "bundles", bundleId, "shares").build(), deviceId)
            .post(body.toString().toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, ShareResponse.serializer()).share
    }

    override suspend fun updateShare(
        serverUrl: String,
        deviceId: String,
        shareId: String,
        change: ShareChange,
    ): ShareDto {
        val body = buildJsonObject {
            change.expiresInSec?.let { put("expiresInSec", JsonPrimitive(it)) }
            change.maxDownloads?.let { put("maxDownloads", JsonPrimitive(it.value)) }
            change.password?.let { put("password", JsonPrimitive(it.value)) }
            if (change.resetDownloads) put("resetDownloads", JsonPrimitive(true))
        }
        val request = signedRequest(apiUrl(serverUrl, "shares", shareId).build(), deviceId)
            .patch(body.toString().toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, ShareResponse.serializer()).share
    }

    override suspend fun deleteShare(serverUrl: String, deviceId: String, shareId: String) {
        val request = signedRequest(apiUrl(serverUrl, "shares", shareId).build(), deviceId)
            .delete(null)
            .build()
        requestUnit(request)
    }

    override suspend fun getShareAddress(serverUrl: String, deviceId: String): ShareAddressDto {
        val request = signedRequest(apiUrl(serverUrl, "share-address").build(), deviceId).get().build()
        return requestJson(apiClient, request, ShareAddressDto.serializer())
    }

    override suspend fun checkShareAddress(
        serverUrl: String,
        deviceId: String,
        url: String,
    ): CheckShareAddressResponse {
        val payload = apiJson.encodeToString(CheckShareAddressRequest.serializer(), CheckShareAddressRequest(url))
        val request = signedRequest(apiUrl(serverUrl, "share-address", "check").build(), deviceId)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, CheckShareAddressResponse.serializer())
    }

    override suspend fun useDefaultShareAddress(
        serverUrl: String,
        deviceId: String,
        forgetCustom: Boolean,
    ): ShareAddressDto = patchShareAddress(
        serverUrl,
        deviceId,
        buildJsonObject {
            put("mode", JsonPrimitive("default"))
            if (forgetCustom) put("forgetCustom", JsonPrimitive(true))
        },
    )

    override suspend fun useCustomShareAddress(
        serverUrl: String,
        deviceId: String,
        url: String,
        checkId: String?,
    ): ShareAddressDto = patchShareAddress(
        serverUrl,
        deviceId,
        buildJsonObject {
            put("mode", JsonPrimitive("custom"))
            put("url", JsonPrimitive(url))
            if (checkId != null) put("checkId", JsonPrimitive(checkId))
        },
    )

    private suspend fun patchShareAddress(serverUrl: String, deviceId: String, body: JsonObject): ShareAddressDto {
        val request = signedRequest(apiUrl(serverUrl, "share-address").build(), deviceId)
            .patch(body.toString().toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, ShareAddressDto.serializer())
    }

    override suspend fun listBundles(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        limit: Int,
        offset: Int,
    ): BundleListResponse {
        val url = apiUrl(serverUrl, "bundles")
            .forStorage(storageId)
            .addQueryParameter("limit", limit.toString())
            .addQueryParameter("offset", offset.toString())
            .build()
        val request = signedRequest(url, deviceId).get().build()
        return requestJson(apiClient, request, BundleListResponse.serializer())
    }

    override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto {
        val request = signedRequest(apiUrl(serverUrl, "bundles", bundleId).build(), deviceId).get().build()
        return requestJson(apiClient, request, BundleEnvelope.serializer()).bundle
    }

    override suspend fun uploadBundle(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        title: String?,
        memo: String?,
        files: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        tags: List<String>,
        snsSources: List<SnsSourceRef>,
        itemOrder: List<UploadItemOrderEntry>,
        onProgress: (TransferProgress) -> Unit,
    ): UploadBundleResponse {
        val normalizedTitle = title?.trim().orEmpty()
        if (normalizedTitle.length > TITLE_MAX_LENGTH) {
            throw ArielApiException(400, "TITLE_TOO_LONG", "제목은 ${TITLE_MAX_LENGTH}자까지 입력할 수 있습니다")
        }
        val normalizedMemo = memo?.trim().orEmpty()
        if (normalizedMemo.length > MEMO_MAX_LENGTH) {
            throw ArielApiException(400, "MEMO_TOO_LONG", "메모는 ${MEMO_MAX_LENGTH}자까지 입력할 수 있습니다")
        }
        if (files.isEmpty() && snsSources.isEmpty()) {
            throw ArielApiException(400, "EMPTY_BUNDLE", "업로드할 파일을 한 개 이상 선택해 주세요")
        }

        val totalBytes = if (files.all { it.sizeBytes >= 0L }) files.sumOf { it.sizeBytes } else -1L
        var transferred = 0L
        val multipart = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .apply {
                if (normalizedTitle.isNotEmpty()) addFormDataPart("title", normalizedTitle)
                if (normalizedMemo.isNotEmpty()) addFormDataPart("memo", normalizedMemo)
                if (tags.isNotEmpty()) {
                    addFormDataPart("tags", apiJson.encodeToString(ListSerializer(String.serializer()), tags))
                }
                addSnsParts(snsSources, itemOrder)
                for (draft in files) {
                    addFormDataPart(
                        "files",
                        multipartFilename(draft.displayName),
                        CountingStreamRequestBody(
                            draft = draft,
                            sourceReader = sourceReader,
                            onBytesWritten = { count ->
                                transferred += count
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                            onComplete = {
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                        ),
                    )
                }
            }
            .build()

        val request = signedRequest(
            apiUrl(serverUrl, "bundles").forStorage(storageId).build(),
            deviceId,
            allowUnsignedMultipart = true,
        ).post(multipart).build()
        return requestJson(transferClient, request, UploadBundleResponse.serializer())
    }

    override suspend fun updateBundle(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        bundleId: String,
        title: String,
        memo: String,
        tags: List<String>,
        keepFileIds: List<String>,
        newFiles: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        onProgress: (TransferProgress) -> Unit,
    ): UploadBundleResponse {
        val normalizedTitle = title.trim()
        val normalizedMemo = memo.trim()
        val refusal = when {
            normalizedTitle.length > TITLE_MAX_LENGTH -> "TITLE_TOO_LONG"
            normalizedMemo.length > MEMO_MAX_LENGTH -> "MEMO_TOO_LONG"
            keepFileIds.isEmpty() && newFiles.isEmpty() -> "EMPTY_BUNDLE"
            else -> null
        }
        if (refusal != null) {
            throw ArielApiException(400, refusal, bundleEditErrorMessage(refusal).orEmpty())
        }

        val totalBytes = if (newFiles.all { it.sizeBytes >= 0L }) newFiles.sumOf { it.sizeBytes } else -1L
        var transferred = 0L
        val stringList = ListSerializer(String.serializer())
        val multipart = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .apply {
                // 비운 값도 서버에 반영되도록 네 필드는 빈 값이어도 항상 보낸다.
                addFormDataPart("title", normalizedTitle)
                addFormDataPart("memo", normalizedMemo)
                addFormDataPart("tags", apiJson.encodeToString(stringList, tags))
                addFormDataPart("keepFileIds", apiJson.encodeToString(stringList, keepFileIds))
                for (draft in newFiles) {
                    addFormDataPart(
                        "files",
                        multipartFilename(draft.displayName),
                        CountingStreamRequestBody(
                            draft = draft,
                            sourceReader = sourceReader,
                            onBytesWritten = { count ->
                                transferred += count
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                            onComplete = {
                                onProgress(TransferProgress(draft.displayName, transferred, totalBytes))
                            },
                        ),
                    )
                }
            }
            .build()

        val request = signedRequest(
            apiUrl(serverUrl, "bundles", bundleId).forStorage(storageId).build(),
            deviceId,
            allowUnsignedMultipart = true,
        ).patch(multipart).build()
        return requestJson(
            transferClient,
            request,
            UploadBundleResponse.serializer(),
            describeCode = ::bundleEditErrorMessage,
        )
    }

    /** 서버가 파일을 받기 전에 작업을 확인하므로 파일보다 앞에 넣는다. */
    private fun MultipartBody.Builder.addSnsParts(
        snsSources: List<SnsSourceRef>,
        itemOrder: List<UploadItemOrderEntry>,
    ) {
        if (snsSources.isNotEmpty()) {
            addFormDataPart("snsSources", apiJson.encodeToString(ListSerializer(SnsSourceRef.serializer()), snsSources))
        }
        if (itemOrder.isNotEmpty()) {
            addFormDataPart(
                "itemOrder",
                apiJson.encodeToString(ListSerializer(UploadItemOrderEntry.serializer()), itemOrder),
            )
        }
    }

    override suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String): SnsExtractResponse {
        val payload = apiJson.encodeToString(SnsExtractRequest.serializer(), SnsExtractRequest(url))
        val request = signedRequest(apiUrl(serverUrl, "sns", "extract").build(), deviceId)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(snsClient, request, SnsExtractResponse.serializer())
    }

    private fun snsFileUrl(serverUrl: String, jobId: String, fileId: String, resource: String): HttpUrl =
        apiUrl(serverUrl, "sns", "jobs", jobId, "files", fileId, resource).build()

    override suspend fun downloadSnsStagedFile(
        serverUrl: String,
        deviceId: String,
        jobId: String,
        fileId: String,
        outputFile: File,
        expectedSha256: String?,
        onProgress: (Long) -> Unit,
    ): DownloadedCacheFile {
        val request = signedRequest(snsFileUrl(serverUrl, jobId, fileId, "download"), deviceId)
            .header("Accept-Encoding", "identity")
            .get()
            .build()
        return execute(transferClient, request) { response ->
            if (!response.isSuccessful) throw response.toApiException()
            val body = response.body ?: throw IOException("SNS 파일 응답이 비어 있습니다")
            val announced = response.header("X-File-Sha256")?.trim()?.lowercase()
            if (announced == null || !SHA256_HEX.matches(announced)) {
                throw IOException("SNS 파일의 해시 정보가 없습니다")
            }
            outputFile.parentFile?.mkdirs()
            val digest = MessageDigest.getInstance("SHA-256")
            var totalRead = 0L
            try {
                body.byteStream().use { input ->
                    outputFile.outputStream().use { output ->
                        val buffer = ByteArray(COPY_CHUNK_SIZE)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val read = input.read(buffer)
                            if (read < 0) break
                            if (read == 0) continue
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            totalRead += read
                            onProgress(totalRead)
                        }
                    }
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (actual != announced || (expectedSha256 != null && !actual.equals(expectedSha256, ignoreCase = true))) {
                    throw IOException("SNS 파일 무결성 검증(SHA-256)에 실패했습니다")
                }
                DownloadedCacheFile(outputFile, actual, totalRead)
            } catch (failure: Throwable) {
                outputFile.delete()
                throw failure
            }
        }
    }

    override suspend fun fetchSnsThumbnailBytes(
        serverUrl: String,
        deviceId: String,
        jobId: String,
        fileId: String,
    ): ByteArray? {
        val request = signedRequest(snsFileUrl(serverUrl, jobId, fileId, "thumbnail"), deviceId).get().build()
        return execute(apiClient, request) { response ->
            when {
                response.code == 404 -> null
                !response.isSuccessful -> throw response.toApiException()
                else -> response.body?.bytes() ?: throw IOException("미리보기 응답이 비어 있습니다")
            }
        }
    }

    override suspend fun fetchSnsPreviewBytes(
        serverUrl: String,
        deviceId: String,
        jobId: String,
        fileId: String,
        maxBytes: Long,
    ): ByteArray? {
        val result = fetchBoundedBytes(snsFileUrl(serverUrl, jobId, fileId, "preview"), deviceId, maxBytes)
        return (result as? BoundedFetchResult.Success)?.bytes
    }

    override suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String) {
        val request = signedRequest(apiUrl(serverUrl, "sns", "jobs", jobId).build(), deviceId)
            .delete(null)
            .build()
        requestUnit(request)
    }

    override suspend fun getSnsSessions(serverUrl: String, deviceId: String): SnsSessionsResponse {
        val request = signedRequest(apiUrl(serverUrl, "sns", "sessions").build(), deviceId).get().build()
        return requestJson(apiClient, request, SnsSessionsResponse.serializer())
    }

    override suspend fun saveSnsSession(
        serverUrl: String,
        deviceId: String,
        provider: String,
        session: SnsSessionSaveRequest,
    ): SnsSessionsResponse {
        val payload = apiJson.encodeToString(SnsSessionSaveRequest.serializer(), session)
        val request = signedRequest(apiUrl(serverUrl, "sns", "sessions", provider).build(), deviceId)
            .put(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, SnsSessionsResponse.serializer())
    }

    override suspend fun deleteSnsSession(
        serverUrl: String,
        deviceId: String,
        provider: String,
    ): SnsSessionsResponse {
        val request = signedRequest(apiUrl(serverUrl, "sns", "sessions", provider).build(), deviceId)
            .delete(null)
            .build()
        return requestJson(apiClient, request, SnsSessionsResponse.serializer())
    }

    override suspend fun setBundleBookmark(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
        bookmarked: Boolean,
    ): ToggleBookmarkResponse {
        val payload = apiJson.encodeToString(
            SetBundleBookmarkRequest.serializer(),
            SetBundleBookmarkRequest(bookmarked = bookmarked),
        )
        val request = signedRequest(apiUrl(serverUrl, "bundles", bundleId, "bookmark").build(), deviceId)
            .patch(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, ToggleBookmarkResponse.serializer())
    }

    override suspend fun batchDeleteBundles(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        bundleIds: List<String>,
    ): BatchDeleteBundlesResponse {
        val payload = apiJson.encodeToString(
            BatchDeleteBundlesRequest.serializer(),
            BatchDeleteBundlesRequest(ids = bundleIds),
        )
        val request = signedRequest(apiUrl(serverUrl, "bundles", "batch-delete").forStorage(storageId).build(), deviceId)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return requestJson(apiClient, request, BatchDeleteBundlesResponse.serializer())
    }

    override suspend fun deleteBundle(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
    ): DeleteBundleResponse {
        val request = signedRequest(apiUrl(serverUrl, "bundles", bundleId).build(), deviceId)
            .delete(null)
            .build()
        return requestJson(apiClient, request, DeleteBundleResponse.serializer())
    }

    override suspend fun downloadFile(
        serverUrl: String,
        deviceId: String,
        fileId: String,
        fallbackFileName: String,
        fallbackMimeType: String,
        expectedSize: Long,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SavedFileResult = download(
        url = apiUrl(serverUrl, "files", fileId, "download").build(),
        deviceId = deviceId,
        fallbackFileName = fallbackFileName,
        fallbackMimeType = fallbackMimeType,
        expectedSize = expectedSize,
        destination = destination,
        onProgress = onProgress,
    )

    override suspend fun downloadArchive(
        serverUrl: String,
        deviceId: String,
        bundle: BundleDto,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SavedFileResult {
        val baseName = bundle.title?.trim()?.takeIf { it.isNotEmpty() } ?: "bundle-${bundle.id.take(8)}"
        val fallbackName = if (baseName.endsWith(".zip", ignoreCase = true)) baseName else "$baseName.zip"
        return download(
            url = apiUrl(serverUrl, "bundles", bundle.id, "archive").build(),
            deviceId = deviceId,
            fallbackFileName = fallbackName,
            fallbackMimeType = "application/zip",
            expectedSize = -1L,
            destination = destination,
            onProgress = onProgress,
        )
    }

    override suspend fun downloadAllFiles(
        serverUrl: String,
        deviceId: String,
        bundle: BundleDto,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SaveAllReport {
        val files = bundle.files.sortedBy { it.sortOrder }
        val totalBytes = files.sumOf { it.size }
        val savedNames = mutableListOf<String>()
        val failedFiles = mutableListOf<Pair<String, String>>()
        var processedBytes = 0L
        var reportedBytes = 0L

        fun report(label: String, bytes: Long) {
            reportedBytes = maxOf(reportedBytes, bytes)
            onProgress(TransferProgress(label, reportedBytes, totalBytes))
        }

        for (file in files) {
            currentCoroutineContext().ensureActive()
            try {
                val saved = downloadFile(
                    serverUrl = serverUrl,
                    deviceId = deviceId,
                    fileId = file.id,
                    fallbackFileName = file.originalName,
                    fallbackMimeType = file.mimeType,
                    expectedSize = file.size,
                    destination = destination,
                    onProgress = { progress ->
                        report(file.originalName, processedBytes + minOf(progress.bytesTransferred, file.size))
                    },
                )
                savedNames += saved.fileName
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (failure: ArielApiException) {
                if (failure.stopsBatchDownload()) throw failure
                failedFiles += file.originalName to failure.message
            } catch (failure: IOException) {
                if (savedNames.isEmpty() && failedFiles.isEmpty() &&
                    failure !is java.io.FileNotFoundException &&
                    failure !is DestinationIOException
                ) {
                    throw failure
                }
                failedFiles += file.originalName to (failure.message ?: "파일을 다운로드하지 못했습니다")
            } catch (failure: Exception) {
                failedFiles += file.originalName to (failure.message ?: "파일을 다운로드하지 못했습니다")
            }
            processedBytes += file.size
            report(file.originalName, processedBytes)
        }

        return SaveAllReport(
            totalCount = files.size,
            savedCount = savedNames.size,
            savedNames = savedNames,
            failedFiles = failedFiles,
        )
    }

    override suspend fun fetchThumbnailBytes(
        serverUrl: String,
        deviceId: String,
        fileId: String,
    ): ByteArray? {
        val request = signedRequest(apiUrl(serverUrl, "files", fileId, "thumb").build(), deviceId).get().build()
        return execute(apiClient, request) { response ->
            when {
                response.code == 404 -> null
                !response.isSuccessful -> throw response.toApiException()
                else -> response.body?.bytes() ?: throw IOException("미리보기 응답이 비어 있습니다")
            }
        }
    }

    private sealed interface BoundedFetchResult {
        data class Success(val bytes: ByteArray) : BoundedFetchResult
        data object NotFound : BoundedFetchResult
        data object Rejected : BoundedFetchResult
    }

    override suspend fun fetchFilePreviewBytes(
        serverUrl: String,
        deviceId: String,
        fileId: String,
        maxBytes: Long,
    ): ByteArray? {
        // Prefer the lightweight /preview endpoint (1600px WebP for static images, original
        // stream for animated GIF/WebP), falling back to /download only when /preview returns 404.
        return when (
            val preview = fetchBoundedBytes(
                url = apiUrl(serverUrl, "files", fileId, "preview").build(),
                deviceId = deviceId,
                maxBytes = maxBytes,
            )
        ) {
            is BoundedFetchResult.Success -> preview.bytes
            BoundedFetchResult.Rejected -> null
            BoundedFetchResult.NotFound -> when (
                val fallback = fetchBoundedBytes(
                    url = apiUrl(serverUrl, "files", fileId, "download").build(),
                    deviceId = deviceId,
                    maxBytes = maxBytes,
                )
            ) {
                is BoundedFetchResult.Success -> fallback.bytes
                BoundedFetchResult.NotFound, BoundedFetchResult.Rejected -> null
            }
        }
    }

    private suspend fun fetchBoundedBytes(
        url: HttpUrl,
        deviceId: String,
        maxBytes: Long,
    ): BoundedFetchResult {
        val request = signedRequest(url, deviceId)
            .header("Accept-Encoding", "identity")
            .get()
            .build()
        return execute(transferClient, request) { response ->
            when {
                response.code == 404 -> BoundedFetchResult.NotFound
                !response.isSuccessful -> throw response.toApiException()
                else -> {
                    val body = response.body ?: return@execute BoundedFetchResult.Rejected
                    val declaredLength = body.contentLength()
                    if (declaredLength > maxBytes) return@execute BoundedFetchResult.Rejected
                    val output = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(32 * 1024)
                    var total = 0L
                    body.byteStream().use { stream ->
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val read = stream.read(buffer)
                            if (read < 0) break
                            total += read
                            if (total > maxBytes) return@execute BoundedFetchResult.Rejected
                            output.write(buffer, 0, read)
                        }
                    }
                    val bytes = output.toByteArray()
                    if (bytes.isEmpty()) BoundedFetchResult.Rejected else BoundedFetchResult.Success(bytes)
                }
            }
        }
    }

    override suspend fun checkAppUpdate(
        serverUrl: String,
        deviceId: String,
    ): AppUpdateCheckResponse {
        val request = signedRequest(apiUrl(serverUrl, "app", "update").build(), deviceId).get().build()
        return requestJson(apiClient, request, AppUpdateCheckResponse.serializer())
    }

    override suspend fun downloadAppUpdateApk(
        serverUrl: String,
        deviceId: String,
        expectedSha256: String,
        expectedSize: Long,
        destinationFile: File,
        onProgress: (TransferProgress) -> Unit,
    ): File {
        val normalizedExpectedSha = expectedSha256.trim().lowercase()
        if (normalizedExpectedSha.length != 64 || !normalizedExpectedSha.all { it in '0'..'9' || it in 'a'..'f' }) {
            throw IOException("업데이트 APK 해시 정보가 올바르지 않습니다")
        }

        val request = signedRequest(apiUrl(serverUrl, "app", "update", "apk").build(), deviceId)
            .header("Accept-Encoding", "identity")
            .get()
            .build()

        return execute(transferClient, request) { response ->
            if (!response.isSuccessful) throw response.toApiException()
            val body = response.body ?: throw IOException("업데이트 APK 응답이 비어 있습니다")
            val contentLength = body.contentLength()
            val totalBytes = when {
                contentLength > 0L -> contentLength
                expectedSize > 0L -> expectedSize
                else -> -1L
            }

            val parent = destinationFile.parentFile
                ?: throw IOException("업데이트 저장 경로를 확인할 수 없습니다")
            if (!parent.exists() && !parent.mkdirs()) {
                throw IOException("업데이트 캐시 폴더를 생성할 수 없습니다")
            }

            val partFile = File(parent, "${destinationFile.name}.part")
            if (partFile.exists()) partFile.delete()

            val digest = MessageDigest.getInstance("SHA-256")
            var totalRead = 0L
            try {
                body.byteStream().use { input ->
                    partFile.outputStream().use { output ->
                        val buffer = ByteArray(COPY_CHUNK_SIZE)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val read = input.read(buffer)
                            if (read < 0) break
                            if (read == 0) continue
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            totalRead += read
                            onProgress(TransferProgress(destinationFile.name, totalRead, totalBytes))
                        }
                        output.flush()
                    }
                }

                if (expectedSize > 0L && totalRead != expectedSize) {
                    throw IOException("다운로드된 APK 크기가 일치하지 않습니다")
                }

                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                if (actualSha != normalizedExpectedSha) {
                    throw IOException("다운로드된 APK 무결성 검증(SHA-256)에 실패했습니다")
                }

                if (destinationFile.exists() && !destinationFile.delete()) {
                    throw IOException("기존 임시 APK 파일을 교체할 수 없습니다")
                }
                if (!partFile.renameTo(destinationFile)) {
                    partFile.copyTo(destinationFile, overwrite = true)
                    partFile.delete()
                }
                destinationFile
            } catch (failure: Throwable) {
                partFile.delete()
                throw failure
            }
        }
    }

    private suspend fun download(
        url: HttpUrl,
        deviceId: String,
        fallbackFileName: String,
        fallbackMimeType: String,
        expectedSize: Long,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SavedFileResult {
        val request = signedRequest(url, deviceId)
            .header("Accept-Encoding", "identity")
            .get()
            .build()
        return execute(transferClient, request) { response ->
            if (!response.isSuccessful) throw response.toApiException()
            val body = response.body ?: throw IOException("다운로드 응답이 비어 있습니다")

            val fileName = DownloadFilenameHelper.sanitizeDownloadFilename(
                DownloadFilenameHelper.parseContentDispositionFilename(response.header("Content-Disposition")),
                fallback = DownloadFilenameHelper.sanitizeDownloadFilename(fallbackFileName),
            )
            val mimeType = body.contentType()?.let { "${it.type}/${it.subtype}" }
                ?: fallbackMimeType.ifBlank { OCTET_STREAM }
            val contentLength = body.contentLength()
            val totalBytes = if (contentLength >= 0L) contentLength else expectedSize
            var reported = 0L

            body.byteStream().use { stream ->
                try {
                    destination.saveStream(fileName, mimeType, contentLength, stream) { bytes ->
                        reported = maxOf(reported, bytes)
                        onProgress(TransferProgress(fileName, reported, totalBytes))
                    }
                } catch (failure: IOException) {
                    if (failure is java.io.FileNotFoundException) throw failure
                    throw DestinationIOException(failure)
                }
            }
        }
    }

    private fun apiUrl(serverUrl: String, vararg segments: String): HttpUrl.Builder {
        val base = serverUrl.trim().trimEnd('/').toHttpUrlOrNull()
            ?: throw ArielApiException(0, "INVALID_SERVER_URL", "서버 주소 형식이 올바르지 않습니다")
        val builder = base.newBuilder()
            .query(null)
            .fragment(null)
            .addPathSegment("api")
            .addPathSegment("v1")
        segments.forEach { builder.addPathSegment(it) }
        return builder
    }

    /** 서버가 알려 준 상대 경로의 주소. 서버의 API가 아니면 null이다. */
    private fun resolveApiPath(serverUrl: String, path: String): HttpUrl? {
        val origin = apiUrl(serverUrl).build()
        return origin.resolve(path)?.takeIf { it.isSignableApi(origin) }
    }

    private fun HttpUrl.Builder.forStorage(storageId: String?): HttpUrl.Builder =
        if (storageId == null) this else addQueryParameter("storageId", storageId)

    private fun signedRequest(
        url: HttpUrl,
        deviceId: String,
        allowUnsignedMultipart: Boolean = false,
    ): Request.Builder =
        Request.Builder()
            .url(url)
            .tag(DeviceAuthTag::class.java, DeviceAuthTag(deviceId, allowUnsignedMultipart))

    private suspend fun <T> requestJson(
        client: OkHttpClient,
        request: Request,
        serializer: KSerializer<T>,
        describeCode: (String) -> String? = ::apiErrorMessage,
        json: Json = apiJson,
    ): T = execute(client, request) { response ->
        if (!response.isSuccessful) throw response.toApiException(describeCode)
        val text = response.body?.string().orEmpty()
        try {
            json.decodeFromString(serializer, text)
        } catch (_: IllegalArgumentException) {
            throw ArielApiException(response.code, "INVALID_RESPONSE", "서버 응답을 해석할 수 없습니다")
        }
    }

    /** 성공 응답의 내용을 쓰지 않는 요청. */
    private suspend fun requestUnit(request: Request) = execute(apiClient, request) { response ->
        if (!response.isSuccessful) throw response.toApiException()
    }

    /** 코루틴이 취소되면 진행 중인 Call도 취소해 블로킹 읽기와 쓰기를 즉시 중단한다. */
    private suspend fun <T> execute(
        client: OkHttpClient,
        request: Request,
        handle: suspend (Response) -> T,
    ): T = coroutineScope {
        val call = client.newCall(request)
        val watcher = launch(ioDispatcher, start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            withContext(ioDispatcher) {
                call.execute().use { handle(it) }
            }
        } catch (failure: Throwable) {
            // 취소 때문에 발생한 IOException은 CancellationException으로 전달한다.
            currentCoroutineContext().ensureActive()
            throw failure
        } finally {
            watcher.cancel()
        }
    }

    private fun Response.toApiException(
        describeCode: (String) -> String? = ::apiErrorMessage,
    ): ArielApiException {
        val text = try {
            peekBody(MAX_ERROR_BODY_BYTES).string()
        } catch (_: IOException) {
            ""
        }
        val error = try {
            apiJson.decodeFromString(ApiErrorEnvelope.serializer(), text).error
        } catch (_: IllegalArgumentException) {
            null
        }
        return ArielApiException(
            statusCode = code,
            code = error?.code ?: "HTTP_$code",
            message = error?.let { describeCode(it.code) ?: it.message }
                ?: "서버 요청에 실패했습니다 (HTTP $code)",
            details = error?.details,
        )
    }

    private fun ArielApiException.stopsBatchDownload(): Boolean =
        statusCode == 401 ||
            statusCode == 429 ||
            (statusCode == 403 && (code == "DEVICE_PENDING" || code == "DEVICE_REVOKED")) ||
            (statusCode == 404 && (code == "BUNDLE_NOT_FOUND" || code == "NOT_FOUND" || code == "HTTP_404")) ||
            (statusCode == 405 && code == "HTTP_405") ||
            code == "INVALID_RESPONSE" ||
            statusCode in 300..399 ||
            (statusCode in listOf(502, 503, 504) && code != "AUTH_CAPACITY_EXCEEDED")

    private fun multipartFilename(displayName: String): String {
        val safe = buildString(displayName.length) {
            for (char in displayName) {
                append(if (char.isISOControl() || char == '"' || char == '\\') '_' else char)
            }
        }
        return safe.ifBlank { "file" }
    }
}
