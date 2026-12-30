import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Stands in for the desktop app around the page. It has to exist before the page code loads. */
const app = vi.hoisted(() => {
  const calls: [string, Record<string, unknown>][] = [];
  const replies: Record<string, unknown> = {};
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {};
  // The window of the tests has none, and without it a pointer has no place and no type.
  globalThis.window.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  } as typeof PointerEvent;
  Object.assign(globalThis.window, {
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      convertFileSrc: (path: string) => `ariel://localhost/${encodeURIComponent(path)}`,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command.startsWith('plugin:')) return null;
        calls.push([command, args]);
        if (command === 'request') {
          const path = String(args.path);
          const method = String(args.method ?? 'GET');
          const handler = handlers[`${method} ${path}`] ?? handlers[path];
          if (handler) return handler(args);
          return replies[path] ?? {};
        }
        return null;
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  });
  return { calls, replies, handlers };
});

import { DevicesPanel } from '../src/components/DevicesPanel';
import { TabSlide } from '../src/components/TabSlide';
import { TransferPanel } from '../src/components/TransferPanel';
import { WebSettingsPanel } from '../src/components/WebSettingsPanel';
import type { DesktopState } from '../src/desktop/bridge';
import { SettingsPanel } from '../src/desktop/SettingsPanel';
import type { DirectTransferDto, PublicDeviceDto } from '../src/types/api';
import { makeShare, makeShareAddress } from './shareFixtures';
import { makeStorage, storageList } from './storageFixtures';

const STATE: DesktopState = {
  appVersion: '1.0.0',
  serverUrl: 'https://drop.example.com:10000',
  status: 'APPROVED',
  online: true,
  deviceName: 'MacBook Pro',
  osName: 'macOS 26',
  fingerprint: 'abcd'.repeat(16),
  autoReceive: false,
  syncingAutoReceive: false,
  saveFolder: 'Downloads / ArielDrop',
  settingsError: null,
  launchAtStartup: false,
  pending: [],
  pendingKnown: true,
  receiving: null,
  update: { phase: 'idle', release: null, moved: 0, total: 0, error: null },
  downloads: [],
};

const TRANSFER: DirectTransferDto = {
  id: 't1',
  senderDeviceId: null,
  senderName: 'Galaxy S25',
  targetDeviceId: 'me',
  targetDeviceName: null,
  status: 'PENDING',
  totalSize: 3,
  fileCount: 1,
  createdAt: 1,
  expiresAt: 2,
  files: [
    {
      id: 'f1',
      transferId: 't1',
      originalName: '사진.png',
      mimeType: 'image/png',
      size: 3,
      sha256: '',
      hasThumbnail: false,
      width: null,
      height: null,
      sortOrder: 0,
      createdAt: 1,
      downloadUrl: '',
      thumbnailUrl: null,
    },
  ],
};

const DEVICES = (['PENDING', 'APPROVED', 'REVOKED'] as const).map(
  (status): PublicDeviceDto => ({
    id: status.toLowerCase(),
    name: `기기 ${status}`,
    model: null,
    fingerprint: '0123456789abcdef0123456789abcdef',
    status,
    createdAt: 1,
    approvedAt: null,
    revokedAt: null,
    lastUsedAt: null,
  }),
);

const STORAGES = {
  storages: storageList(makeStorage()),
  failed: false,
  onChanged: async () => {},
};
const webSettings = <WebSettingsPanel onBackHome={vi.fn()} {...STORAGES} />;
const deskSettings = <SettingsPanel state={STATE} onBackHome={vi.fn()} {...STORAGES} />;
const transfers = (onDialogueChange = vi.fn(), onTabChange = vi.fn()) => (
  <TransferPanel
    desktopState={STATE}
    onBackHome={vi.fn()}
    onDialogueChange={onDialogueChange}
    onTabChange={onTabChange}
  />
);
const devices = (
  <DevicesPanel
    devices={DEVICES}
    loading={false}
    errorMessage={null}
    onBackHome={vi.fn()}
    onTriggerDialogue={vi.fn()}
    onTapAmbient={vi.fn()}
    onRefresh={vi.fn()}
    onDeviceUpdated={vi.fn()}
    onDeviceDeleted={vi.fn()}
  />
);

const show = (panel: ReactElement) =>
  act(async () => {
    render(panel);
  });
const click = (element: Element) =>
  act(async () => {
    fireEvent.click(element);
  });

