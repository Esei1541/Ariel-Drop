use serde::Serialize;
use serde_json::Value;

pub type Result<T> = std::result::Result<T, ArielError>;

/// An error the screens can show. `status` is 0 when no server answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct ArielError {
    pub status: u16,
    pub code: String,
    pub message: String,
    /// Numbers the server gives along with some codes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl ArielError {
    pub fn local(code: &str, message: impl Into<String>) -> Self {
        Self { status: 0, code: code.into(), message: message.into(), details: None }
    }

    pub fn network() -> Self {
        Self::local("NETWORK_ERROR", "네트워크 오류가 발생했습니다")
    }

    pub fn canceled() -> Self {
        Self::local("UPLOAD_ABORTED", "취소했습니다")
    }

    /// Wording of the Android app for the same answers.
    pub fn http(status: u16, code: impl Into<String>) -> Self {
        let code = code.into();
        let message = match status {
            401 if code == "TIMESTAMP_EXPIRED" => {
                "기기 시간이 서버와 60초 이상 차이 나 인증이 만료됐습니다 (401)".into()
            }
            401 => "기기 인증에 실패했습니다 (401)".into(),
            403 if code == "DEVICE_PENDING" => "기기 승인이 필요합니다 (403)".into(),
            403 => "접근 권한이 없습니다 (403)".into(),
            404 => "대상을 찾을 수 없습니다 (404)".into(),
            413 => "용량 제한을 초과했습니다 (413)".into(),
            429 => "요청이 너무 많습니다. 잠시 후 다시 시도하세요 (429)".into(),
            _ => format!("서버 오류가 발생했습니다 ({status})"),
        };
        Self { status, code, message, details: None }
    }

    pub fn is_network(&self) -> bool {
        self.code == "NETWORK_ERROR"
    }

    /// Whether the same host may serve the app on another port.
    pub(crate) fn may_be_wrong_port(&self) -> bool {
        // These come from the server itself, some of them for trouble that a service further on has.
        if self.code.starts_with("SNS_") {
            return false;
        }
        self.is_network()
            || self.code == "INVALID_RESPONSE"
            || matches!(self.status, 300..=399)
            || (self.status == 404 && matches!(self.code.as_str(), "NOT_FOUND" | "HTTP_404"))
            || (self.status == 405 && self.code == "HTTP_405")
            || (matches!(self.status, 502..=504)
                && !matches!(self.code.as_str(), "AUTH_CAPACITY_EXCEEDED" | "DOCUMENT_CONVERSION_UNAVAILABLE"))
    }

    /// The server does not hold the transfer any more, or will never accept this copy of it.
    pub(crate) fn is_final_for_transfer(&self) -> bool {
        matches!(self.status, 404 | 409 | 410)
    }
}

impl From<reqwest::Error> for ArielError {
    fn from(_: reqwest::Error) -> Self {
        Self::network()
    }
}
