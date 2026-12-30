import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preloadCharacterAssets, type ArielExpression, type DialogueEntry } from './assets/ariel';
import {
  fetchBundles,
  fetchDevices,
  fetchStorages,
  fetchTags,
  markStorageSeen,
} from './api/client';
import {
  DialogueEngine,
  STORAGE_HIGH_RATIO,
  type WebDialogueAction,
} from './character/dialogueEngine';
import {
  MobileLobbyCharacter,
  MobilePortraitDock,
  PcCharacterStage,
} from './components/CharacterStage';
import { MobileRings, PcRings } from './components/Decor';
import { BundleEditPanel } from './components/BundleEditPanel';
import { DevicesPanel } from './components/DevicesPanel';
import { DirectTransferPanel } from './components/DirectTransferPanel';
import { DownloadPanel } from './components/DownloadPanel';
import { MobileTitleBar, PcHeader } from './components/HeaderBar';
import { MobileLobbyTop, PcLobbyCorner, PcLobbyPanel } from './components/LobbyView';
import type { ActiveView } from './components/panelTypes';
import { TransferPanel } from './components/TransferPanel';
import { UploadPanel } from './components/UploadPanel';
import { VideoSettingsContext } from './components/VideoControls';
import { WebSettingsPanel } from './components/WebSettingsPanel';
import {
  desktop,
  isChoosingPlace,
  isDesktop,
  onDesktopEvent,
  type DesktopFile,
  type DesktopState,
  type ExternalIntakeBatch,
  type ExternalIntakeMode,
} from './desktop/bridge';
import { ConnectionPanel } from './desktop/ConnectionPanel';
import { DesktopStatusPill, UnapprovedCard } from './desktop/DeskFrame';
import { ReceivePanel } from './desktop/ReceivePanel';
import { SettingsPanel } from './desktop/SettingsPanel';
import { useDesktopState } from './desktop/useDesktop';
import { useDownloadLines } from './desktop/useDownloadLines';
import { useIsMobileViewport } from './hooks/useIsMobileViewport';
import type {
  BundleDto,
  PublicDeviceDto,
  StorageDto,
  StorageListResponse,
  StorageStats,
  TagCountDto,
} from './types/api';
import {
  bundleQueryParams,
  EMPTY_BUNDLE_QUERY,
  isFilteredQuery,
  isSameBundleList,
  type BundleQuery,
} from './utils/bundleQuery';
import { withRo } from './utils/format';
import { readSelectedStorage, saveSelectedStorage } from './utils/storages';

const PAGE_LIMIT = 50;
/** Pause in typing after which the search is sent. */
const SEARCH_DEBOUNCE_MS = 150;
const STATUS_DIALOGUE_DURATION_MS = 4000;
const LOBBY_AUTO_DIALOGUE_MS = 10000;

const WEB_SETTINGS_LINE: DialogueEntry = {
  expr: 'default',
  text: '딱히 바쁜 건 없지만, 용건이 있으면 말해요.',
};

/** What Ariel says in the lobby of the desktop app until the server approved this computer. */
const LOCKED_LOBBY_LINES: Record<Exclude<DesktopState['status'], 'APPROVED'>, DialogueEntry> = {
  UNREGISTERED: { expr: 'default', text: '내 도움이 필요해요? 그럼 먼저 서버에 연결해둬요.' },
  PENDING: { expr: 'default', text: '어라, 아직 통과가 안 됐네요. 먼저 기기 승인부터 해 둬요.' },
  REVOKED: { expr: 'default', text: '차단된 기기인데요. ...내가 아는 당신 맞나요?' },
};

const DESKTOP_VIEWS: Record<string, ActiveView> = {
  '/connection': 'connection',
  '/receive': 'receive',
};

/** Screens of the desktop app with the narrower speech bubble of its design. */
const DESK_ONLY_VIEWS = new Set<ActiveView>([
  'lobby',
  'settings',
  'connection',
  'receive',
  'transfers',
]);
/** Screens a missed transfer does not replace: files may be getting picked, or one is shown. */
const KEPT_ON_FOCUS = new Set<ActiveView>([
  'upload',
  'edit',
  'direct',
  'receive',
  'transfers',
]);

/** Whether a screen has to stay shut because the server did not approve this computer. */
function isShut(view: ActiveView, state: DesktopState | null): boolean {
  return (
    isDesktop &&
    state !== null &&
    state.status !== 'APPROVED' &&
    view !== 'lobby' &&
    view !== 'connection'
  );
}

function isDownloadOrEdit(view: ActiveView): boolean {
  return view === 'download' || view === 'edit';
}

/** Screens on which another storage can be picked until the lobby opens again. */
function isStorageScreen(view: ActiveView): boolean {
  return view === 'upload' || isDownloadOrEdit(view);
}

function isStorageHigh(storage: StorageStats | null): boolean {
  return (
    storage !== null &&
    storage.maxBytes > 0 &&
    storage.usedBytes / storage.maxBytes >= STORAGE_HIGH_RATIO
  );
}

/** Screens with a tag field, which suggests the tags of the server. */
function isTagForm(view: ActiveView): boolean {
  return view === 'upload' || view === 'edit';
}

function viewFromPathname(pathname: string): ActiveView {
  if (isDesktop && DESKTOP_VIEWS[pathname]) return DESKTOP_VIEWS[pathname];
  if (pathname === '/upload') return 'upload';
  if (pathname === '/download') return 'download';
  if (pathname === '/devices') return 'devices';
  if (pathname === '/direct') return 'direct';
  if (pathname === '/settings') return 'settings';
  if (pathname === '/transfers') return 'transfers';
  return 'lobby';
}

function pathnameForView(view: ActiveView): string {
  if (view === 'lobby') return '/';
  if (view === 'edit') return '/download';
  return `/${view}`;
}

function historyIndex(): number {
  const state = window.history.state as { index?: number } | null;
  return state?.index ?? 0;
}

