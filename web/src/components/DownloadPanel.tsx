import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ApiClientError,
  batchDeleteBundles,
  fetchShareAddress,
  toggleBundleBookmark,
} from '../api/client';
import type { ArielExpression } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import {
  desktop,
  desktopErrorMessage,
  isDesktop,
  type DesktopDownload,
} from '../desktop/bridge';
import { DownloadStatus } from '../desktop/DownloadStatus';
import { useDismiss } from '../hooks/useDismiss';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import type { BundleDto, FileDto, StorageStats } from '../types/api';
import {
  countTags,
  EMPTY_BUNDLE_QUERY,
  isFilteredQuery,
  matchesBundleQuery,
  type BundleQuery,
} from '../utils/bundleQuery';
import { isPreviewableFile } from '../document/documentTypes';
import { formatBytes, formatDateTime } from '../utils/format';
import { AlertDialog } from './AlertDialog';
import { DownloadSearchBar, type DownloadSearchBarHandle } from './DownloadSearchBar';
import { FileCard } from './FileCard';
import { FileRail } from './FileRail';
import { Icon } from './Icon';
import { LightboxModal } from './LightboxModal';
import { ListCenter } from './ListCenter';
import { PanelFrame } from './PanelFrame';
import type { DownloadPanelProps } from './panelTypes';
import { CreateShareDialog } from './ShareDialog';
import { StorageTitle } from './StoragePicker';

const SAVE_ALL_INTERVAL_MS = 200;

