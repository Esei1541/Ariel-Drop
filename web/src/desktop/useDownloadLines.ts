import { useEffect, useRef } from 'react';
import type { ArielExpression } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import type { DesktopDownload } from './bridge';

const START: Record<DesktopDownload['kind'], WebDialogueAction> = {
  file: 'dlOne',
  zip: 'dlZip',
  all: 'dlAll',
};

function startLine({ kind, name, fileCount }: DesktopDownload): string {
  if (kind === 'zip') return 'ZIP 파일 다운로드를 시작했어요.';
  return kind === 'all'
    ? `${fileCount}개의 파일 다운로드를 시작했어요.`
    : `${name} 다운로드를 시작했어요.`;
}

/** Lets Ariel tell about downloads of the desktop app, whatever screen is open by then. */
export function useDownloadLines(
  downloads: DesktopDownload[] | undefined,
  onTriggerDialogue: (action: WebDialogueAction) => void,
  onAnnounceStatus: (text: string, expr?: ArielExpression) => void,
): void {
  /** Whether each known download still ran. Null until the app told its state. */
  const knownRef = useRef<Map<string, boolean> | null>(null);
  useEffect(() => {
    if (!downloads) return;
    const known = knownRef.current;
    knownRef.current = new Map(downloads.map(({ id, running }) => [id, running]));
    if (known === null) return;
    for (const download of downloads) {
      const { id, kind, name, running, savedCount } = download;
      if (!known.has(id)) {
        onTriggerDialogue(START[kind]);
        if (running) onAnnounceStatus(startLine(download), 'smile');
      }
      if (!running && known.get(id) !== false && savedCount > 0) {
        onAnnounceStatus(
          kind === 'all' ? `${savedCount}개의 파일을 저장했어요.` : `${name} 저장했어요.`,
          'smile',
        );
      }
    }
  }, [downloads, onAnnounceStatus, onTriggerDialogue]);
}
