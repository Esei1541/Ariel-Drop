import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { desktop, isDesktop, type DesktopFile } from '../desktop/bridge';
import { useHasFinePointer, useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { Filigree } from './Decor';
import { Icon } from './Icon';

export interface FilePickerHandle {
  open: () => void;
}

interface FilePickerProps {
  ref: Ref<FilePickerHandle>;
  testIdPrefix: 'upload-' | 'direct-' | 'edit-';
  disabled: boolean;
  onFiles: (files: (File | DesktopFile)[]) => void;
}

/**
 * Hidden file inputs. Opening goes straight to the system picker on PC, and through a sheet that
 * chooses between every file and photos on mobile. The desktop app opens its own picker.
 */
export function FilePicker({ ref, testIdPrefix, disabled, onFiles }: FilePickerProps) {
  const isMobile = useIsMobileViewport();
  const hasFinePointer = useHasFinePointer();
  const useSheet = isMobile && !hasFinePointer;
  const [sheetOpen, setSheetOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    open: () => {
      if (disabled) return;
      if (isDesktop) {
        void desktop.pickFiles().then((files) => {
          if (files.length > 0) onFiles(files);
        });
      } else if (useSheet) setSheetOpen(true);
      else fileInputRef.current?.click();
    },
  }));

  useEffect(() => {
    if (!useSheet || disabled) setSheetOpen(false);
  }, [useSheet, disabled]);

  useEffect(() => {
    if (!sheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheetOpen]);

  const input = (kind: 'file' | 'media') => (
    <input
      ref={kind === 'file' ? fileInputRef : mediaInputRef}
      type="file"
      accept={kind === 'media' ? 'image/*,video/*' : undefined}
      multiple
      hidden
      disabled={disabled}
      data-testid={`${testIdPrefix}${kind}-input`}
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (files.length > 0) onFiles(files);
      }}
    />
  );

  return (
    <>
      {input('file')}
      {input('media')}
      {sheetOpen &&
        createPortal(
          <div
            className="sheet-backdrop"
            data-testid={`${testIdPrefix}picker-sheet-backdrop`}
            role="dialog"
            aria-modal="true"
            aria-label="어떤 파일을 올릴래요?"
            onClick={(event) => {
              if (event.target === event.currentTarget) setSheetOpen(false);
            }}
          >
            <div className="sheet-panel" data-testid={`${testIdPrefix}picker-sheet`}>
              <div className="sheet-handle" />
              <div className="sheet-title" data-testid={`${testIdPrefix}sheet-title`}>
                어떤 파일을 올릴래요?
              </div>
              <div className="sheet-tiles">
                <button
                  type="button"
                  className="menu-tile tile-royal"
                  data-testid={`${testIdPrefix}sheet-file-card`}
                  onClick={() => {
                    setSheetOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  <Filigree stroke="rgba(255,248,224,0.55)" />
                  <Icon name="fileText" size={24} />
                  <span className="caption">FILES</span>
                  <span className="title">파일</span>
                </button>
                <button
                  type="button"
                  className="menu-tile tile-pearl"
                  data-testid={`${testIdPrefix}sheet-photo-card`}
                  onClick={() => {
                    setSheetOpen(false);
                    mediaInputRef.current?.click();
                  }}
                >
                  <Filigree stroke="rgba(206,162,78,0.45)" />
                  <span className="text-[#9e6d17]">
                    <Icon name="fileImage" size={24} />
                  </span>
                  <span className="caption text-[#9e6c18]">PHOTOS</span>
                  <span className="title">사진</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