function triggerFileDownload(file: FileDto) {
  const anchor = document.createElement('a');
  anchor.href = file.downloadUrl;
  anchor.download = file.originalName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface BundleCardProps {
  bundle: BundleDto;
  downloads: DesktopDownload[];
  /** Set while bundles are picked for deletion. The whole card then only toggles its pick. */
  picking: { selected: boolean; disabled: boolean; onToggle: () => void } | null;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onSearchTag: (tag: string) => void;
  onEditBundle?: (bundle: BundleDto) => void;
  onDirectTransferBundle?: (bundle: BundleDto) => void;
  onBundleUpdated?: (bundle: BundleDto, nextStorage: StorageStats) => void;
  onOpenShareSettings?: () => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

function BundleCard({
  bundle,
  downloads,
  picking,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onSearchTag,
  onEditBundle,
  onDirectTransferBundle,
  onBundleUpdated,
  onOpenShareSettings,
  onTriggerDialogue,
  onAnnounceStatus,
}: BundleCardProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [bookmarking, setBookmarking] = useState(false);
  /** `asking` for the address of the links, without which a link cannot be made. */
  const [sharing, setSharing] = useState<'asking' | 'form' | 'no-address' | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [menuUp, setMenuUp] = useState(false);
  const moreWrapRef = useRef<HTMLSpanElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useDismiss(menuOpen, moreWrapRef, onCloseMenu);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuUp(false);
      return;
    }
    const menu = moreMenuRef.current;
    const wrap = moreWrapRef.current;
    if (!menu || !wrap) return;
    const container = wrap.closest('.pc-panel-scroll, .inner-scroll');
    const cRect = container
      ? container.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };
    const wRect = wrap.getBoundingClientRect();
    const mHeight = menu.getBoundingClientRect().height;
    const spaceBelow = cRect.bottom - wRect.bottom - 8;
    const spaceAbove = wRect.top - cRect.top - 8;
    setMenuUp(spaceBelow < mHeight + 4 && spaceAbove > spaceBelow);
  }, [menuOpen]);

  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const closePreview = useCallback(() => setPreviewFileId(null), []);

  const heading = bundle.title ?? formatDateTime(bundle.createdAt);
  const mediaFiles = bundle.files.filter((file) =>
    isPreviewableFile(file),
  );
  const previewIndex = mediaFiles.findIndex((file) => file.id === previewFileId);

  /** The desktop app asks for the place and downloads by itself. A browser follows the link. */
  const saveInApp = async (
    files: { path: string; name: string; size: number | null }[],
    all = false,
  ) => {
    setActionError(null);
    try {
      await desktop.download(bundle.id, files, all);
    } catch (err) {
      setActionError(desktopErrorMessage(err));
    }
  };
  const appFile = (file: FileDto) => ({
    path: file.downloadUrl,
    name: file.originalName,
    size: file.size,
  });

  const saveAll = async () => {
    if (isDesktop) {
      if (bundle.files.length === 0) return;
      setSavingAll(true);
      await saveInApp(bundle.files.map(appFile), true);
      setSavingAll(false);
      return;
    }
    onTriggerDialogue('dlAll');
    clearTimers();
    if (bundle.files.length === 0) return;
    onAnnounceStatus?.(`${bundle.files.length}개의 파일 다운로드를 시작했어요.`, 'smile');
    setSavingAll(true);
    timersRef.current = bundle.files.map((file, index) =>
      window.setTimeout(() => {
        triggerFileDownload(file);
        if (index === bundle.files.length - 1) {
          timersRef.current = [];
          setSavingAll(false);
        }
      }, index * SAVE_ALL_INTERVAL_MS),
    );
  };

  const toggleBookmark = async () => {
    setBookmarking(true);
    setActionError(null);
    try {
      const res = await toggleBundleBookmark(bundle.id, !bundle.bookmarked);
      onBundleUpdated?.(res.bundle, res.storage);
      onAnnounceStatus?.(
        res.bundle.bookmarked ? '자동 정리에서 제외해 뒀어요.' : '북마크를 해제했어요.',
        res.bundle.bookmarked ? 'smile' : 'default',
      );
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : '북마크를 바꾸지 못했습니다.');
    } finally {
      setBookmarking(false);
    }
  };

  const openShare = async () => {
    setSharing('asking');
    setActionError(null);
    try {
      setSharing((await fetchShareAddress()).url === null ? 'no-address' : 'form');
    } catch (err) {
      setSharing(null);
      setActionError(
        err instanceof ApiClientError ? err.message : '외부 공유 주소를 확인하지 못했습니다.',
      );
    }
  };

  const startFileDownload = (file: FileDto) => {
    if (isDesktop) {
      void saveInApp([appFile(file)]);
      return;
    }
    onTriggerDialogue('dlOne');
    onAnnounceStatus?.(`${file.originalName} 다운로드를 시작했어요.`, 'smile');
  };

  const cardClass = [
    picking ? `delete-selectable ${picking.selected ? 'selected-for-delete' : ''}` : '',
    menuOpen ? 'menu-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      className={`inner-card bundle-card ${cardClass}`}
      data-testid={`bundle-card-${bundle.id}`}
      onClick={picking && !picking.disabled ? picking.onToggle : undefined}
    >
      {/* A click on the check reaches the card, which toggles the pick. */}
      {picking && (
        <button
          type="button"
          role="checkbox"
          aria-checked={picking.selected}
          aria-label={`${heading} 선택`}
          className={`bundle-select-check ${picking.selected ? 'selected' : ''}`}
          data-testid={`bundle-select-${bundle.id}`}
          disabled={picking.disabled}
        >
          {picking.selected && <Icon name="check" size={13} strokeWidth={2.6} />}
        </button>
      )}

      <div className="bundle-card-content">
        <div className="flex items-center justify-between gap-2">
          <h2 className="bundle-title">{heading}</h2>
          {picking ? (
            bundle.bookmarked && (
              <span className="bundle-corner">
                <span
                  className="bundle-bookmark-mark"
                  role="img"
                  aria-label="북마크됨"
                  data-testid={`bundle-bookmark-mark-${bundle.id}`}
                >
                  <Icon name="bookmarkFilled" size={14} />
                </span>
              </span>
            )
          ) : (
            <span className="bundle-corner-actions">
              <button
                type="button"
                className={`icon-btn-frameless bookmark-btn ${bundle.bookmarked ? 'on' : ''}`}
                data-testid={`bundle-bookmark-btn-${bundle.id}`}
                aria-label="북마크"
                aria-pressed={bundle.bookmarked}
                title={bundle.bookmarked ? '북마크 해제' : '북마크'}
                disabled={bookmarking}
                onClick={() => void toggleBookmark()}
              >
                <Icon name={bundle.bookmarked ? 'bookmarkFilled' : 'bookmark'} size={17} />
              </button>
              <span className="bundle-more-wrap" ref={moreWrapRef}>
                <button
                  type="button"
                  className={`icon-btn-frameless more-btn ${menuOpen ? 'open' : ''}`}
                  data-testid={`bundle-more-btn-${bundle.id}`}
                  aria-label="더보기"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  title="더보기"
                  onClick={onToggleMenu}
                >
                  <Icon name="moreVertical" size={17} />
                </button>
                {menuOpen && (
                  <div
                    ref={moreMenuRef}
                    className={`bundle-more-menu ${menuUp ? 'up' : ''}`}
                    role="menu"
                    aria-label="묶음 작업 메뉴"
                    data-testid={`bundle-more-menu-${bundle.id}`}
                  >
                    <button
                      type="button"
                      className="bundle-more-item"
                      role="menuitem"
                      data-testid={`bundle-edit-btn-${bundle.id}`}
                      onClick={() => {
                        onCloseMenu();
                        onEditBundle?.(bundle);
                      }}
                    >
                      <Icon name="pencil" size={15} />
                      <span>수정</span>
                    </button>
                    <button
                      type="button"
                      className="bundle-more-item"
                      role="menuitem"
                      data-testid={`bundle-share-btn-${bundle.id}`}
                      disabled={sharing === 'asking'}
                      onClick={() => {
                        onCloseMenu();
                        void openShare();
                      }}
                    >
                      <Icon name="link" size={15} />
                      <span>외부 공유</span>
                    </button>
                    <button
                      type="button"
                      className="bundle-more-item"
                      role="menuitem"
                      data-testid={`bundle-direct-btn-${bundle.id}`}
                      onClick={() => {
                        onCloseMenu();
                        onDirectTransferBundle?.(bundle);
                      }}
                    >
                      <Icon name="send" size={15} />
                      <span>직접 전송</span>
                    </button>
                  </div>
                )}
              </span>
            </span>
          )}
        </div>

        <div className="bundle-meta">
          {bundle.title !== null && <span>{formatDateTime(bundle.createdAt)}</span>}
          <span>{bundle.fileCount}개</span>
          <span>{formatBytes(bundle.totalSize)}</span>
        </div>
        {bundle.memo && <p className="bundle-memo">{bundle.memo}</p>}
        {bundle.tags.length > 0 && (
          <div className="bundle-tags" data-testid={`bundle-tags-${bundle.id}`}>
            {bundle.tags.map((tag) =>
              picking ? (
                <span key={tag} className="tag-chip">
                  #{tag}
                </span>
              ) : (
                <button
                  key={tag}
                  type="button"
                  className="tag-chip tag-chip-btn"
                  aria-label={`${tag} 태그로 검색`}
                  onClick={() => onSearchTag(tag)}
                >
                  #{tag}
                </button>
              ),
            )}
          </div>
        )}

        {actionError !== null && (
          <div role="alert" className="notice-banner rose mb-3">
            {actionError}
          </div>
        )}

        {bundle.files.length > 0 && (
          <FileRail testId={`bundle-file-rail-${bundle.id}`} itemCount={bundle.files.length}>
            {bundle.files.map((file) => {
              const isMedia = isPreviewableFile(file);
              return (
                <FileCard
                  key={file.id}
                  id={file.id}
                  name={file.originalName}
                  size={file.size}
                  mimeType={file.mimeType}
                  thumbnailUrl={file.thumbnailUrl}
                  durationSec={file.durationSec}
                  onPreview={isMedia && !picking ? () => setPreviewFileId(file.id) : undefined}
                  previewLocked={isMedia && picking !== null}
                  action={
                    picking ? undefined : (
                      <a
                        className="dl-circle"
                        href={file.downloadUrl}
                        download={file.originalName}
                        data-testid={`file-download-link-${file.id}`}
                        aria-label={`${file.originalName} 다운로드`}
                        title="다운로드"
                        onClick={(event) => {
                          if (isDesktop) event.preventDefault();
                          startFileDownload(file);
                        }}
                      >
                        <Icon name="download" size={13} />
                      </a>
                    )
                  }
                />
              );
            })}
          </FileRail>
        )}

        {downloads.map((download) => (
          <DownloadStatus key={download.id} download={download} />
        ))}

        {!picking && (
          <div className="bundle-actions" data-testid={`bundle-actions-${bundle.id}`}>
            <a
              className="ariel-btn royal"
              href={bundle.archiveUrl}
              download
              data-testid={`bundle-zip-link-${bundle.id}`}
              onClick={(event) => {
                if (!isDesktop) {
                  onTriggerDialogue('dlZip');
                  onAnnounceStatus?.('ZIP 파일 다운로드를 시작했어요.', 'smile');
                  return;
                }
                event.preventDefault();
                const name = (bundle.title ?? `bundle-${bundle.id.slice(0, 8)}`).replace(
                  /\.zip$/i,
                  '',
                );
                void saveInApp([{ path: bundle.archiveUrl, name: `${name}.zip`, size: null }]);
              }}
            >
              ZIP으로 다운로드
            </a>
            <button
              type="button"
              className="ariel-btn pearl"
              data-testid={`bundle-save-all-btn-${bundle.id}`}
              disabled={
                savingAll || downloads.some(({ kind, running }) => kind === 'all' && running)
              }
              onClick={() => void saveAll()}
            >
              한 번에 다운로드
            </button>
          </div>
        )}

        {sharing === 'form' && (
          <CreateShareDialog
            bundle={bundle}
            onAddressMissing={() => setSharing('no-address')}
            onClose={() => setSharing(null)}
          />
        )}
        {sharing === 'no-address' && (
          <AlertDialog
            link
            title="외부 공유 주소를 먼저 정해 주세요"
            confirmLabel="설정"
            onConfirm={() => onOpenShareSettings?.()}
            onCancel={() => setSharing(null)}
          />
        )}

        {previewIndex >= 0 && (
          <LightboxModal
            files={mediaFiles}
            initialIndex={previewIndex}
            onClose={closePreview}
            onDownloadFile={startFileDownload}
            renderStatus={(file) => {
              const latest = downloads.filter(
                ({ kind, source }) => kind === 'file' && source === file.downloadUrl,
              );
              return latest
                .slice(-1)
                .map((item) => <DownloadStatus key={item.id} download={item} />);
            }}
          />
        )}
      </div>
    </article>
  );
}