const track = () => document.querySelector<HTMLElement>('.tab-slide-track')!;
const pages = () => [...document.querySelectorAll<HTMLElement>('.tab-slide-page')];
const openPage = () => document.querySelector<HTMLElement>('.tab-slide-page[data-active="true"]')!;
const tabs = () =>
  within(document.querySelector<HTMLElement>('.settings-tabs, .transfer-tabs, .devices-tabs')!)
    .getAllByRole('tab');

/** The tab at `index` is picked, and its page is the only one that can be used. */
function expectOpen(index: number) {
  expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(
    tabs().map((_, at) => String(at === index)),
  );
  expect(pages()).toHaveLength(tabs().length);
  pages().forEach((page, at) => {
    const open = at === index;
    expect(page).toHaveAttribute('data-active', String(open));
    expect(page.getAttribute('aria-hidden')).toBe(open ? null : 'true');
    expect(page.hasAttribute('inert')).toBe(!open);
  });
  expect(track().style.transform).toBe(`translateX(${index * -100}%)`);
  expect(track()).not.toHaveClass('no-transition');
}

interface Drag {
  dx: number;
  dy?: number;
  pointerType?: 'touch' | 'pen' | 'mouse';
}
const POINTER = { pointerId: 7, isPrimary: true, button: 0, bubbles: true };

/** Puts a finger on `target` and moves it, without lifting it. */
function drag(target: Element, { dx, dy = 0, pointerType = 'touch' }: Drag) {
  const at = (part: number) => ({
    ...POINTER,
    pointerType,
    clientX: 200 + dx * part,
    clientY: 200 + dy * part,
  });
  fireEvent.pointerDown(target, at(0));
  fireEvent.pointerMove(window, at(0.5));
  fireEvent.pointerMove(window, at(1));
}
const lift = () => fireEvent.pointerUp(window, POINTER);
function swipe(target: Element, options: Drag) {
  drag(target, options);
  lift();
}

beforeEach(() => {
  app.calls.length = 0;
  for (const path of Object.keys(app.replies)) delete app.replies[path];
  for (const key of Object.keys(app.handlers)) delete app.handlers[key];
  Object.assign(app.replies, {
    '/api/v1/share-address': makeShareAddress(),
    '/api/v1/sns/sessions': { x: { connected: false }, pixiv: { connected: false } },
    '/api/v1/shares': { items: [makeShare()], now: Date.now() },
    '/api/v1/direct-transfers/inbox': { pending: [TRANSFER], history: [], historyLimit: 50 },
    '/api/v1/direct-transfers/targets': { items: [] },
  });
});
afterEach(() => vi.restoreAllMocks());

describe.each([
  { name: 'web settings', panel: () => webSettings, labels: ['일반', '서버'] },
  { name: 'desktop settings', panel: () => deskSettings, labels: ['일반', '단축키', '서버'] },
  { name: 'transfer list', panel: () => transfers(), labels: ['공유', '수신'] },
  { name: 'devices', panel: () => devices, labels: ['전체', '대기', '승인', '차단'] },
])('sliding between the tabs: $name', ({ panel, labels }) => {
  const last = labels.length - 1;

  it('opens the page of a clicked tab', async () => {
    await show(panel());
    expect(tabs().map((tab) => tab.textContent!.replace(/\d+$/, ''))).toEqual(labels);
    expectOpen(0);
    await click(tabs()[last]!);
    expectOpen(last);
  });

  it('follows a finger to each tab and back, and resists at both ends', async () => {
    await show(panel());
    drag(openPage(), { dx: 100 });
    expect(track().style.transform).toBe('translateX(calc(0% + 22px))');
    expect(track()).toHaveClass('no-transition');
    lift();
    expectOpen(0);

    for (let index = 0; index < last; index += 1) {
      drag(openPage(), { dx: -100 });
      expect(track().style.transform).toBe(`translateX(calc(${index * -100}% + -100px))`);
      lift();
      expectOpen(index + 1);
    }
    drag(openPage(), { dx: -100 });
    expect(track().style.transform).toBe(`translateX(calc(${last * -100}% + -22px))`);
    lift();
    expectOpen(last);

    for (let index = last; index > 0; index -= 1) {
      swipe(openPage(), { dx: 100 });
      expectOpen(index - 1);
    }
  });

  it('leaves a mouse to select text and a finger to scroll', async () => {
    await show(panel());
    drag(openPage(), { dx: -200, pointerType: 'mouse' });
    expect(track()).not.toHaveClass('no-transition');
    lift();
    expectOpen(0);
    for (const dy of [120, -120, 100]) {
      drag(openPage(), { dx: -100, dy });
      expect(track()).not.toHaveClass('no-transition');
      lift();
      expectOpen(0);
    }
  });
});