export function App() {
  const isMobile = useIsMobileViewport();
  const desktopState = useDesktopState();
  const desktopRef = useRef<DesktopState | null>(null);
  desktopRef.current = desktopState;
  /** The desktop app can only ask for shared files once the server approved this computer. */
  const canLoad = !isDesktop || desktopState?.status === 'APPROVED';
  const locked = desktopState !== null && !canLoad;
  const serverUrl = desktopState?.serverUrl;
  const [receiveId, setReceiveId] = useState<string | null>(null);
  /** Transfers the receive screen already showed. */
  const offeredRef = useRef<Set<string>>(new Set());
  /** Receive screen to open next: a given transfer, or the oldest one that waits for an answer. */
  const [receiveRequest, setReceiveRequest] = useState<{ id: string | null } | null>(
    isDesktop ? { id: null } : null,
  );
  /** Picked files are on the screen, which leaving it would drop. */
  const [hasDraft, setHasDraft] = useState(false);
  const hasDraftRef = useRef(hasDraft);
  hasDraftRef.current = hasDraft;
  const [activeView, setActiveView] = useState<ActiveView>(() =>
    typeof window !== 'undefined' ? viewFromPathname(window.location.pathname) : 'lobby',
  );
  const activeViewRef = useRef<ActiveView>(activeView);
  activeViewRef.current = activeView;
  /** While a direct transfer runs, only its cancel button may leave the screen. */
  const directSendingRef = useRef(false);
  const uploadingRef = useRef(false);
  const externalIntakeSeqRef = useRef(0);
  const [externalUpload, setExternalUpload] = useState<{
    id: number;
    files: DesktopFile[];
  } | null>(null);
  const [externalDirect, setExternalDirect] = useState<{
    id: number;
    files: DesktopFile[];
  } | null>(null);
  const latestExternalModeRef = useRef<ExternalIntakeMode | null>(null);
  const hasPendingExternalRef = useRef(false);
  hasPendingExternalRef.current = externalUpload !== null || externalDirect !== null;
  /** Place of the current entry in the session history, so that a blocked move can be undone. */
  const historyIndexRef = useRef(historyIndex());
  /** Skips the synthetic popstate emitted when UI cancel/save pops the edit history entry. */
  const skipNextPopStateRef = useRef(false);
  /** Browser back from a download screen entered right after upload always lands on the lobby. */
  const returnLobbyOnBackRef = useRef(false);
  const [storages, setStorages] = useState<StorageListResponse | null>(null);
  const storagesRef = useRef(storages);
  storagesRef.current = storages;
  const [storagesFailed, setStoragesFailed] = useState(false);
  /** Counts the requests for the storages, so that a slow one cannot bring old numbers back. */
  const storagesGenerationRef = useRef(0);
  /** Counts the storages marked as seen, and when each one was the last time. */
  const seenCountRef = useRef(0);
  const seenAtRef = useRef(new Map<string, number>());
  /** Storage picked in the lobby, which this browser or computer remembers. */
  const selectedStorageRef = useRef<string | null>(null);
  /** Storage picked on the upload or download screen, until the lobby opens again. */
  const viewStorageRef = useRef<string | null>(null);
  /** The storage on the screen. */
  const [storageId, setStorageId] = useState<string | null>(null);
  const storageIdRef = useRef(storageId);
  storageIdRef.current = storageId;
  const storage = storages?.items.find(({ id }) => id === storageId) ?? null;
  const storageRef = useRef<StorageDto | null>(null);
  storageRef.current = storage;
  const initialStorageHighCheckedRef = useRef(false);
  const [bundles, setBundles] = useState<BundleDto[]>([]);
  /** Bundles the current search found, loaded or not. */
  const [totalBundles, setTotalBundles] = useState(0);
  /** All bundles of the server, whatever is searched. */
  const [unfilteredTotal, setUnfilteredTotal] = useState(0);
  /** What the download screen looks for right now. */
  const [downloadQuery, setDownloadQuery] = useState<BundleQuery>(EMPTY_BUNDLE_QUERY);
  const bundleQueryRef = useRef<BundleQuery>(EMPTY_BUNDLE_QUERY);
  /** The settings open for the address of the links, which the download screen lacked. */
  const [focusShareAddress, setFocusShareAddress] = useState(false);
  const [editingBundle, setEditingBundle] = useState<BundleDto | null>(null);
  const [directSourceBundle, setDirectSourceBundle] = useState<BundleDto | null>(null);
  const directSourceBundleRef = useRef<BundleDto | null>(null);
  directSourceBundleRef.current = directSourceBundle;
  /** What `bundles` is the answer to. */
  const [loadedQuery, setLoadedQuery] = useState<BundleQuery>(EMPTY_BUNDLE_QUERY);
  const loadedQueryRef = useRef(loadedQuery);
  loadedQueryRef.current = loadedQuery;
  const searchTimerRef = useRef<number | null>(null);
  const [tagCounts, setTagCounts] = useState<TagCountDto[] | null>(null);
  const tagsGenerationRef = useRef(0);
  /** All tags of the server for the forms, whatever the download screen filters. */
  const [allTagCounts, setAllTagCounts] = useState<TagCountDto[]>([]);
  const allTagsGenerationRef = useRef(0);
  const [bundlesLoading, setBundlesLoading] = useState(true);
  const bundlesLoadingRef = useRef(bundlesLoading);
  bundlesLoadingRef.current = bundlesLoading;
  const [bundlesLoadingMore, setBundlesLoadingMore] = useState(false);
  const [bundlesError, setBundlesError] = useState<string | null>(null);
  const bundlesRef = useRef<BundleDto[]>([]);
  bundlesRef.current = bundles;
  const bundlesErrorRef = useRef<string | null>(null);
  bundlesErrorRef.current = bundlesError;
  /** Counts the loads of the list, so that a slow one cannot replace the result of a newer one. */
  const bundlesGenerationRef = useRef(0);

  const [devices, setDevices] = useState<PublicDeviceDto[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);

  const dialogueEngineRef = useRef(new DialogueEngine());
  const [dialogue, setDialogue] = useState<DialogueEntry>(() => {
    const initialView =
      typeof window !== 'undefined' ? viewFromPathname(window.location.pathname) : 'lobby';
    if (initialView === 'upload') return dialogueEngineRef.current.pickAction('enterUpload');
    if (initialView === 'download') return dialogueEngineRef.current.pickAction('enterDownload');
    return dialogueEngineRef.current.pickAmbient();
  });
  const dialogueRef = useRef<DialogueEntry>(dialogue);
  dialogueRef.current = dialogue;
  const fallbackDialogueRef = useRef<DialogueEntry | null>(null);
  const statusRevertTimerRef = useRef<number | null>(null);
  const [dialogueTimerEpoch, setDialogueTimerEpoch] = useState(0);

  const clearStatusRevert = useCallback(() => {
    if (statusRevertTimerRef.current !== null) {
      window.clearTimeout(statusRevertTimerRef.current);
      statusRevertTimerRef.current = null;
    }
    fallbackDialogueRef.current = null;
  }, []);

  useEffect(() => clearStatusRevert, [clearStatusRevert]);

  const triggerDialogue = useCallback(
    (action: WebDialogueAction) => {
      clearStatusRevert();
      const next = dialogueEngineRef.current.pickAction(action);
      dialogueRef.current = next;
      setDialogue(next);
      setDialogueTimerEpoch((prev) => prev + 1);
    },
    [clearStatusRevert],
  );

  const tapAmbient = useCallback(() => {
    clearStatusRevert();
    const next = dialogueEngineRef.current.pickAmbient();
    dialogueRef.current = next;
    setDialogue(next);
    setDialogueTimerEpoch((prev) => prev + 1);
  }, [clearStatusRevert]);

  const announceStatus = useCallback(
    (text: string, expr: ArielExpression = 'smile') => {
      if (fallbackDialogueRef.current === null) {
        fallbackDialogueRef.current = dialogueRef.current;
      }
      if (statusRevertTimerRef.current !== null) {
        window.clearTimeout(statusRevertTimerRef.current);
      }
      const next: DialogueEntry = { expr, text };
      dialogueRef.current = next;
      setDialogue(next);
      setDialogueTimerEpoch((prev) => prev + 1);
      statusRevertTimerRef.current = window.setTimeout(() => {
        statusRevertTimerRef.current = null;
        const restore = fallbackDialogueRef.current;
        fallbackDialogueRef.current = null;
        if (restore) {
          dialogueRef.current = restore;
          setDialogue(restore);
          setDialogueTimerEpoch((prev) => prev + 1);
        }
      }, STATUS_DIALOGUE_DURATION_MS);
    },
    [],
  );

  useEffect(() => {
    if (activeView !== 'lobby' || locked) return;
    let timer: number | null = null;

    const schedule = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (typeof document !== 'undefined' && document.hidden) return;
      timer = window.setTimeout(() => {
        if (
          activeViewRef.current !== 'lobby' ||
          statusRevertTimerRef.current !== null ||
          (typeof document !== 'undefined' && document.hidden)
        ) {
          return;
        }
        const next = dialogueEngineRef.current.pickAmbient();
        dialogueRef.current = next;
        setDialogue(next);
        setDialogueTimerEpoch((prev) => prev + 1);
      }, LOBBY_AUTO_DIALOGUE_MS);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      } else {
        schedule();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [activeView, dialogueTimerEpoch, locked]);

  const showStorages = useCallback((next: StorageListResponse) => {
    storagesRef.current = next;
    setStorages(next);
  }, []);

  /** Shows the picked storage, or the first one when that is gone. True when it is another one. */
  const syncStorage = useCallback((): boolean => {
    const items = storagesRef.current?.items ?? [];
    const known = (id: string | null) => items.find((item) => item.id === id);
    if (!known(viewStorageRef.current)) viewStorageRef.current = null;
    if (items.length > 0 && !known(selectedStorageRef.current)) {
      selectedStorageRef.current = items[0]!.id;
      saveSelectedStorage(items[0]!.id, desktopRef.current?.serverUrl);
    }
    const shown = known(viewStorageRef.current ?? selectedStorageRef.current) ?? null;
    const changed = (shown?.id ?? null) !== storageIdRef.current;
    storageIdRef.current = shown?.id ?? null;
    storageRef.current = shown;
    setStorageId(storageIdRef.current);
    if (shown) setUnfilteredTotal(shown.bundleCount);
    return changed;
  }, []);

  /** Takes over the numbers a change came back with. */
  const applyStorage = useCallback(
    (next: StorageStats) => {
      const current = storagesRef.current;
      if (current === null) return;
      showStorages({
        ...current,
        items: current.items.map((item) => (item.id === next.id ? { ...item, ...next } : item)),
      });
      syncStorage();
    },
    [showStorages, syncStorage],
  );

  const loadShownStorageRef = useRef<() => void>(() => {});

  /**
   * Returns whether the number of bundles differs from the one known before. Loads the bundles by
   * itself when another storage has to be shown.
   */
  const refreshStorage = useCallback(
    async (options: { allowStorageHighLine?: boolean } = {}): Promise<boolean> => {
      if (isDesktop && desktopRef.current?.status !== 'APPROVED') return false;
      storagesGenerationRef.current += 1;
      const generation = storagesGenerationRef.current;
      const seenBefore = seenCountRef.current;
      try {
        const answer = await fetchStorages();
        if (generation !== storagesGenerationRef.current) return false;
        // The server may have counted before it heard what was seen meanwhile.
        const next = {
          ...answer,
          items: answer.items.map((item) =>
            (seenAtRef.current.get(item.id) ?? 0) > seenBefore ? { ...item, unseenCount: 0 } : item,
          ),
        };
        const previousCount = storageRef.current?.bundleCount;
        showStorages(next);
        setStoragesFailed(false);
        const storageChanged = syncStorage();
        if (storageChanged) loadShownStorageRef.current();
        if (options.allowStorageHighLine && !initialStorageHighCheckedRef.current) {
          initialStorageHighCheckedRef.current = true;
          if (
            isStorageHigh(storageRef.current) &&
            (activeViewRef.current === 'lobby' || activeViewRef.current === 'upload')
          ) {
            triggerDialogue('storageHigh');
          }
        }
        return !storageChanged && storageRef.current?.bundleCount !== previousCount;
      } catch {
        // Keep previous stats if transient poll fails.
        if (generation === storagesGenerationRef.current) setStoragesFailed(true);
        return false;
      }
    },
    [showStorages, syncStorage, triggerDialogue],
  );

  /** The download screen has shown the bundles, so the lobby does not count them any more. */
  const markSeen = useCallback(
    async (id: string) => {
      try {
        const { unseenCount } = await markStorageSeen(id);
        seenCountRef.current += 1;
        seenAtRef.current.set(id, seenCountRef.current);
        const current = storagesRef.current;
        if (current === null) return;
        showStorages({
          ...current,
          items: current.items.map((item) => (item.id === id ? { ...item, unseenCount } : item)),
        });
      } catch {
        // The badge stays until the screen opens again.
      }
    },
    [showStorages],
  );

  const clearSearchTimer = useCallback(() => {
    if (searchTimerRef.current === null) return;
    window.clearTimeout(searchTimerRef.current);
    searchTimerRef.current = null;
  }, []);

  useEffect(() => clearSearchTimer, [clearSearchTimer]);

  /**
   * Loads the list of the current search from its start, one page at a time, until `targetCount`
   * bundles are in. Only the newest call may change the list, whichever finishes last.
   * A quiet load keeps the screen usable instead of showing that the list is loading.
   */
  const loadBundlePages = useCallback(async (targetCount: number, quiet = false) => {
    if (isDesktop && desktopRef.current?.status !== 'APPROVED') return;
    // This load already answers what a pause in typing was waited for.
    clearSearchTimer();
    bundlesGenerationRef.current += 1;
    const generation = bundlesGenerationRef.current;
    const query = bundleQueryRef.current;
    const shownStorageId = storageIdRef.current ?? undefined;
    if (!quiet) setBundlesLoading(true);
    setBundlesLoadingMore(false);
    setBundlesError(null);
    try {
      const loaded: BundleDto[] = [];
      const seen = new Set<string>();
      let total = 0;
      for (let offset = 0; ; offset += PAGE_LIMIT) {
        const res = await fetchBundles({
          storageId: shownStorageId,
          limit: PAGE_LIMIT,
          offset,
          ...bundleQueryParams(query),
        });
        if (generation !== bundlesGenerationRef.current) return;
        total = res.total;
        for (const item of res.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          loaded.push(item);
        }
        const reachedEnd = res.items.length < PAGE_LIMIT || offset + PAGE_LIMIT >= res.total;
        // A bundle added meanwhile shifts the pages, so the count of distinct ones decides.
        if (reachedEnd || loaded.length >= targetCount) break;
      }
      setBundles(loaded);
      setTotalBundles(total);
      setLoadedQuery(query);
      if (!isFilteredQuery(query)) setUnfilteredTotal(total);
      if (activeViewRef.current === 'download' && shownStorageId !== undefined) {
        void markSeen(shownStorageId);
      }
    } catch (err) {
      if (generation !== bundlesGenerationRef.current) return;
      setBundlesError(err instanceof Error ? err.message : '목록을 불러오지 못했습니다.');
    } finally {
      if (generation === bundlesGenerationRef.current) setBundlesLoading(false);
    }
  }, [clearSearchTimer, markSeen]);

  const refreshBundles = useCallback(() => loadBundlePages(PAGE_LIMIT), [loadBundlePages]);

  /** Reloads the list with as many bundles as `더 보기` had unfolded. */
  const refreshUnfoldedBundles = useCallback(
    (quiet = false) => loadBundlePages(Math.max(PAGE_LIMIT, bundlesRef.current.length), quiet),
    [loadBundlePages],
  );

  /** Loads the tags for the suggestions, only those of bookmarked bundles while these are shown. */
  const refreshTags = useCallback(async () => {
    if (isDesktop && desktopRef.current?.status !== 'APPROVED') return;
    tagsGenerationRef.current += 1;
    const generation = tagsGenerationRef.current;
    try {
      const res = await fetchTags({
        storageId: storageIdRef.current ?? undefined,
        bookmarked: bundleQueryRef.current.bookmarkOnly,
      });
      if (generation === tagsGenerationRef.current) setTagCounts(res.tags);
    } catch {
      // The suggestions are a help only. The bundles on the screen name their own tags.
    }
  }, []);

  /** Loads the tags the upload and edit forms suggest. */
  const refreshAllTags = useCallback(async () => {
    if (isDesktop && desktopRef.current?.status !== 'APPROVED') return;
    allTagsGenerationRef.current += 1;
    const generation = allTagsGenerationRef.current;
    try {
      const res = await fetchTags({
        storageId: storageIdRef.current ?? undefined,
        bookmarked: false,
      });
      if (generation === allTagsGenerationRef.current) setAllTagCounts(res.tags);
    } catch {
      // The suggestions are a help only. The ones known before stay.
    }
  }, []);

  const changeBundleQuery = useCallback(
    (next: BundleQuery) => {
      const previous = bundleQueryRef.current;
      bundleQueryRef.current = next;
      setDownloadQuery(next);
      const filterChanged = next.bookmarkOnly !== previous.bookmarkOnly;
      const categoryChanged = next.category !== previous.category;
      if (filterChanged) setTagCounts(null);
      if (filterChanged || categoryChanged) void refreshTags();
      if (isSameBundleList(previous, next)) return;
      clearSearchTimer();
      if (filterChanged || categoryChanged || next.q.trim() === '') {
        void loadBundlePages(PAGE_LIMIT, true);
        return;
      }
      searchTimerRef.current = window.setTimeout(() => {
        searchTimerRef.current = null;
        void loadBundlePages(PAGE_LIMIT, true);
      }, SEARCH_DEBOUNCE_MS);
    },
    [clearSearchTimer, loadBundlePages, refreshTags],
  );

  /** Forgets the search on leaving its screen. True when the list at hand still belongs to it. */
  const resetBundleQuery = useCallback(() => {
    const filtered =
      isFilteredQuery(bundleQueryRef.current) || isFilteredQuery(loadedQueryRef.current);
    clearSearchTimer();
    bundleQueryRef.current = EMPTY_BUNDLE_QUERY;
    setDownloadQuery(EMPTY_BUNDLE_QUERY);
    if (filtered) setTagCounts(null);
    return filtered;
  }, [clearSearchTimer]);

  const loadMoreBundles = useCallback(async () => {
    if (bundlesLoadingMore) return;
    const generation = bundlesGenerationRef.current;
    setBundlesLoadingMore(true);
    setBundlesError(null);
    try {
      // The next page belongs to the list on the screen, not to a search still being typed.
      const res = await fetchBundles({
        storageId: storageIdRef.current ?? undefined,
        limit: PAGE_LIMIT,
        offset: bundles.length,
        ...bundleQueryParams(loadedQueryRef.current),
      });
      if (generation !== bundlesGenerationRef.current) return;
      setBundles((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const appended = res.items.filter((item) => !existingIds.has(item.id));
        return [...prev, ...appended];
      });
      setTotalBundles(res.total);
    } catch (err) {
      if (generation !== bundlesGenerationRef.current) return;
      setBundlesError(err instanceof Error ? err.message : '목록을 더 불러오지 못했습니다.');
    } finally {
      if (generation === bundlesGenerationRef.current) setBundlesLoadingMore(false);
    }
  }, [bundles.length, bundlesLoadingMore]);

  /** Loads what the open screen shows of a storage that was not shown before. */
  const loadShownStorage = useCallback(() => {
    setTagCounts(null);
    setAllTagCounts([]);
    setBundles([]);
    setTotalBundles(0);
    void refreshBundles();
    if (activeViewRef.current === 'download') void refreshTags();
    if (isTagForm(activeViewRef.current)) void refreshAllTags();
  }, [refreshAllTags, refreshBundles, refreshTags]);
  loadShownStorageRef.current = loadShownStorage;

  /** The lobby changes the storage for good, the other screens until the lobby opens again. */
  const pickStorage = useCallback(
    (id: string) => {
      if (isStorageScreen(activeViewRef.current)) viewStorageRef.current = id;
      else {
        selectedStorageRef.current = id;
        saveSelectedStorage(id, desktopRef.current?.serverUrl);
      }
      if (syncStorage()) loadShownStorage();
    },
    [loadShownStorage, syncStorage],
  );

  /** Call after the screen has changed. True when that brought the storage of the lobby back. */
  const leaveViewStorage = useCallback((): boolean => {
    if (
      isStorageScreen(activeViewRef.current) ||
      (activeViewRef.current === 'direct' && directSourceBundleRef.current !== null) ||
      viewStorageRef.current === null
    ) {
      return false;
    }
    viewStorageRef.current = null;
    return syncStorage();
  }, [syncStorage]);

  /** Storages were changed on the settings screen, or turned out to be gone. */
  const reloadStorages = useCallback(async () => {
    if (await refreshStorage()) loadShownStorage();
  }, [loadShownStorage, refreshStorage]);

  const refreshDevices = useCallback(async (): Promise<PublicDeviceDto[] | null> => {
    // Devices are managed on the web page only.
    if (isDesktop) return null;
    setDevicesLoading(true);
    setDevicesError(null);
    try {
      const res = await fetchDevices();
      setDevices(res.items);
      return res.items;
    } catch (err) {
      setDevicesError(err instanceof Error ? err.message : '기기 목록을 불러오지 못했습니다.');
      return null;
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  useEffect(preloadCharacterAssets, []);

  useEffect(() => {
    if (!canLoad) {
      storagesRef.current = null;
      setStorages(null);
      viewStorageRef.current = null;
      syncStorage();
      setBundles([]);
      setTotalBundles(0);
      setUnfilteredTotal(0);
      setTagCounts(null);
      setAllTagCounts([]);
      setBundlesLoading(false);
      return;
    }
    selectedStorageRef.current = readSelectedStorage(serverUrl);
    // The list of storages tells which one to show, and loads it.
    storageIdRef.current = null;
    void refreshStorage({ allowStorageHighLine: true }).then(() => {
      if (storageIdRef.current === null) loadShownStorage();
    });
    void refreshDevices().then((loaded) => {
      if (loaded && activeViewRef.current === 'devices') {
        const hasPending = loaded.some((d) => d.status === 'PENDING');
        triggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
      }
    });
  }, [
    canLoad,
    loadShownStorage,
    refreshDevices,
    refreshStorage,
    serverUrl,
    syncStorage,
    triggerDialogue,
  ]);

  useEffect(() => {
    const onFocus = () => {
      void refreshStorage().then((countChanged) => {
        if (!countChanged || activeViewRef.current !== 'download' || bundlesLoadingRef.current) return;
        // Bundles came or went meanwhile, so the list has to follow the count in the header.
        void refreshUnfoldedBundles(true);
        void refreshTags();
      });
      if (isTagForm(activeViewRef.current)) void refreshAllTags();
      void refreshDevices();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshAllTags, refreshDevices, refreshStorage, refreshTags, refreshUnfoldedBundles]);

  useEffect(() => {
    const onPopState = () => {
      if (skipNextPopStateRef.current) {
        skipNextPopStateRef.current = false;
        historyIndexRef.current = historyIndex();
        return;
      }
      const nextIndex = historyIndex();
      const goingBack = nextIndex < historyIndexRef.current;
      let view = viewFromPathname(window.location.pathname);
      if (directSendingRef.current) {
        const offset = historyIndexRef.current - nextIndex;
        if (offset !== 0) window.history.go(offset);
        return;
      }
      historyIndexRef.current = nextIndex;
      if (
        activeViewRef.current === 'download' &&
        returnLobbyOnBackRef.current &&
        goingBack &&
        view !== 'lobby'
      ) {
        view = 'lobby';
        window.history.replaceState({ view: 'lobby', index: nextIndex }, '', '/');
      }
      if (isShut(view, desktopRef.current)) {
        view = 'lobby';
        window.history.replaceState({ view: 'lobby', index: nextIndex }, '', '/');
      }
      const leavingDirectToDownload =
        activeViewRef.current === 'direct' &&
        directSourceBundleRef.current !== null &&
        view === 'download';
      const stayingInDownloadFlow =
        (isDownloadOrEdit(activeViewRef.current) && isDownloadOrEdit(view)) ||
        leavingDirectToDownload;
      if (!stayingInDownloadFlow) returnLobbyOnBackRef.current = false;
      if (view !== activeViewRef.current && !stayingInDownloadFlow && resetBundleQuery()) {
        void refreshBundles();
      }
      if (view !== 'edit') setEditingBundle(null);
      if (view !== 'direct') {
        directSourceBundleRef.current = null;
        setDirectSourceBundle(null);
      }
      activeViewRef.current = view;
      setActiveView(view);
      if (leaveViewStorage()) loadShownStorage();
      else if (view === 'download') {
        void refreshUnfoldedBundles(true);
        void refreshStorage();
        void refreshTags();
      }
      if (isTagForm(view)) void refreshAllTags();
      if (view === 'lobby') {
        triggerDialogue('returnHome');
        void refreshStorage();
      } else if (view === 'upload') {
        triggerDialogue(isStorageHigh(storageRef.current) ? 'storageHigh' : 'enterUpload');
      } else if (view === 'download') triggerDialogue('enterDownload');
      else if (view === 'direct') triggerDialogue('enterUpload');
      else if (view === 'devices') {
        const hasPending = devices.some((d) => d.status === 'PENDING');
        triggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [
    devices,
    leaveViewStorage,
    loadShownStorage,
    refreshAllTags,
    refreshBundles,
    refreshStorage,
    refreshTags,
    refreshUnfoldedBundles,
    resetBundleQuery,
    triggerDialogue,
  ]);

  const pendingCount = useMemo(
    () => devices.filter((device) => device.status === 'PENDING').length,
    [devices],
  );

  const navigateTo = useCallback(
    (nextView: ActiveView) => {
      if (nextView === activeView || directSendingRef.current) return;
      if (isShut(nextView, desktopRef.current)) return;
      clearStatusRevert();
      const stayingInDownloadFlow = isDownloadOrEdit(activeView) && isDownloadOrEdit(nextView);
      if (!stayingInDownloadFlow) returnLobbyOnBackRef.current = false;
      const listWasFiltered = stayingInDownloadFlow ? false : resetBundleQuery();
      if (nextView !== 'edit') setEditingBundle(null);
      if (nextView !== 'direct') {
        directSourceBundleRef.current = null;
        setDirectSourceBundle(null);
      }
      activeViewRef.current = nextView;
      setActiveView(nextView);
      const storageChanged = leaveViewStorage();
      // The lobby and the download screen reload the list anyway.
      if ((listWasFiltered || storageChanged) && nextView !== 'lobby' && nextView !== 'download') {
        void refreshBundles();
      }
      const nextPath = pathnameForView(nextView);
      if (window.location.pathname !== nextPath) {
        historyIndexRef.current += 1;
        window.history.pushState({ view: nextView, index: historyIndexRef.current }, '', nextPath);
      }
      if (nextView === 'lobby') {
        triggerDialogue('returnHome');
        void refreshStorage();
        void refreshBundles();
        void refreshDevices();
      } else if (nextView === 'upload') {
        triggerDialogue(isStorageHigh(storageRef.current) ? 'storageHigh' : 'enterUpload');
        void refreshStorage();
        void refreshAllTags();
      } else if (nextView === 'download') {
        triggerDialogue('enterDownload');
        if (!stayingInDownloadFlow) {
          void refreshBundles();
          void refreshStorage();
          void refreshTags();
        }
      } else if (nextView === 'settings') {
        void refreshStorage();
      } else if (nextView === 'direct') {
        triggerDialogue('enterUpload');
        void refreshDevices();
      } else if (nextView === 'devices') {
        void refreshDevices().then((loaded) => {
          if (activeViewRef.current !== 'devices') return;
          const list = loaded ?? devices;
          const hasPending = list.some((device) => device.status === 'PENDING');
          triggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
        });
      }
    },
    [
      activeView,
      clearStatusRevert,
      devices,
      leaveViewStorage,
      refreshAllTags,
      refreshBundles,
      refreshDevices,
      refreshStorage,
      refreshTags,
      resetBundleQuery,
      triggerDialogue,
    ],
  );

  const handleUploadComplete = useCallback(
    (result: { bundle: BundleDto; evictedBundleIds: string[]; storage: StorageStats }) => {
      const previousStorageId = storageIdRef.current;
      viewStorageRef.current =
        result.storage.id === selectedStorageRef.current ? null : result.storage.id;
      applyStorage(result.storage);
      resetBundleQuery();
      setLoadedQuery(EMPTY_BUNDLE_QUERY);
      setBundles((prev) => {
        const evicted = new Set(result.evictedBundleIds);
        const base = previousStorageId === result.storage.id ? prev : [];
        const filtered = base.filter(
          (item) => !evicted.has(item.id) && item.id !== result.bundle.id,
        );
        return [result.bundle, ...filtered];
      });
      setTotalBundles(result.storage.bundleCount);
      setUnfilteredTotal(result.storage.bundleCount);
      setBundlesError(null);
      setBundlesLoading(false);
      setEditingBundle(null);
      directSourceBundleRef.current = null;
      setDirectSourceBundle(null);
      activeViewRef.current = 'download';
      setActiveView('download');
      returnLobbyOnBackRef.current = true;
      if (window.location.pathname !== '/download') {
        window.history.replaceState(
          { view: 'download', index: historyIndexRef.current },
          '',
          '/download',
        );
      }
      void loadBundlePages(PAGE_LIMIT, true);
      void refreshStorage();
      void refreshTags();
      void refreshAllTags();
    },
    [
      applyStorage,
      loadBundlePages,
      refreshAllTags,
      refreshStorage,
      refreshTags,
      resetBundleQuery,
    ],
  );

  /** Takes bundles off the list at once and lets the server fill the gap they leave. */
  const dropBundles = useCallback(
    (bundleIds: string[]) => {
      const gone = new Set(bundleIds);
      const listed = bundlesRef.current.filter((item) => gone.has(item.id)).length;
      setBundles((prev) => prev.filter((item) => !gone.has(item.id)));
      setTotalBundles((prev) => Math.max(0, prev - listed));
      void refreshUnfoldedBundles(true);
      void refreshTags();
    },
    [refreshTags, refreshUnfoldedBundles],
  );

  const handleBundlesDeleted = useCallback(
    (bundleIds: string[], nextStorage: StorageStats) => {
      applyStorage(nextStorage);
      dropBundles(bundleIds);
      void refreshAllTags();
    },
    [applyStorage, dropBundles, refreshAllTags],
  );

  const handleBundleUpdated = useCallback(
    (updated: BundleDto, nextStorage: StorageStats) => {
      applyStorage(nextStorage);
      if (bundleQueryRef.current.bookmarkOnly && !updated.bookmarked) {
        dropBundles([updated.id]);
        return;
      }
      setBundles((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    },
    [applyStorage, dropBundles],
  );

  const openBundleEdit = useCallback(
    (bundle: BundleDto) => {
      clearStatusRevert();
      const state = window.history.state as { view?: string } | null;
      if (state?.view !== 'edit') {
        historyIndexRef.current += 1;
        window.history.pushState({ view: 'edit', index: historyIndexRef.current }, '', '/download');
      }
      setEditingBundle(bundle);
      activeViewRef.current = 'edit';
      setActiveView('edit');
      const editLine: DialogueEntry = {
        expr: 'default',
        text: '고칠 내용 정리되면 저장 눌러요. 바로 반영해 둘게요.',
      };
      dialogueRef.current = editLine;
      setDialogue(editLine);
      void refreshStorage();
      void refreshAllTags();
    },
    [clearStatusRevert, refreshAllTags, refreshStorage],
  );

  const popEditHistory = useCallback(() => {
    const state = window.history.state as { view?: string } | null;
    if (state?.view === 'edit') {
      skipNextPopStateRef.current = true;
      historyIndexRef.current = Math.max(0, historyIndexRef.current - 1);
      window.history.back();
    }
  }, []);

  const handleEditCancel = useCallback(() => {
    setEditingBundle(null);
    activeViewRef.current = 'download';
    setActiveView('download');
    popEditHistory();
    triggerDialogue('enterDownload');
    void refreshUnfoldedBundles(true);
    void refreshTags();
  }, [popEditHistory, refreshTags, refreshUnfoldedBundles, triggerDialogue]);

  const openBundleDirect = useCallback(
    (bundle: BundleDto) => {
      if (directSendingRef.current) return;
      clearStatusRevert();
      directSourceBundleRef.current = bundle;
      setDirectSourceBundle(bundle);
      activeViewRef.current = 'direct';
      setActiveView('direct');
      historyIndexRef.current += 1;
      window.history.pushState(
        { view: 'direct', fromDownload: true, index: historyIndexRef.current },
        '',
        '/direct',
      );
      triggerDialogue('enterUpload');
      void refreshDevices();
    },
    [clearStatusRevert, refreshDevices, triggerDialogue],
  );

  const handleDirectBack = useCallback(() => {
    if (directSendingRef.current) return;
    if (directSourceBundleRef.current !== null) {
      directSourceBundleRef.current = null;
      setDirectSourceBundle(null);
      activeViewRef.current = 'download';
      setActiveView('download');
      const state = window.history.state as { view?: string; fromDownload?: boolean } | null;
      if (state?.view === 'direct' && state.fromDownload) {
        skipNextPopStateRef.current = true;
        historyIndexRef.current = Math.max(0, historyIndexRef.current - 1);
        window.history.back();
      }
      triggerDialogue('enterDownload');
      void refreshUnfoldedBundles(true);
      void refreshTags();
      return;
    }
    navigateTo('lobby');
  }, [navigateTo, refreshTags, refreshUnfoldedBundles, triggerDialogue]);

  const handleEditComplete = useCallback(
    (result: { bundle: BundleDto; evictedBundleIds: string[]; storage: StorageStats }) => {
      applyStorage(result.storage);
      const moved = result.storage.id !== storageIdRef.current;
      const evicted = new Set(result.evictedBundleIds);
      if (moved) evicted.add(result.bundle.id);
      setBundles((prev) =>
        prev
          .filter((item) => !evicted.has(item.id))
          .map((item) => (item.id === result.bundle.id ? result.bundle : item)),
      );
      if (moved) void refreshStorage();
      else if (!isFilteredQuery(bundleQueryRef.current)) {
        setTotalBundles(result.storage.bundleCount);
      }
      // Keep the returned list synced with any changes made on other devices while editing.
      void refreshUnfoldedBundles(true);
      void refreshTags();
      void refreshAllTags();
      setEditingBundle(null);
      activeViewRef.current = 'download';
      setActiveView('download');
      popEditHistory();
      triggerDialogue('enterDownload');
      announceStatus(
        `${moved ? `${withRo(result.storage.name)} 옮겨 뒀어요.` : '수정한 내용 반영해 뒀어요.'} ${
          result.evictedBundleIds.length > 0
            ? `오래된 묶음 ${result.evictedBundleIds.length}개를 정리했어요.`
            : '확인해 봐요.'
        }`,
        'smile',
      );
    },
    [
      announceStatus,
      applyStorage,
      popEditHistory,
      refreshAllTags,
      refreshStorage,
      refreshTags,
      refreshUnfoldedBundles,
      triggerDialogue,
    ],
  );

  const refreshDownloads = useCallback(async () => {
    void refreshStorage();
    void refreshTags();
    await refreshBundles();
  }, [refreshBundles, refreshStorage, refreshTags]);

  const handleDeviceUpdated = useCallback((updated: PublicDeviceDto) => {
    setDevices((prev) => prev.map((device) => (device.id === updated.id ? updated : device)));
  }, []);

  const handleDeviceDeleted = useCallback((deviceId: string) => {
    setDevices((prev) => prev.filter((device) => device.id !== deviceId));
  }, []);

  const handleDirectSendingChange = useCallback((sending: boolean) => {
    directSendingRef.current = sending;
  }, []);

  const handleUploadingChange = useCallback((uploading: boolean) => {
    uploadingRef.current = uploading;
  }, []);

  const consumeExternalUpload = useCallback((id: number) => {
    setExternalUpload((current) => (current && current.id === id ? null : current));
  }, []);

  const consumeExternalDirect = useCallback((id: number) => {
    setExternalDirect((current) => (current && current.id === id ? null : current));
  }, []);

  const receiveExternalBatch = useCallback(
    (batch: ExternalIntakeBatch) => {
      if (batch.files.length === 0) return;
      if (directSendingRef.current || uploadingRef.current) {
        void Promise.resolve(desktop.forgetFiles(batch.files)).catch(() => {});
        announceStatus('전송이 끝난 뒤 다시 시도해 주세요.', 'default');
        return;
      }
      const targetView: ActiveView = batch.mode === 'direct' ? 'direct' : 'upload';
      if (hasDraftRef.current && activeViewRef.current !== targetView) {
        void Promise.resolve(desktop.forgetFiles(batch.files)).catch(() => {});
        announceStatus('작성 중인 내용을 먼저 마친 뒤 다시 시도해 주세요.', 'default');
        return;
      }
      externalIntakeSeqRef.current += 1;
      const nextId = externalIntakeSeqRef.current;
      latestExternalModeRef.current = batch.mode;
      const append = (current: { id: number; files: DesktopFile[] } | null) =>
        current
          ? { id: nextId, files: [...current.files, ...batch.files] }
          : { id: nextId, files: batch.files };
      if (batch.mode === 'direct') {
        const keepBundleDraft =
          activeViewRef.current === 'direct' &&
          directSourceBundleRef.current !== null &&
          hasDraftRef.current;
        if (!keepBundleDraft) {
          const hadBundle = directSourceBundleRef.current !== null;
          directSourceBundleRef.current = null;
          setDirectSourceBundle(null);
          if (activeViewRef.current === 'direct' && hadBundle) {
            leaveViewStorage();
          }
        }
        setExternalDirect(append);
      } else {
        setExternalUpload(append);
      }
      setReceiveRequest(null);
      if (desktopRef.current?.status === 'APPROVED') {
        navigateTo(targetView);
      } else if (desktopRef.current !== null) {
        navigateTo('connection');
      }
    },
    [announceStatus, navigateTo],
  );
  const receiveExternalBatchRef = useRef(receiveExternalBatch);
  receiveExternalBatchRef.current = receiveExternalBatch;

  useDownloadLines(desktopState?.downloads, triggerDialogue, announceStatus);

  const deviceStatus = desktopState?.status;
  const shownStatusRef = useRef<DesktopState['status'] | undefined>(undefined);
  useEffect(() => {
    const previous = shownStatusRef.current;
    shownStatusRef.current = deviceStatus;
    if (deviceStatus === undefined || deviceStatus === previous) return;
    if (deviceStatus === 'PENDING') triggerDialogue('androidPending');
    else if (deviceStatus === 'APPROVED' && previous !== undefined) {
      triggerDialogue('androidApproved');
    }
    if (deviceStatus === 'APPROVED' && hasPendingExternalRef.current) {
      const nextMode = latestExternalModeRef.current ?? (externalDirect ? 'direct' : 'upload');
      navigateTo(nextMode === 'direct' ? 'direct' : 'upload');
    }
    // Without an approval there is nothing to do but connect. A screen that shuts leads to the lobby.
    if (
      !isShut(activeView, desktopRef.current) &&
      (deviceStatus === 'REVOKED' || (previous === undefined && deviceStatus !== 'APPROVED'))
    ) {
      navigateTo('connection');
    }
  }, [activeView, deviceStatus, navigateTo, triggerDialogue]);

  // However a screen was opened, it does not stay open once the approval is missing.
  useEffect(() => {
    if (!locked || !isShut(activeView, desktopRef.current)) return;
    // The server refuses what is still being sent.
    directSendingRef.current = false;
    navigateTo('lobby');
  }, [activeView, locked, navigateTo]);

  // The app reaching the server again brings back what the missing connection left stale.
  const online = desktopState?.online;
  const previousOnlineRef = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const previous = previousOnlineRef.current;
    previousOnlineRef.current = online;
    if (!isDesktop || !canLoad || previous !== false || online !== true) return;
    void refreshStorage();
    if (activeViewRef.current === 'download' || bundlesErrorRef.current !== null) {
      void refreshUnfoldedBundles();
    }
    if (activeViewRef.current === 'download') void refreshTags();
    if (isTagForm(activeViewRef.current)) void refreshAllTags();
  }, [canLoad, online, refreshAllTags, refreshStorage, refreshTags, refreshUnfoldedBundles]);

  useEffect(() => {
    if (!isDesktop) return undefined;
    let active = true;
    const externalSub = desktop.onExternalFiles((batch) => receiveExternalBatchRef.current(batch));
    const stops = [
      onDesktopEvent<string | null>('window-opened', (id) => setReceiveRequest({ id })),
      externalSub.stop,
      // Coming back to a window that stayed open only brings up what was not shown yet.
      onDesktopEvent('window-focused', () => {
        const { autoReceive: automatic, pending = [] } = desktopRef.current ?? {};
        if (KEPT_ON_FOCUS.has(activeViewRef.current) || automatic || isChoosingPlace()) return;
        if (pending.some(({ id }) => !offeredRef.current.has(id))) {
          // The window opened for a clicked notification gets the focus too.
          setReceiveRequest((request) => request ?? { id: null });
        }
      }),
    ];
    // Drain cold-start batches only after the live listener is registered so no event falls in between.
    void externalSub.ready
      .then(() => desktop.takeExternalIntake())
      .then((batches) => {
        if (!active) return;
        for (const batch of batches) receiveExternalBatchRef.current(batch);
      });
    return () => {
      active = false;
      stops.forEach((stop) => stop());
    };
  }, []);

  const openConnection = () => navigateTo('connection');
  const oldestPendingId = desktopState?.autoReceive ? undefined : desktopState?.pending[0]?.id;
  const pendingKnown = desktopState?.pendingKnown ?? false;
  useEffect(() => {
    if (receiveRequest === null) return;
    const { id } = receiveRequest;
    if (hasDraft) {
      // Picked files stay in front. A clicked notification is answered once they are gone.
      if (id === null) setReceiveRequest(null);
      return;
    }
    // Leaving the first screen by hand means the waiting transfers can wait.
    if (id === null && !pendingKnown && activeView === 'lobby') return;
    setReceiveRequest(null);
    const next = id ?? (pendingKnown ? oldestPendingId : undefined);
    if (next === undefined) return;
    setReceiveId(next);
    navigateTo('receive');
  }, [activeView, hasDraft, navigateTo, oldestPendingId, pendingKnown, receiveRequest]);
  useEffect(() => {
    if (activeView === 'receive' && receiveId !== null) offeredRef.current.add(receiveId);
  }, [activeView, receiveId]);

  useEffect(() => {
    if (activeView !== 'settings') setFocusShareAddress(false);
  }, [activeView]);

  const senderName = desktopState?.pending.find((item) => item.id === receiveId)?.senderName;
  const autoReceive = desktopState?.autoReceive;
  useEffect(() => {
    let line: DialogueEntry;
    if (activeView === 'settings' && !isDesktop) {
      line = WEB_SETTINGS_LINE;
    } else if (activeView === 'settings') {
      line = {
        expr: 'default',
        text: desktopRef.current?.autoReceive
          ? '자동 수신 켜 뒀어요. 파일이 오면 내가 바로 받아 둘게요.'
          : '자동 수신 켜 두면 내가 알아서 바로 받아 둘게요.',
      };
    } else if (activeView === 'receive' && senderName !== undefined) {
      line = {
        expr: 'surprised',
        text: `${senderName}에서 파일이 왔어요. 받을 건가요, 치워 버릴까요?`,
      };
    } else {
      if (activeView === 'connection' && desktopRef.current?.status === 'APPROVED') {
        triggerDialogue('androidApproved');
      }
      return;
    }
    clearStatusRevert();
    dialogueRef.current = line;
    setDialogue(line);
  }, [activeView, clearStatusRevert, senderName, triggerDialogue]);

  const finishReceive = () => {
    const next = desktopRef.current?.pending.find((item) => item.id !== receiveId);
    if (next && !autoReceive) setReceiveId(next.id);
    else navigateTo('lobby');
  };

  const handleTransferDialogueChange = useCallback((line: DialogueEntry) => {
    if (activeViewRef.current !== 'transfers') return;
    if (statusRevertTimerRef.current !== null) {
      fallbackDialogueRef.current = line;
      return;
    }
    dialogueRef.current = line;
    setDialogue(line);
  }, []);

  const unapproved = isDesktop && desktopState !== null && !canLoad && (
    <UnapprovedCard onOpenConnection={openConnection} />
  );

  const lockedLine =
    desktopState !== null && desktopState.status !== 'APPROVED' && activeView === 'lobby'
      ? LOCKED_LOBBY_LINES[desktopState.online ? desktopState.status : 'UNREGISTERED']
      : null;
  const character = {
    dialogue: lockedLine ?? dialogue,
    onTapCharacter: lockedLine === null ? tapAmbient : undefined,
  };

  const isDirect = activeView === 'direct';
  const goHome = () => navigateTo('lobby');
  const openShareSettings = () => {
    setFocusShareAddress(true);
    navigateTo('settings');
  };
  const storageItems = storages?.items ?? [];
  const sharedSettings = {
    storages,
    failed: storagesFailed,
    onChanged: reloadStorages,
    focusShareAddress,
    onAnnounceStatus: announceStatus,
  };
  // Leaving the screen would drop picked files and unsaved changes.
  const openVideoSettings =
    isDesktop && !hasDraft ? () => navigateTo('settings') : undefined;

  // Both layouts keep the open panel at the same position in the tree, so rotating a phone or
  // resizing the window does not drop the files picked so far.
  return (
    <div
      className={`${isMobile ? 'screen-mobile' : 'screen-pc'} ${isDirect ? 'direct' : ''} ${
        isDesktop ? `desk-app ${DESK_ONLY_VIEWS.has(activeView) ? 'desk-only' : ''}` : ''
      }`}
    >
      {isMobile ? isDirect ? <MobileRings cx={292} cy={742} /> : <MobileRings /> : <PcRings />}

      <div className={isMobile ? 'contents' : 'pc-inner-bounds'}>
        {!isMobile && (
          <PcHeader
            storages={storageItems}
            storage={storage}
            onPickStorage={activeView === 'lobby' ? pickStorage : undefined}
            onGoHome={goHome}
            locked={locked}
            status={
              isDesktop ? (
                <DesktopStatusPill state={desktopState} onOpen={openConnection} />
              ) : undefined
            }
          />
        )}

        <main className={isMobile || isDirect ? 'contents' : 'pc-body'}>
          {!isMobile && !isDirect && (
            <PcCharacterStage {...character} />
          )}

          <VideoSettingsContext value={openVideoSettings}>
            <div className={isMobile || isDirect ? 'contents' : 'pc-right-col'}>
              {activeView === 'lobby' &&
                (isMobile ? (
                  <>
                    <MobileTitleBar
                      pendingCount={pendingCount}
                      onGoHome={goHome}
                      onOpenDevices={() => navigateTo('devices')}
                      right={
                        isDesktop ? (
                          <DesktopStatusPill state={desktopState} onOpen={openConnection} />
                        ) : undefined
                      }
                    />
                    <MobileLobbyTop
                      unseenCount={storage?.unseenCount ?? 0}
                      storages={storageItems}
                      storage={storage}
                      onPickStorage={pickStorage}
                      locked={locked}
                      onNavigate={navigateTo}
                      showPrivate={!isDesktop}
                    />
                    <MobileLobbyCharacter
                      {...character}
                      onOpenTransfers={() => navigateTo('transfers')}
                      onOpenSettings={() => navigateTo('settings')}
                      inboxPendingCount={desktopState?.pending.length ?? 0}
                      updateAvailable={Boolean(desktopState?.update.release)}
                      locked={locked}
                    />
                  </>
                ) : (
                  <PcLobbyPanel
                    unseenCount={storage?.unseenCount ?? 0}
                    inboxPendingCount={desktopState?.pending.length ?? 0}
                    updateAvailable={Boolean(desktopState?.update.release)}
                    locked={locked}
                    onNavigate={navigateTo}
                  />
                ))}

              {!isDesktop && activeView === 'settings' && (
                <WebSettingsPanel onBackHome={goHome} {...sharedSettings} />
              )}
              {desktopState && activeView === 'settings' && (
                <SettingsPanel
                  state={desktopState}
                  onBackHome={goHome}
                  {...sharedSettings}
                />
              )}
              {desktopState && activeView === 'connection' && (
                <ConnectionPanel
                  state={desktopState}
                  onBackHome={goHome}
                  onAnnounceStatus={announceStatus}
                />
              )}
              {(!isDesktop || desktopState !== null) && activeView === 'transfers' && (
                <TransferPanel
                  desktopState={desktopState}
                  onBackHome={goHome}
                  onAnnounceStatus={announceStatus}
                  onDialogueChange={handleTransferDialogueChange}
                  onTabChange={clearStatusRevert}
                />
              )}
              {desktopState && activeView === 'receive' && receiveId !== null && (
                <ReceivePanel
                  key={receiveId}
                  state={desktopState}
                  transferId={receiveId}
                  onBackHome={goHome}
                  onAnnounceStatus={announceStatus}
                  onAnswered={finishReceive}
                />
              )}

              {canLoad && activeView === 'direct' && (
                <DirectTransferPanel
                  key={directSourceBundle ? `bundle:${directSourceBundle.id}` : 'direct-lobby'}
                  onBackHome={handleDirectBack}
                  backLabel={directSourceBundle ? '다운로드로' : '홈으로'}
                  initialBundle={directSourceBundle}
                  onTriggerDialogue={triggerDialogue}
                  onSendingChange={handleDirectSendingChange}
                  online={desktopState?.online ?? true}
                  notice={unapproved || undefined}
                  onDraftChange={setHasDraft}
                  incomingFiles={externalDirect}
                  onConsumeIncomingFiles={consumeExternalDirect}
                />
              )}

              {activeView === 'upload' && (
                <UploadPanel
                  storages={storageItems}
                  storage={storage}
                  onPickStorage={pickStorage}
                  onStoragesStale={() => void reloadStorages()}
                  onBackHome={goHome}
                  onTriggerDialogue={triggerDialogue}
                  onTapAmbient={tapAmbient}
                  onAnnounceStatus={announceStatus}
                  onUploadComplete={handleUploadComplete}
                  existingTags={allTagCounts}
                  notice={unapproved || undefined}
                  onDraftChange={setHasDraft}
                  onUploadingChange={handleUploadingChange}
                  incomingFiles={externalUpload}
                  onConsumeIncomingFiles={consumeExternalUpload}
                />
              )}

              {(activeView === 'download' || (activeView === 'edit' && editingBundle === null)) && (
                <DownloadPanel
                  storages={storageItems}
                  storage={storage}
                  onPickStorage={pickStorage}
                  bundles={bundles}
                  totalBundles={totalBundles}
                  totalBundleCount={unfilteredTotal}
                  loading={bundlesLoading}
                  loadingMore={bundlesLoadingMore}
                  errorMessage={bundlesError}
                  onBackHome={goHome}
                  onTriggerDialogue={triggerDialogue}
                  onTapAmbient={tapAmbient}
                  onAnnounceStatus={announceStatus}
                  onRefresh={refreshDownloads}
                  onLoadMore={loadMoreBundles}
                  query={downloadQuery}
                  onQueryChange={changeBundleQuery}
                  resultQuery={loadedQuery}
                  tagCounts={tagCounts}
                  onEditBundle={openBundleEdit}
                  onDirectTransferBundle={openBundleDirect}
                  onBundleUpdated={handleBundleUpdated}
                  onBundlesDeleted={handleBundlesDeleted}
                  onOpenShareSettings={openShareSettings}
                  notice={unapproved || undefined}
                  downloads={desktopState?.downloads}
                />
              )}

              {activeView === 'edit' && editingBundle !== null && (
                <BundleEditPanel
                  key={editingBundle.id}
                  bundle={editingBundle}
                  storages={storageItems}
                  storage={storage}
                  onStoragesStale={() => void refreshStorage()}
                  onBackHome={handleEditCancel}
                  onCancel={handleEditCancel}
                  onTriggerDialogue={triggerDialogue}
                  onTapAmbient={tapAmbient}
                  onAnnounceStatus={announceStatus}
                  onSaveComplete={handleEditComplete}
                  existingTags={allTagCounts}
                  notice={unapproved || undefined}
                  onDraftChange={setHasDraft}
                  onUploadingChange={handleUploadingChange}
                />
              )}

              {activeView === 'devices' && (
                <DevicesPanel
                  devices={devices}
                  loading={devicesLoading}
                  errorMessage={devicesError}
                  onBackHome={goHome}
                  onTriggerDialogue={triggerDialogue}
                  onTapAmbient={tapAmbient}
                  onAnnounceStatus={announceStatus}
                  onRefresh={async () => {
                    await refreshDevices();
                  }}
                  onDeviceUpdated={handleDeviceUpdated}
                  onDeviceDeleted={handleDeviceDeleted}
                />
              )}
            </div>
          </VideoSettingsContext>
        </main>
      </div>

      {!isMobile && !isDesktop && activeView === 'lobby' && (
        <PcLobbyCorner pendingCount={pendingCount} onOpenDevices={() => navigateTo('devices')} />
      )}
      {isMobile && activeView !== 'lobby' && !isDirect && (
        <MobilePortraitDock {...character} />
      )}
    </div>
  );
}

export default App;