const NOTHING_SELECTED: ReadonlyMap<string, boolean> = new Map();

export function DownloadPanel({
  storages = [],
  storage = null,
  onPickStorage,
  bundles,
  totalBundles,
  totalBundleCount = totalBundles,
  loading,
  loadingMore,
  errorMessage,
  onBackHome,
  onTriggerDialogue,
  onAnnounceStatus,
  onRefresh,
  onLoadMore,
  query: controlledQuery,
  onQueryChange,
  resultQuery,
  tagCounts,
  onEditBundle,
  onDirectTransferBundle,
  onBundleUpdated,
  onBundlesDeleted,
  onOpenShareSettings,
  notice,
  downloads = [],
}: DownloadPanelProps) {
  const isMobile = useIsMobileViewport();
  const [localQuery, setLocalQuery] = useState<BundleQuery>(EMPTY_BUNDLE_QUERY);
  const query = controlledQuery ?? localQuery;
  const [deleteMode, setDeleteMode] = useState(false);
  const [openMenuBundleId, setOpenMenuBundleId] = useState<string | null>(null);
  /** Picked bundles with their bookmark. They stay picked while another search hides them. */
  const [selectedMap, setSelectedMap] = useState(NOTHING_SELECTED);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const searchBarRef = useRef<DownloadSearchBarHandle>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const searchedByServer = onQueryChange !== undefined;
  const visible = searchedByServer
    ? bundles
    : bundles.filter((bundle) => matchesBundleQuery(bundle, query));
  /** The search the visible bundles are the result of. */
  const answered = (searchedByServer && resultQuery) || query;
  const suggestedTags =
    (searchedByServer && tagCounts) ||
    countTags(bundles.filter((bundle) => !query.bookmarkOnly || bundle.bookmarked));

  const changeQuery = (changes: Partial<BundleQuery>) => {
    const next = { ...query, ...changes };
    if (controlledQuery === undefined) setLocalQuery(next);
    onQueryChange?.(next);
  };

  /** Reloading a search without results keeps the search bar in its place. */
  const firstLoad = loading && bundles.length === 0 && !isFilteredQuery(query);
  const headerLocked = loading || totalBundleCount === 0;

  const leaveDeleteMode = () => {
    setDeleteMode(false);
    setSelectedMap(NOTHING_SELECTED);
    setDeleteError(null);
  };

  const enterDeleteMode = () => {
    setOpenMenuBundleId(null);
    setSelectedMap(NOTHING_SELECTED);
    setDeleteError(null);
    setDeleteMode(true);
    onTriggerDialogue('enterDeleteMode');
  };

  const cancelDeleteMode = () => {
    leaveDeleteMode();
    onTriggerDialogue('cancelDelete');
  };

  const toggleSelected = (bundle: BundleDto) =>
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (!next.delete(bundle.id)) next.set(bundle.id, bundle.bookmarked);
      return next;
    });

  const allVisibleSelected =
    visible.length > 0 && visible.every((bundle) => selectedMap.has(bundle.id));

  const toggleAllVisible = () =>
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const bundle of visible) {
        if (allVisibleSelected) next.delete(bundle.id);
        else next.set(bundle.id, bundle.bookmarked);
      }
      return next;
    });

  const selectedCount = selectedMap.size;
  const selectedBookmarkCount = [...selectedMap.values()].filter(Boolean).length;

  const confirmDelete = async () => {
    if (deletingRef.current || selectedMap.size === 0) return;
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    const ids = [...selectedMap.keys()];
    try {
      const res = await batchDeleteBundles(ids, storage?.id);
      // Picks the server did not know were already gone, so they leave the list as well.
      onBundlesDeleted(ids, res.storage);
      if (!mountedRef.current) return;
      leaveDeleteMode();
      onTriggerDialogue('doneDelete');
    } catch (err) {
      setDeleteError(err instanceof ApiClientError ? err.message : '묶음을 삭제하지 못했습니다.');
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const deleteHeader = (
    <div className="delete-mode-head" data-testid="delete-mode-head">
      <button
        type="button"
        className="delete-cancel-link"
        data-testid="delete-mode-cancel-btn"
        disabled={deleting}
        onClick={cancelDeleteMode}
      >
        취소
      </button>
      <h1 className={isMobile ? 'inner-title' : 'pc-panel-title'}>삭제하기</h1>
      <button
        type="button"
        className="select-all-link"
        data-testid="select-all-btn"
        disabled={deleting || visible.length === 0}
        onClick={toggleAllVisible}
      >
        {allVisibleSelected ? '선택 해제' : '전체 선택'}
      </button>
    </div>
  );

  const deleteBar = (
    <div className="bundle-delete-bar" data-testid="bundle-delete-bar">
      <div className={`bundle-delete-panel ${isMobile ? 'frosted-panel' : ''}`}>
        {deleteError !== null && (
          <div role="alert" className="notice-banner rose">
            {deleteError}
          </div>
        )}
        {selectedBookmarkCount > 0 && (
          <div className="delete-bookmark-note" data-testid="delete-bookmark-note">
            <Icon name="bookmarkFilled" size={13} />
            <span>북마크 {selectedBookmarkCount}개 포함</span>
          </div>
        )}
        <button
          type="button"
          className="ariel-btn rose-strong"
          data-testid="bulk-delete-confirm-btn"
          disabled={selectedCount === 0 || deleting}
          onClick={() => void confirmDelete()}
        >
          {selectedCount > 0 ? `${selectedCount}개 삭제 확인` : '삭제 확인'}
        </button>
      </div>
    </div>
  );

  const headerActions = (
    <>
      <button
        type="button"
        className="icon-btn-frameless bulk-delete-btn"
        data-testid="bulk-delete-mode-btn"
        aria-label="일괄 삭제"
        title="일괄 삭제"
        disabled={headerLocked}
        onClick={enterDeleteMode}
      >
        <Icon name="trash" size={18} />
      </button>
      <button
        type="button"
        className={`icon-btn-frameless bookmark-filter-btn ${query.bookmarkOnly ? 'on' : ''}`}
        data-testid="bookmark-filter-btn"
        aria-label="북마크만 보기"
        aria-pressed={query.bookmarkOnly}
        title="북마크만 보기"
        disabled={headerLocked}
        onClick={() => changeQuery({ bookmarkOnly: !query.bookmarkOnly })}
      >
        <Icon name={query.bookmarkOnly ? 'bookmarkFilled' : 'bookmark'} size={18} />
      </button>
    </>
  );

  /** Everything loaded was deleted or filtered away, and the next bundles are on their way. */
  const awaitingRest = searchedByServer && visible.length === 0 && totalBundles > 0;

  const center = () => {
    if (notice || visible.length > 0 || errorMessage !== null) return null;
    if (firstLoad || awaitingRest) {
      return <ListCenter loading title="목록을 불러오는 중이에요..." testId="download-loading" />;
    }
    if (totalBundleCount > 0 && answered.q.trim() !== '') {
      return (
        <ListCenter title="검색 결과가 없어요" testId="download-no-results">
          <button
            type="button"
            className="ariel-btn pearl"
            data-testid="search-reset-btn"
            onClick={() => 
              changeQuery({ q: '', category: 'all', searchTags: [], searchSlots: [''] })
            }
          >
            검색 초기화
          </button>
        </ListCenter>
      );
    }
    if (totalBundleCount > 0 && answered.bookmarkOnly) {
      return (
        <ListCenter title="북마크된 파일 묶음이 없어요" testId="download-no-bookmarks">
          <button
            type="button"
            className="ariel-btn pearl"
            data-testid="show-all-btn"
            onClick={() => changeQuery({ bookmarkOnly: false })}
          >
            전체 보기
          </button>
        </ListCenter>
      );
    }
    return <ListCenter title="저장된 파일 묶음이 없어요" testId="download-empty" />;
  };
  const centerView = center();

  const listed = new Set(visible.map((bundle) => bundle.id));
  return (
    <PanelFrame
      testId="download-panel"
      title="다운로드"
      beside={<StorageTitle storages={storages} storage={storage} onPick={onPickStorage} />}
      onBackHome={onBackHome}
      onRefresh={() => void onRefresh()}
      refreshing={loading}
      headerActions={headerActions}
      headerReplacement={deleteMode ? deleteHeader : undefined}
      beforeScroll={
        !notice &&
        !firstLoad &&
        totalBundleCount > 0 && (
          <DownloadSearchBar
            ref={searchBarRef}
            query={query}
            tags={suggestedTags}
            onChange={changeQuery}
          />
        )
      }
      mobileFooter={deleteMode && deleteBar}
      pcFooter={deleteMode && deleteBar}
    >
      {errorMessage !== null && (
        <div role="alert" className="notice-banner rose">
          {errorMessage}
        </div>
      )}

      {downloads
        .filter((download) => !listed.has(download.bundleId))
        .map((download) => (
          <DownloadStatus key={download.id} download={download} />
        ))}

      {visible.map((bundle) => (
        <BundleCard
          key={bundle.id}
          bundle={bundle}
          downloads={downloads.filter((download) => download.bundleId === bundle.id)}
          picking={
            deleteMode
              ? {
                  selected: selectedMap.has(bundle.id),
                  disabled: deleting,
                  onToggle: () => toggleSelected(bundle),
                }
              : null
          }
          menuOpen={!deleteMode && openMenuBundleId === bundle.id}
          onToggleMenu={() =>
            setOpenMenuBundleId((prev) => (prev === bundle.id ? null : bundle.id))
          }
          onCloseMenu={() =>
            setOpenMenuBundleId((prev) => (prev === bundle.id ? null : prev))
          }
          onSearchTag={(tag) => searchBarRef.current?.searchTag(tag)}
          onEditBundle={onEditBundle}
          onDirectTransferBundle={onDirectTransferBundle}
          onBundleUpdated={onBundleUpdated}
          onOpenShareSettings={onOpenShareSettings}
          onTriggerDialogue={onTriggerDialogue}
          onAnnounceStatus={onAnnounceStatus}
        />
      ))}

      {notice}
      {centerView}

      {centerView === null && bundles.length < totalBundles && (
        <button
          type="button"
          className="ariel-btn pearl w-full"
          data-testid="download-load-more-btn"
          disabled={loading || loadingMore}
          onClick={() => void onLoadMore()}
        >
          더 보기
        </button>
      )}
    </PanelFrame>
  );
}