describe('swipes that open no tab', () => {
  it('start on a control that needs the movement for itself', async () => {
    await show(deskSettings);
    swipe(screen.getByTestId('desk-quick-send-target'), { dx: -100 });
    expectOpen(0);
    await click(screen.getByTestId('settings-tab-server'));
    await click(await screen.findByTestId('share-address-custom'));
    swipe(screen.getByTestId('share-address-input'), { dx: 100 });
    expectOpen(2);
    // The card around the field still takes them.
    swipe(screen.getByTestId('share-settings-card'), { dx: 100 });
    expectOpen(1);
  });

  it('start on a list of files', async () => {
    await show(transfers());
    await click(screen.getByTestId('transfer-tab-receive'));
    const rail = await screen.findByTestId('inbox-file-rail-t1');
    expect(rail).toHaveAttribute('data-file-rail', 'true');
    swipe(rail.firstElementChild!, { dx: 100 });
    expectOpen(1);
    swipe(screen.getByTestId('inbox-pending-card-t1'), { dx: 100 });
    expectOpen(0);
  });

  it('start in a dialog that a page opened outside of itself', async () => {
    const storages = storageList(makeStorage({ id: 'a' }), makeStorage({ id: 'b' }));
    await show(
      <SettingsPanel state={STATE} onBackHome={vi.fn()} {...STORAGES} storages={storages} />,
    );
    await click(screen.getByTestId('settings-tab-server'));
    await click(screen.getByTestId('storage-delete-b'));
    swipe(screen.getByTestId('alert-dialog'), { dx: 100 });
    expectOpen(2);
  });

  it('are too short, are taken over by the browser or belong to another finger', async () => {
    await show(devices);
    swipe(openPage(), { dx: -41 });
    expectOpen(0);
    drag(openPage(), { dx: -100 });
    fireEvent.pointerCancel(window, POINTER);
    expectOpen(0);
    drag(openPage(), { dx: -100 });
    fireEvent.pointerUp(window, { ...POINTER, pointerId: 8 });
    expect(track()).toHaveClass('no-transition');
    lift();
    expectOpen(1);
    fireEvent.pointerDown(openPage(), { ...POINTER, isPrimary: false, pointerType: 'touch' });
    fireEvent.pointerMove(window, { ...POINTER, clientX: -100 });
    lift();
    expectOpen(1);
  });
});

