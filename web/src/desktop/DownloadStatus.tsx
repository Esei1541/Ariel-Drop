import { useState } from 'react';
import { Icon } from '../components/Icon';
import { formatBytes, getStoragePercent } from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopDownload } from './bridge';

/** How a download goes and, once it ended, where its files are. */
export function DownloadStatus({ download }: { download: DesktopDownload }) {
  const [openError, setOpenError] = useState<string | null>(null);
  const { id, kind, name, fileCount, moved, total, savedCount, failedCount } = download;

  if (download.running) {
    const percent = Math.round(getStoragePercent(moved, total));
    const label = kind === 'all' ? `파일 ${fileCount}개` : name;
    return (
      <div className="dl-status" data-testid={`download-status-${id}`}>
        <div className="progress-block">
          <div className="progress-row">
            <span className="dl-label">
              <span className="dl-name" title={label}>
                {label}
              </span>
              {total > 0 && <span>{percent}%</span>}
            </span>
            <span className="sub">
              {total > 0 ? `${formatBytes(moved)} / ${formatBytes(total)}` : formatBytes(moved)}
            </span>
          </div>
          <div
            className="gauge-track"
            role="progressbar"
            aria-label={`${label} 다운로드 진행률`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={total > 0 ? percent : undefined}
          >
            <div
              className={`gauge-fill ${total > 0 ? '' : 'unknown'}`}
              style={total > 0 ? { width: `${percent}%` } : undefined}
            />
          </div>
        </div>
        <button
          type="button"
          className="ariel-btn pearl"
          onClick={() => void desktop.cancelDownload(id)}
        >
          취소
        </button>
      </div>
    );
  }

  const showInFolder = async () => {
    setOpenError(null);
    try {
      await desktop.showDownload(id);
    } catch (err) {
      setOpenError(desktopErrorMessage(err));
    }
  };

  return (
    <div className="dl-ended">
      {savedCount > 0 && (
        <div className="dl-status" data-testid={`download-status-${id}`}>
          <span className="dl-folder">
            <Icon name="folder" size={18} />
          </span>
          <div className="dl-saved">
            <div className="dl-saved-label">저장 위치</div>
            <div className="dl-saved-path" title={download.location ?? undefined}>
              {download.location}
            </div>
          </div>
          <button type="button" className="ariel-btn pearl" onClick={() => void showInFolder()}>
            폴더 열기
          </button>
        </div>
      )}
      {failedCount > 0 && (
        <div role="alert" className="notice-banner rose dl-failed">
          <span className="dl-name">{kind === 'all' ? `파일 ${failedCount}개` : name}</span>
          <span>{download.error}</span>
        </div>
      )}
      {openError !== null && (
        <div role="alert" className="notice-banner rose dl-failed">
          <span className="dl-name">{name}</span>
          <span>{openError}</span>
        </div>
      )}
    </div>
  );
}
