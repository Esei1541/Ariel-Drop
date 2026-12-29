/** Shown while the server fetches the media of a link. Compact below files that are there already. */
export function SnsLoadingBox({
  compact = false,
  onCancel,
}: {
  compact?: boolean;
  onCancel: () => void;
}) {
  return (
    <div
      className={`empty-dashed-box sns-box ${compact ? 'compact' : ''}`}
      role="status"
      data-testid="sns-loading"
    >
      <div aria-hidden="true" className="direct-spinner device-load-spinner" />
      <div className="empty-dashed-label">SNS 미디어를 불러오는 중이에요...</div>
      <button
        type="button"
        className="ariel-btn pearl small"
        data-testid="sns-cancel-btn"
        onClick={onCancel}
      >
        취소
      </button>
    </div>
  );
}
