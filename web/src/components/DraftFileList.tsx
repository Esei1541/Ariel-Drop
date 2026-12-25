import type { useDraftFiles } from '../hooks/useDraftFiles';
import { formatBytes } from '../utils/format';
import { FileCard } from './FileCard';
import { FileRail } from './FileRail';
import { Icon } from './Icon';

interface DraftFileListProps {
  testIdPrefix: 'upload-' | 'direct-';
  draft: ReturnType<typeof useDraftFiles>;
  /** Shows the files without any control that changes the list. */
  readOnly?: boolean;
  onRemove: (id: number) => void;
  onClear: () => void;
}

export function DraftFileList({
  testIdPrefix,
  draft,
  readOnly = false,
  onRemove,
  onClear,
}: DraftFileListProps) {
  return (
    <div data-testid={`${testIdPrefix}file-list`}>
      <div className="meta-row">
        <div className="meta-left">
          <span>{draft.items.length}개</span>
          <span>{formatBytes(draft.totalBytes)}</span>
        </div>
        <button
          type="button"
          className="clear-link"
          data-testid={`${testIdPrefix}clear-btn`}
          disabled={readOnly}
          onClick={onClear}
        >
          전체 비우기
        </button>
      </div>
      <DraftFileRail
        testIdPrefix={testIdPrefix}
        draft={draft}
        onRemove={readOnly ? undefined : onRemove}
      />
    </div>
  );
}

export function DraftFileRail({
  testIdPrefix,
  draft,
  onRemove,
}: Pick<DraftFileListProps, 'testIdPrefix' | 'draft'> & { onRemove?: (id: number) => void }) {
  return (
    <FileRail testId={`${testIdPrefix}file-rail`} itemCount={draft.items.length}>
      {draft.items.map(({ id, file, previewUrl, isImage, isVideo, documentKind, durationSec }) => (
        <FileCard
          key={id}
          id={id}
          testIdPrefix={testIdPrefix}
          name={file.name}
          size={file.size}
          mimeType={file.type || 'application/octet-stream'}
          thumbnailUrl={previewUrl}
          durationSec={durationSec}
          onPreview={isImage || isVideo || documentKind ? () => draft.openPreview(id) : undefined}
          action={
            onRemove && (
              <button
                type="button"
                className="remove-circle"
                data-rail-no-drag="true"
                data-testid={`${testIdPrefix}remove-btn-${id}`}
                aria-label={`${file.name} 제거`}
                title="목록에서 제거"
                onClick={() => onRemove(id)}
              >
                <Icon name="x" size={13} />
              </button>
            )
          }
        />
      ))}
    </FileRail>
  );
}