describe('TabSlide', () => {
  const slide = (props: Partial<Parameters<typeof TabSlide>[0]> = {}) => (
    <TabSlide
      activeIndex={0}
      onPick={vi.fn()}
      scrollClass="inner-scroll"
      pages={[
        { key: 'a', content: <button type="button">첫 버튼</button>, scrollTestId: 'body-a' },
        { key: 'b', content: '둘째' },
      ]}
      {...props}
    />
  );

  it('gives each page a scrolling body of its own', () => {
    render(slide());
    expect(screen.getByTestId('body-a')).toHaveClass('inner-scroll');
    expect(pages().map((page) => page.children.length)).toEqual([1, 1]);
  });

  it('holds back only the one click that ends a swipe', () => {
    const onClick = vi.fn();
    const onPick = vi.fn();
    render(
      slide({
        onPick,
        pages: [
          { key: 'a', content: <button type="button" onClick={onClick}>누르기</button> },
          { key: 'b', content: '둘째' },
        ],
      }),
    );
    const button = screen.getByText('누르기');
    swipe(button, { dx: -20 });
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    // Neither a tap nor scrolling is a swipe.
    swipe(button, { dx: 3 });
    fireEvent.click(button);
    swipe(button, { dx: 5, dy: 30 });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(3);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('lets later clicks through when no click follows the swipe', () => {
    vi.useFakeTimers();
    try {
      const onClick = vi.fn();
      const content = <button type="button" onClick={onClick}>누르기</button>;
      render(slide({ pages: [{ key: 'a', content }, { key: 'b', content: '둘째' }] }));
      swipe(screen.getByText('누르기'), { dx: -100 });
      vi.advanceTimersByTime(50);
      fireEvent.click(screen.getByText('누르기'));
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('slides with a pen, and with a mouse only where it is allowed to', () => {
    const onPick = vi.fn();
    const { rerender } = render(slide({ onPick }));
    swipe(openPage(), { dx: -100, pointerType: 'pen' });
    expect(onPick).toHaveBeenCalledTimes(1);
    swipe(openPage(), { dx: -100, pointerType: 'mouse' });
    expect(onPick).toHaveBeenCalledTimes(1);
    rerender(slide({ onPick, allowMouseSwipe: true }));
    swipe(openPage(), { dx: -100, pointerType: 'mouse' });
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it('measures the finger in the scale the screen is shown at', () => {
    const onPick = vi.fn();
    render(slide({ onPick }));
    const viewport = document.querySelector<HTMLElement>('.tab-slide-viewport')!;
    Object.defineProperty(viewport, 'offsetWidth', { value: 400 });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    drag(openPage(), { dx: -80 });
    expect(track().style.transform).toBe('translateX(calc(0% + -40px))');
    lift();
    expect(onPick).not.toHaveBeenCalled();
    swipe(openPage(), { dx: -84 });
    expect(onPick).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('gives up a swipe when its tab closes meanwhile', () => {
    const onPick = vi.fn();
    const { rerender } = render(slide({ onPick }));
    drag(openPage(), { dx: -100 });
    rerender(slide({ onPick, activeIndex: 1 }));
    expect(track().style.transform).toBe('translateX(-100%)');
    expect(track()).not.toHaveClass('no-transition');
    lift();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('leaves no listener behind when it goes away', () => {
    const watched = ['pointermove', 'pointerup', 'pointercancel', 'click'];
    const open: [string, unknown][] = [];
    const add = window.addEventListener.bind(window) as typeof window.addEventListener;
    const remove = window.removeEventListener.bind(window) as typeof window.removeEventListener;
    vi.spyOn(window, 'addEventListener').mockImplementation(
      (type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
        if (watched.includes(type)) open.push([type, listener]);
        add(type, listener, options as AddEventListenerOptions);
      },
    );
    vi.spyOn(window, 'removeEventListener').mockImplementation(
      (type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
        const at = open.findIndex(([name, item]) => name === type && item === listener);
        if (at >= 0) open.splice(at, 1);
        remove(type, listener, options as EventListenerOptions);
      },
    );
    const dragged = render(slide());
    drag(openPage(), { dx: -100 });
    expect(open.map(([type]) => type).sort()).toEqual(['pointercancel', 'pointermove', 'pointerup']);
    dragged.unmount();
    expect(open).toEqual([]);

    const swiped = render(slide());
    swipe(openPage(), { dx: -100 });
    expect(open.map(([type]) => type)).toEqual(['click']);
    swiped.unmount();
    expect(open).toEqual([]);
  });

  it('stays in place when something in a page scrolls itself into view', () => {
    render(slide());
    const viewport = document.querySelector<HTMLElement>('.tab-slide-viewport')!;
    viewport.scrollLeft = 300;
    fireEvent.scroll(viewport);
    expect(viewport.scrollLeft).toBe(0);
  });
});

describe('what the other tabs keep to themselves', () => {
  it('cancels a recording of a shortcut when its tab is swiped away', async () => {
    const suspended = () =>
      app.calls.filter(([name]) => name === 'suspend_quick_send').map(([, args]) => args.suspended);
    await show(deskSettings);
    await click(screen.getByTestId('settings-tab-shortcuts'));
    const record = screen.getByTestId('desk-quick-send-record');
    await click(record);
    expect(record).toHaveTextContent('입력 대기');
    expect(suspended()).toEqual([true]);

    // On the button itself, where touching alone does not end the recording.
    await act(async () => drag(record, { dx: -100 }));
    expect(record).toHaveTextContent('입력 대기');
    await act(async () => {
      lift();
    });
    expectOpen(2);
    expect(record).toHaveTextContent('변경');
    expect(suspended()).toEqual([true, false]);
    await act(async () => {
      fireEvent.keyDown(window, { code: 'KeyK', ctrlKey: true, altKey: true });
    });
    expect(app.calls.some(([name]) => name === 'set_quick_send')).toBe(false);
  });

  it('tells only the line of the open transfer list', async () => {
    const onDialogueChange = vi.fn();
    const onTabChange = vi.fn();
    await show(transfers(onDialogueChange, onTabChange));
    await screen.findByTestId('inbox-pending-card-t1');
    const lines = () => onDialogueChange.mock.calls.map(([line]) => line.text as string);
    expect(lines().at(-1)).toBe('지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.');
    expect(lines().some((line) => line.includes('안 받은 파일'))).toBe(false);
    expect(screen.getByTestId('transfer-panel')).toBeInTheDocument();
    expectOpen(0);

    onDialogueChange.mockClear();
    await act(async () => swipe(openPage(), { dx: -100 }));
    expect(onTabChange).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('desk-inbox-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('transfer-panel')).toBeNull();
    expectOpen(1);
    await waitFor(() =>
      expect(lines().at(-1)).toBe('아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요.'),
    );
    expect(lines().some((line) => line.includes('링크'))).toBe(false);

    // The browser ends the swipe with a click, which counts for nothing.
    fireEvent.click(openPage());
    // The button above the lists loads the open one.
    const asked = (path: string) => app.calls.filter(([, args]) => args.path === path).length;
    const before = [asked('/api/v1/shares'), asked('/api/v1/direct-transfers/inbox')];
    await click(screen.getByTestId('panel-refresh-btn'));
    expect([asked('/api/v1/shares'), asked('/api/v1/direct-transfers/inbox')]).toEqual([
      before[0],
      before[1]! + 1,
    ]);
  });

  it('shows the dialogs of a list outside of the sliding pages', async () => {
    await show(transfers());
    const viewport = document.querySelector('.tab-slide-viewport')!;
    await click(await screen.findByTestId('share-edit-s1'));
    expect(viewport).not.toContainElement(screen.getByTestId('share-dialog'));
    fireEvent.keyDown(document, { key: 'Escape' });
    await click(screen.getByTestId('share-revoke-s1'));
    expect(viewport).not.toContainElement(screen.getByTestId('alert-dialog'));
  });

  it('cancels an in-flight share-address check when leaving the server tab', async () => {
    let finishCheck!: (value: unknown) => void;
    app.handlers['POST /api/v1/share-address/check'] = () =>
      new Promise((resolve) => {
        finishCheck = resolve;
      });
    await show(deskSettings);
    await click(screen.getByTestId('settings-tab-server'));
    await click(await screen.findByTestId('share-address-custom'));
    fireEvent.change(screen.getByTestId('share-address-input'), {
      target: { value: 'https://files.example.com/share' },
    });
    await click(screen.getByTestId('share-address-save'));
    expect(screen.getByTestId('share-address-status')).toHaveTextContent('확인 중');

    // Leave the server tab before the check settles.
    await act(async () => swipe(openPage(), { dx: 100 }));
    expectOpen(1);
    await act(async () => {
      finishCheck({ url: 'https://files.example.com/share', checkId: 'chk-1' });
    });

    const patchCalls = app.calls.filter(
      ([cmd, args]) => cmd === 'request' && args.method === 'PATCH' && args.path === '/api/v1/share-address',
    );
    expect(patchCalls).toHaveLength(0);
  });

  it('does not remount or refetch ShareSettingsCard when leaving after focusShareAddress', async () => {
    app.replies['/api/v1/share-address'] = makeShareAddress({ defaultUrl: null, url: null });
    await show(<SettingsPanel state={STATE} onBackHome={vi.fn()} focusShareAddress {...STORAGES} />);
    await screen.findByTestId('share-address-input');
    const getCount = () =>
      app.calls.filter(
        ([cmd, args]) => cmd === 'request' && args.method === 'GET' && args.path === '/api/v1/share-address',
      ).length;
    expect(getCount()).toBe(1);

    await click(screen.getByTestId('settings-tab-general'));
    expect(getCount()).toBe(1);
    // Returning resets the inner tab back to default without refetching.
    await click(screen.getByTestId('settings-tab-server'));
    expect(getCount()).toBe(1);
    expect(screen.getByTestId('share-default-url')).toBeInTheDocument();
  });

  it('retries share-address and SNS loading when opening the server tab after an initial failure', async () => {
    let failAddress = true;
    let failSns = true;
    app.handlers['GET /api/v1/share-address'] = () => {
      if (failAddress) return Promise.reject(new Error('offline'));
      return makeShareAddress();
    };
    app.handlers['GET /api/v1/sns/sessions'] = () => {
      if (failSns) return Promise.reject(new Error('offline'));
      return { x: { connected: true }, pixiv: { connected: false } };
    };
    await show(deskSettings);
    await waitFor(() =>
      expect(screen.getByTestId('sns-settings-error')).toBeInTheDocument(),
    );

    failAddress = false;
    failSns = false;
    await click(screen.getByTestId('settings-tab-server'));
    expect(await screen.findByTestId('share-default-url')).toBeInTheDocument();
    expect(await screen.findByTestId('sns-status-x')).toHaveTextContent('연결됨');
  });

  it('resets a settings tab back to its top when returning by click or swipe', async () => {
    await show(deskSettings);
    const generalScroll = openPage().firstElementChild as HTMLElement;
    generalScroll.scrollTop = 180;
    await click(screen.getByTestId('settings-tab-shortcuts'));
    // Leaving keeps the departing page from jumping during its slide-out.
    expect(generalScroll.scrollTop).toBe(180);
    // Dragging back resets the incoming neighbor right before it slides in.
    drag(openPage(), { dx: 100 });
    expect(generalScroll.scrollTop).toBe(0);
    lift();
    expectOpen(0);
  });
});
