import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preloadCharacterAssets, type ArielExpression, type DialogueEntry } from './assets/ariel';
import {
  fetchBundles,
  fetchDevices,
  fetchStorageStats,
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
import { DevicesPanel } from './components/DevicesPanel';
import { DirectTransferPanel } from './components/DirectTransferPanel';
import { DownloadPanel } from './components/DownloadPanel';
import { MobileTitleBar, PcHeader } from './components/HeaderBar';
import { MobileLobbyTop, PcLobbyPanel } from './components/LobbyView';
import type { ActiveView } from './components/panelTypes';
import { UploadPanel } from './components/UploadPanel';
import { useIsMobileViewport } from './hooks/useIsMobileViewport';
import type { BundleDto, PublicDeviceDto, StorageStats } from './types/api';

const PAGE_LIMIT = 50;
const STATUS_DIALOGUE_DURATION_MS = 4000;
const LOBBY_AUTO_DIALOGUE_MS = 10000;

function viewFromPathname(pathname: string): ActiveView {
  if (pathname === '/upload') return 'upload';
  if (pathname === '/download') return 'download';
  if (pathname === '/devices') return 'devices';
  if (pathname === '/direct') return 'direct';
  return 'lobby';
}

function pathnameForView(view: ActiveView): string {
  if (view === 'lobby') return '/';
  return `/${view}`;
}

function historyIndex(): number {
  const state = window.history.state as { index?: number } | null;
  return state?.index ?? 0;
}

export function App() {
  const isMobile = useIsMobileViewport();
  const [activeView, setActiveView] = useState<ActiveView>(() =>
    typeof window !== 'undefined' ? viewFromPathname(window.location.pathname) : 'lobby',
  );
  const activeViewRef = useRef<ActiveView>(activeView);
  activeViewRef.current = activeView;
  /** While a direct transfer runs, only its cancel button may leave the screen. */
  const directSendingRef = useRef(false);
  /** Place of the current entry in the session history, so that a blocked move can be undone. */
  const historyIndexRef = useRef(historyIndex());
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const storageRef = useRef<StorageStats | null>(null);
  storageRef.current = storage;
  const initialStorageHighCheckedRef = useRef(false);
  const [bundles, setBundles] = useState<BundleDto[]>([]);
  const [totalBundles, setTotalBundles] = useState(0);
  const [bundlesLoading, setBundlesLoading] = useState(true);
  const [bundlesLoadingMore, setBundlesLoadingMore] = useState(false);
  const [bundlesError, setBundlesError] = useState<string | null>(null);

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
    if (activeView !== 'lobby') return;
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
  }, [activeView, dialogueTimerEpoch]);

  const refreshStorage = useCallback(
    async (options: { allowStorageHighLine?: boolean } = {}) => {
      try {
        const next = await fetchStorageStats();
        storageRef.current = next;
        setStorage(next);
        if (options.allowStorageHighLine && !initialStorageHighCheckedRef.current) {
          initialStorageHighCheckedRef.current = true;
          const isHigh = next.maxBytes > 0 && next.usedBytes / next.maxBytes >= STORAGE_HIGH_RATIO;
          if (isHigh && (activeViewRef.current === 'lobby' || activeViewRef.current === 'upload')) {
            triggerDialogue('storageHigh');
          }
        }
      } catch {
        // Keep previous stats if transient poll fails.
      }
    },
    [triggerDialogue],
  );

  const refreshBundles = useCallback(async () => {
    setBundlesLoading(true);
    setBundlesError(null);
    try {
      const res = await fetchBundles({ limit: PAGE_LIMIT, offset: 0 });
      setBundles(res.items);
      setTotalBundles(res.total);
    } catch (err) {
      setBundlesError(err instanceof Error ? err.message : '목록을 불러오지 못했습니다.');
    } finally {
      setBundlesLoading(false);
    }
  }, []);

  const loadMoreBundles = useCallback(async () => {
    if (bundlesLoadingMore) return;
    setBundlesLoadingMore(true);
    setBundlesError(null);
    try {
      const res = await fetchBundles({ limit: PAGE_LIMIT, offset: bundles.length });
      setBundles((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const appended = res.items.filter((item) => !existingIds.has(item.id));
        return [...prev, ...appended];
      });
      setTotalBundles(res.total);
    } catch (err) {
      setBundlesError(err instanceof Error ? err.message : '목록을 더 불러오지 못했습니다.');
    } finally {
      setBundlesLoadingMore(false);
    }
  }, [bundles.length, bundlesLoadingMore]);

  const refreshDevices = useCallback(async (): Promise<PublicDeviceDto[] | null> => {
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

  useEffect(() => {
    preloadCharacterAssets();
    void refreshStorage({ allowStorageHighLine: true });
    void refreshBundles();
    void refreshDevices().then((loaded) => {
      if (loaded && activeViewRef.current === 'devices') {
        const hasPending = loaded.some((d) => d.status === 'PENDING');
        triggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
      }
    });
  }, [refreshBundles, refreshDevices, refreshStorage, triggerDialogue]);

  useEffect(() => {
    const onFocus = () => {
      void refreshStorage();
      void refreshDevices();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshDevices, refreshStorage]);

  useEffect(() => {
    const onPopState = () => {
      const view = viewFromPathname(window.location.pathname);
      if (directSendingRef.current) {
        const offset = historyIndexRef.current - historyIndex();
        if (offset !== 0) window.history.go(offset);
        return;
      }
      historyIndexRef.current = historyIndex();
      activeViewRef.current = view;
      setActiveView(view);
      if (view === 'lobby') triggerDialogue('returnHome');
      else if (view === 'upload') {
        const currentStorage = storageRef.current;
        if (
          currentStorage &&
          currentStorage.maxBytes > 0 &&
          currentStorage.usedBytes / currentStorage.maxBytes >= STORAGE_HIGH_RATIO
        ) {
          triggerDialogue('storageHigh');
        } else {
          triggerDialogue('enterUpload');
        }
      } else if (view === 'download') triggerDialogue('enterDownload');
      else if (view === 'direct') triggerDialogue('enterUpload');
      else {
        const hasPending = devices.some((d) => d.status === 'PENDING');
        triggerDialogue(hasPending ? 'pendingDevice' : 'devicesIdle');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [devices, triggerDialogue]);

  const pendingCount = useMemo(
    () => devices.filter((device) => device.status === 'PENDING').length,
    [devices],
  );

  const badgeBundleCount = storage?.bundleCount ?? totalBundles;

  const navigateTo = useCallback(
    (nextView: ActiveView) => {
      if (nextView === activeView || directSendingRef.current) return;
      clearStatusRevert();
      activeViewRef.current = nextView;
      setActiveView(nextView);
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
        if (
          storage &&
          storage.maxBytes > 0 &&
          storage.usedBytes / storage.maxBytes >= STORAGE_HIGH_RATIO
        ) {
          triggerDialogue('storageHigh');
        } else {
          triggerDialogue('enterUpload');
        }
        void refreshStorage();
      } else if (nextView === 'download') {
        triggerDialogue('enterDownload');
        void refreshBundles();
        void refreshStorage();
      } else if (nextView === 'direct') {
        triggerDialogue('enterUpload');
        void refreshDevices();
      } else {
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
      refreshBundles,
      refreshDevices,
      refreshStorage,
      storage,
      triggerDialogue,
    ],
  );

  const handleUploadComplete = useCallback(
    (result: { bundle: BundleDto; evictedBundleIds: string[]; storage: StorageStats }) => {
      setStorage(result.storage);
      setBundles((prev) => {
        const evicted = new Set(result.evictedBundleIds);
        const filtered = prev.filter((item) => !evicted.has(item.id) && item.id !== result.bundle.id);
        return [result.bundle, ...filtered];
      });
      setTotalBundles(result.storage.bundleCount);
    },
    [],
  );

  const handleBundleDeleted = useCallback((bundleId: string, nextStorage: StorageStats) => {
    setStorage(nextStorage);
    setBundles((prev) => prev.filter((item) => item.id !== bundleId));
    setTotalBundles(nextStorage.bundleCount);
  }, []);

  const handleDeviceUpdated = useCallback((updated: PublicDeviceDto) => {
    setDevices((prev) => prev.map((device) => (device.id === updated.id ? updated : device)));
  }, []);

  const handleDeviceDeleted = useCallback((deviceId: string) => {
    setDevices((prev) => prev.filter((device) => device.id !== deviceId));
  }, []);

  const handleDirectSendingChange = useCallback((sending: boolean) => {
    directSendingRef.current = sending;
  }, []);

  const isDirect = activeView === 'direct';
  const goHome = () => navigateTo('lobby');

  // Both layouts keep the open panel at the same position in the tree, so rotating a phone or
  // resizing the window does not drop the files picked so far.
  return (
    <div className={`${isMobile ? 'screen-mobile' : 'screen-pc'} ${isDirect ? 'direct' : ''}`}>
      {isMobile ? isDirect ? <MobileRings cx={292} cy={742} /> : <MobileRings /> : <PcRings />}

      <div className={isMobile ? 'contents' : 'pc-inner-bounds'}>
        {!isMobile && <PcHeader storage={storage} onGoHome={goHome} />}

        <main className={isMobile || isDirect ? 'contents' : 'pc-body'}>
          {!isMobile && !isDirect && (
            <PcCharacterStage dialogue={dialogue} onTapCharacter={tapAmbient} />
          )}

          <div className={isMobile || isDirect ? 'contents' : 'pc-right-col'}>
            {activeView === 'lobby' &&
              (isMobile ? (
                <>
                  <MobileTitleBar
                    pendingCount={pendingCount}
                    onGoHome={goHome}
                    onOpenDevices={() => navigateTo('devices')}
                  />
                  <MobileLobbyTop
                    bundleCount={badgeBundleCount}
                    storage={storage}
                    onNavigate={navigateTo}
                  />
                  <MobileLobbyCharacter
                    dialogue={dialogue}
                    onTapCharacter={tapAmbient}
                    onOpenDirect={() => navigateTo('direct')}
                  />
                </>
              ) : (
                <PcLobbyPanel
                  bundleCount={badgeBundleCount}
                  pendingCount={pendingCount}
                  onNavigate={navigateTo}
                />
              ))}

            {activeView === 'direct' && (
              <DirectTransferPanel
                onBackHome={goHome}
                onTriggerDialogue={triggerDialogue}
                onSendingChange={handleDirectSendingChange}
              />
            )}

            {activeView === 'upload' && (
              <UploadPanel
                storage={storage}
                onBackHome={goHome}
                onTriggerDialogue={triggerDialogue}
                onTapAmbient={tapAmbient}
                onAnnounceStatus={announceStatus}
                onUploadComplete={handleUploadComplete}
              />
            )}

            {activeView === 'download' && (
              <DownloadPanel
                bundles={bundles}
                totalBundles={totalBundles}
                loading={bundlesLoading}
                loadingMore={bundlesLoadingMore}
                errorMessage={bundlesError}
                onBackHome={goHome}
                onTriggerDialogue={triggerDialogue}
                onTapAmbient={tapAmbient}
                onAnnounceStatus={announceStatus}
                onRefresh={refreshBundles}
                onLoadMore={loadMoreBundles}
                onBundleDeleted={handleBundleDeleted}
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
        </main>
      </div>

      {isMobile && activeView !== 'lobby' && !isDirect && (
        <MobilePortraitDock dialogue={dialogue} onTapCharacter={tapAmbient} />
      )}
    </div>
  );
}

export default App;
