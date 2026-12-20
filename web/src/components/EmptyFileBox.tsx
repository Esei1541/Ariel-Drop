import type { IconName } from './Icon';
import { Icon } from './Icon';

interface EmptyFileBoxProps {
  icon?: IconName;
  text: string;
  testId?: string;
  /** Makes the box a button that opens the file picker. */
  onPick?: () => void;
}

export function EmptyFileBox({ icon = 'fileImage', text, testId, onPick }: EmptyFileBoxProps) {
  const content = (
    <>
      <span className="empty-dashed-icon">
        <Icon name={icon} size={20} />
      </span>
      <span className={`empty-dashed-text ${onPick ? 'pick' : ''}`}>{text}</span>
    </>
  );
  if (!onPick) {
    return (
      <div className="empty-dashed-box" style={{ cursor: 'default' }} data-testid={testId}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="empty-dashed-box"
      data-testid={testId}
      data-swipe="true"
      onClick={onPick}
    >
      {content}
    </button>
  );
}
