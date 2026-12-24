import { useState, type ReactNode } from 'react';
import { imageSrc } from '../desktop/bridge';
import {
  extractExtensionLabel,
  formatBytes,
  formatVideoDuration,
  isVideoMimeType,
} from '../utils/format';
import { fileIconName, Icon } from './Icon';

interface FileCardProps {
  id: string | number;
  testIdPrefix?: string;
  name: string;
  size: number;
  mimeType: string;
  thumbnailUrl: string | null;
  /** Length of a video, shown on its picture. */
  durationSec?: number | null;
  /** Opens the preview. Omitted for files that cannot be previewed. */
  onPreview?: () => void;
  /** Shows the picture although it cannot be opened now. */
  previewLocked?: boolean;
  /** Marks a newly picked file in the bundle edit screen. */
  isNew?: boolean;
  /** Marks an existing file staged for deletion until the bundle edit is saved. */
  markedForDelete?: boolean;
  action?: ReactNode;
}

export function FileCard({
  id,
  testIdPrefix = '',
  name,
  size,
  mimeType,
  thumbnailUrl,
  durationSec,
  onPreview,
  previewLocked = false,
  isNew = false,
  markedForDelete = false,
  action,
}: FileCardProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const markedClass = !isNew && markedForDelete ? ' marked-delete' : '';
  const isVideo = isVideoMimeType(mimeType, name);
  const duration = isVideo ? formatVideoDuration(durationSec) : null;
  const newBadge = isNew ? <span className="file-badge-new">New</span> : null;

  const previewButton = onPreview && (
    <button
      type="button"
      className="file-preview-btn"
      data-testid={`${testIdPrefix}file-preview-btn-${id}`}
      aria-label={`${name} 미리보기`}
      onClick={onPreview}
    />
  );

  if ((onPreview || previewLocked) && thumbnailUrl && thumbnailUrl !== failedUrl) {
    return (
      <li
        className={`file-block photo${isVideo ? ' video' : ''}${markedClass}`}
        data-testid={`${testIdPrefix}file-block-${id}`}
      >
        <img
          src={imageSrc(thumbnailUrl)}
          alt={name}
          loading="lazy"
          draggable={false}
          onError={() => setFailedUrl(thumbnailUrl)}
        />
        {newBadge}
        {isVideo && (
          <span className="video-play-badge" data-testid={`${testIdPrefix}video-badge-${id}`}>
            <Icon name="play" size={17} />
          </span>
        )}
        {duration !== null && (
          <span className="video-duration-pill" data-testid={`${testIdPrefix}video-duration-${id}`}>
            {duration}
          </span>
        )}
        {previewButton}
        <div className="photo-scrim">
          <div className="min-w-0 flex-1">
            <div className="name" title={name}>
              {name}
            </div>
            <div className="size">{formatBytes(size)}</div>
          </div>
          {action}
        </div>
      </li>
    );
  }

  const extSpan = (
    <span className="doc-ext" data-testid={`${testIdPrefix}file-ext-${id}`}>
      {extractExtensionLabel(name)}
    </span>
  );

  return (
    <li
      className={`file-block doc${markedClass}`}
      data-testid={`${testIdPrefix}file-block-${id}`}
    >
      {previewButton}
      <div className="doc-top">
        <div className="doc-icon-box">
          <Icon name={fileIconName(mimeType, name)} size={18} />
        </div>
        {newBadge ? (
          <div className="doc-top-meta">
            {newBadge}
            {extSpan}
          </div>
        ) : (
          extSpan
        )}
      </div>
      <div className="doc-name" title={name}>
        {name}
      </div>
      <div className="doc-bottom">
        <span className="doc-size">{formatBytes(size)}</span>
        {action}
      </div>
    </li>
  );
}
