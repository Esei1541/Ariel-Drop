import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { ShareAddressDto, ShareDto } from '../src/types/api';
import {
  checkShareForm,
  newShareForm,
  parseShareBase,
  shareChanges,
  shareLeftText,
} from '../src/utils/shares';
import { makeShare, makeShareAddress } from './shareFixtures';
import { makeStorage, storageList } from './storageFixtures';

const HOUR = 3_600_000;

const BUNDLE = {
  id: 'b1',
  title: '여행',
  memo: null,
  totalSize: 3 * 1024 * 1024,
  fileCount: 6,
  createdAt: 1,
  uploadedByDeviceId: null,
  bookmarked: false,
  tags: [],
  archiveUrl: '/api/v1/bundles/b1/archive',
  files: [],
};

type Reply = { status?: number; body: unknown };
/** What the server knows, and how it answers when a test wants something else. */
let address: ShareAddressDto;
let shares: ShareDto[];
let replies: Record<string, () => Reply | Promise<Reply>>;
let sent: { method: string; path: string; body: unknown }[];

const failure = (status: number, code: string, details?: unknown): Reply => ({
  status,
  body: { error: { code, message: code, details } },
});
const sentTo = (route: string) =>
  sent.filter(({ method, path }) => `${method} ${path}` === route).map(({ body }) => body);

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const type = (testId: string, value: string) =>
  act(async () => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  });
const pick = (testId: string) => click(screen.getByTestId(testId));

async function openAt(path: string) {
  window.history.replaceState({}, '', path);
  render(<App />);
  await act(async () => {});
}

beforeEach(() => {
  address = makeShareAddress();
  shares = [];
  replies = {};
  sent = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0]!;
    const method = init?.method ?? 'GET';
    sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const defaults: Record<string, unknown> = {
      'GET /api/v1/storages': storageList(makeStorage({ bundleCount: 1 })),
      'GET /api/v1/bundles': { items: [BUNDLE], total: 1, limit: 50, offset: 0 },
      'GET /api/v1/tags': { tags: [] },
      'GET /api/v1/admin/devices': { items: [] },
      'GET /api/v1/shares': { items: shares, now: Date.now() },
      'GET /api/v1/share-address': address,
    };
    const route = `${method} ${path}`;
    const { status = 200, body } = (await replies[route]?.()) ?? { body: defaults[route] ?? {} };
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('share helpers', () => {
  it('tells the time that is left', () => {
    expect(shareLeftText(59 * 60_000, 0)).toBe('59분 남음');
    expect(shareLeftText(-1, 0)).toBe('0분 남음');
    expect(shareLeftText(71.9 * HOUR, 0)).toBe('71시간 남음');
    expect(shareLeftText(144 * HOUR, 0)).toBe('6일 남음');
  });

  it('takes any https address and drops the slashes at its end', () => {
    expect(parseShareBase(' https://Files.example.com:8443/a/b// ')).toBe(
      'https://files.example.com:8443/a/b',
    );
    expect(parseShareBase('https://files.example.com')).toBe('https://files.example.com');
    for (const wrong of [
      'http://files.example.com/share',
      'https://',
      'https://user@files.example.com',
      'https://files.example.com/share?x=1',
      'https://files.example.com/#x',
      'files.example.com',
    ]) {
      expect(parseShareBase(wrong), wrong).toBeNull();
    }
  });

  it('lets a used up link change anything but to a limit it already passed', () => {
    const share = makeShare({ maxDownloads: 5, usedDownloads: 5, hasPassword: true });
    const form = newShareForm(share);
    expect(checkShareForm(form, share, 0).ok).toBe(true);
    expect(checkShareForm({ ...form, count: 1 }, share, 0)).toMatchObject({
      ok: false,
      countHint: '이미 5회 받았어요',
    });
    const reset = { ...form, count: 1, reset: true };
    const check = checkShareForm(reset, share, 0);
    expect(check).toMatchObject({ ok: true, used: 0, countHint: '남은 횟수 1회' });
    expect(shareChanges(reset, share, check)).toEqual({ maxDownloads: 1, resetDownloads: true });
    expect(shareChanges(form, share, checkShareForm(form, share, 0))).toEqual({});
    expect(shareChanges({ ...form, passOn: false }, share, check)).toMatchObject({ password: null });
  });
});

describe('making a link', () => {
  it('sends the picked limits and shows the link', async () => {
    replies['POST /api/v1/bundles/b1/shares'] = () => ({
      status: 201,
      body: { share: makeShare({ maxDownloads: 10, usedDownloads: 0, hasPassword: true }) },
    });
    await openAt('/download');
    await pick('bundle-more-btn-b1');
    await pick('bundle-share-btn-b1');
    const dialog = screen.getByTestId('share-dialog');
    expect(dialog).toHaveTextContent('여행');
    expect(screen.getByTestId('share-expiry-24h')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('share-count-1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('share-expiry-hint')).toHaveTextContent(/까지$/);

    await pick('share-expiry-custom');
    expect(screen.getByTestId('share-expiry-input')).toHaveFocus();
    expect(screen.getByTestId('share-submit-btn')).toBeDisabled();
    await type('share-expiry-input', '3x1');
    expect(screen.getByTestId('share-expiry-input')).toHaveValue('31');
    await pick('share-unit-d');
    expect(screen.getByTestId('share-expiry-hint')).toHaveTextContent('최대 30일');
    await type('share-expiry-input', '3');
    await pick('share-count-custom');
    await type('share-count-input', '100');
    expect(screen.getByTestId('share-count-hint')).toHaveTextContent('최대 99회');
    await type('share-count-input', '10');
    await pick('share-pass-toggle');
    expect(screen.getByTestId('share-submit-btn')).toBeDisabled();
    await type('share-pass-input', '1225');
    await pick('share-submit-btn');

    expect(sentTo('POST /api/v1/bundles/b1/shares')).toEqual([
      { expiresInSec: 3 * 86_400, maxDownloads: 10, password: '1225' },
    ]);
    expect(dialog).toHaveTextContent('링크를 만들었어요');
    expect(screen.getByTestId('share-url')).toHaveTextContent(
      'https://files.example.com/share/code-s1',
    );
    expect(dialog).toHaveTextContent('10 / 10회');
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await pick('share-copy-btn');
    expect(writeText).toHaveBeenCalledWith('https://files.example.com/share/code-s1');
    expect(screen.getByTestId('share-copy-btn')).toHaveTextContent('복사됨');
    await pick('share-close-btn');
    expect(screen.queryByTestId('share-dialog')).toBeNull();
  });

  it('sends no limit and no password by default, and keeps the form after a failure', async () => {
    replies['POST /api/v1/bundles/b1/shares'] = () => failure(404, 'BUNDLE_NOT_FOUND');
    await openAt('/download');
    await pick('bundle-more-btn-b1');
    await pick('bundle-share-btn-b1');
    await pick('share-count-unlimited');
    await pick('share-submit-btn');
    expect(sentTo('POST /api/v1/bundles/b1/shares')).toEqual([
      { expiresInSec: 86_400, maxDownloads: null, password: null },
    ]);
    expect(screen.getByTestId('share-error')).toHaveTextContent('묶음을 찾을 수 없습니다.');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('share-dialog')).toBeNull();
  });

  it('leads to the settings while there is no address', async () => {
    address = makeShareAddress({ defaultUrl: null, url: null });
    await openAt('/download');
    await pick('bundle-more-btn-b1');
    await pick('bundle-share-btn-b1');
    expect(screen.getByTestId('alert-dialog')).toHaveTextContent(
      '외부 공유 주소를 먼저 정해 주세요',
    );
    await pick('alert-confirm-btn');
    expect(screen.getByTestId('settings-tab-server')).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('share-address-input')).toHaveFocus();
    expect(window.location.pathname).toBe('/settings');
  });

  it('asks for the address when it got lost meanwhile', async () => {
    replies['POST /api/v1/bundles/b1/shares'] = () => failure(409, 'SHARE_ADDRESS_MISSING');
    await openAt('/download');
    await pick('bundle-more-btn-b1');
    await pick('bundle-share-btn-b1');
    await pick('share-submit-btn');
    expect(screen.queryByTestId('share-dialog')).toBeNull();
    expect(screen.getByTestId('alert-dialog')).toBeInTheDocument();
  });
});

describe('transfer list of the web page', () => {
  it('shows the links without tabs', async () => {
    shares = [
      makeShare(),
      makeShare({ id: 's2', title: null, maxDownloads: null, usedDownloads: 2, hasPassword: true }),
      makeShare({ id: 's3', maxDownloads: 1, url: null }),
    ];
    await openAt('/');
    await pick('pc-nav-transfers');
    expect(window.location.pathname).toBe('/transfers');
    expect(screen.queryByRole('tablist')).toBeNull();
    const card = screen.getByTestId('share-card-s1');
    for (const text of ['공개 중', '6개 파일, 3.0 MB', '23시간 남음', '4 / 5회', '없음']) {
      expect(card).toHaveTextContent(text);
    }
    expect(card).toHaveTextContent('files.example.com/share/code-s1');
    const unlimited = screen.getByTestId('share-card-s2');
    expect(unlimited).toHaveTextContent('2026-12-19 16:40');
    expect(unlimited).toHaveTextContent('무제한');
    const usedUp = screen.getByTestId('share-card-s3');
    expect(usedUp).toHaveClass('used-up');
    expect(usedUp).toHaveTextContent('횟수 소진');
    expect(usedUp).toHaveTextContent('외부 공유 주소 없음');
    expect(screen.getByTestId('share-copy-s3')).toBeDisabled();
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent(
      '지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.',
    );
  });

  it('changes a link', async () => {
    shares = [makeShare({ usedDownloads: 2 })];
    replies['PATCH /api/v1/shares/s1'] = () => ({
      body: { share: makeShare({ maxDownloads: 1, usedDownloads: 0 }) },
    });
    await openAt('/transfers');
    await pick('share-edit-s1');
    expect(screen.getByTestId('share-expiry-keep')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('share-count-hint')).toHaveTextContent('남은 횟수 3회');
    await pick('share-count-1');
    expect(screen.getByTestId('share-count-hint')).toHaveTextContent('이미 2회 받았어요');
    expect(screen.getByTestId('share-submit-btn')).toBeDisabled();
    await pick('share-reset-btn');
    expect(screen.getByTestId('share-used')).toHaveTextContent('받은 횟수0회되돌리기');
    await pick('share-submit-btn');
    expect(sentTo('PATCH /api/v1/shares/s1')).toEqual([{ maxDownloads: 1, resetDownloads: true }]);
    expect(screen.queryByTestId('share-dialog')).toBeNull();
    expect(screen.getByTestId('share-card-s1')).toHaveTextContent('1 / 1회');
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent(
      '바꿔 뒀어요. 링크는 그대로 쓰면 돼요.',
    );
  });

  it('closes a link after a question', async () => {
    shares = [makeShare()];
    replies['DELETE /api/v1/shares/s1'] = () => ({ body: { deleted: true, id: 's1' } });
    await openAt('/transfers');
    await pick('share-revoke-s1');
    const alert = screen.getByTestId('alert-dialog');
    expect(alert).toHaveTextContent("'여행' 링크를 회수할까요?");
    expect(alert).toHaveTextContent('이 링크로는 더 이상 받을 수 없게 됩니다.');
    await click(within(alert).getByText('회수'));
    expect(sentTo('DELETE /api/v1/shares/s1')).toHaveLength(1);
    expect(screen.getByTestId('shares-empty')).toHaveTextContent('공유 중인 링크가 없어요');
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent(
      '링크를 닫았어요. 이제 아무도 못 열어요.',
    );
  });

  it('shows a failed load and loads again', async () => {
    replies['GET /api/v1/shares'] = () => failure(500, 'INTERNAL');
    await openAt('/transfers');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('shares-empty')).toBeNull();
    delete replies['GET /api/v1/shares'];
    shares = [makeShare()];
    await pick('panel-refresh-btn');
    expect(screen.getByTestId('share-card-s1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('address of the links', () => {
  const DOMAIN = 'https://files.example.com/share';
  const custom = (changes: Partial<ShareAddressDto> = {}) =>
    makeShareAddress({ mode: 'custom', customUrl: DOMAIN, verified: true, ...changes });
  const status = () => screen.getByTestId('share-address-status');
  const openSettings = async () => {
    await openAt('/settings');
    await pick('settings-tab-server');
    await screen.findByTestId('share-address-status');
  };

  it('checks a domain and saves it with that check', async () => {
    replies['POST /api/v1/share-address/check'] = () => ({ body: { url: DOMAIN, checkId: 'c1' } });
    replies['PATCH /api/v1/share-address'] = () => ({ body: custom() });
    await openSettings();
    expect(status()).toHaveTextContent('연결됨');
    expect(screen.getByTestId('share-default-url')).toHaveTextContent(
      'https://drop.example.com:10000/share',
    );
    await pick('share-address-custom');
    expect(status()).toBeEmptyDOMElement();
    expect(screen.getByTestId('share-address-save')).toBeDisabled();
    await type('share-address-input', 'http://files.example.com');
    expect(status()).toHaveTextContent('https 주소를 입력해 주세요');
    await type('share-address-input', `${DOMAIN}/`);
    await pick('share-address-save');
    expect(sentTo('POST /api/v1/share-address/check')).toEqual([{ url: DOMAIN }]);
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([
      { mode: 'custom', url: DOMAIN, checkId: 'c1' },
    ]);
    expect(status()).toHaveTextContent('연결됨');
    expect(screen.getByTestId('share-address-save')).toBeDisabled();
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent(
      '바꿔 뒀어요. 이제 링크는 이 주소로 나가요.',
    );
  });

  it('gives up a check when the domain is edited or the screen is left', async () => {
    const answers: ((reply: Reply) => void)[] = [];
    replies['POST /api/v1/share-address/check'] = () =>
      new Promise((resolve) => answers.push(resolve));
    await openSettings();
    await pick('share-address-custom');
    for (const leave of [
      () => type('share-address-input', `${DOMAIN}/new`),
      () => pick('panel-back-home-btn'),
    ]) {
      await type('share-address-input', DOMAIN);
      await pick('share-address-save');
      expect(status()).toHaveTextContent('확인 중');
      expect(screen.getByTestId('share-address-save')).toBeDisabled();
      await leave();
      await act(async () => answers.pop()!({ body: { url: DOMAIN, checkId: 'c1' } }));
    }
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([]);
  });

  it('keeps the tab while a checked domain is being saved', async () => {
    let answer: (reply: Reply) => void = () => {};
    replies['POST /api/v1/share-address/check'] = () => ({ body: { url: DOMAIN, checkId: 'c1' } });
    replies['PATCH /api/v1/share-address'] = () => new Promise((resolve) => (answer = resolve));
    await openSettings();
    await pick('share-address-custom');
    await type('share-address-input', DOMAIN);
    await pick('share-address-save');
    await pick('share-address-default');
    expect(screen.getByTestId('share-address-input')).toHaveValue(DOMAIN);
    await act(async () => answer({ body: custom() }));
    expect(status()).toHaveTextContent('연결됨');

    replies['PATCH /api/v1/share-address'] = () => ({ body: makeShareAddress({ customUrl: DOMAIN }) });
    await pick('share-address-default');
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([
      { mode: 'custom', url: DOMAIN, checkId: 'c1' },
      { mode: 'default' },
    ]);
  });

  it('explains a failed check and can save the domain all the same', async () => {
    replies['POST /api/v1/share-address/check'] = () =>
      failure(422, 'SHARE_ADDRESS_UNREACHABLE', { reason: 'private', address });
    replies['PATCH /api/v1/share-address'] = () => ({ body: custom({ verified: false }) });
    await openSettings();
    await pick('share-address-custom');
    await type('share-address-input', DOMAIN);
    await pick('share-address-save');
    expect(status()).toHaveTextContent('연결 불가');
    const reason = screen.getByTestId('share-address-failure');
    expect(reason).toHaveTextContent('외부에서 접속할 수 없는 주소예요');
    expect(reason).toHaveTextContent('http://127.0.0.1:8781');
    expect(screen.getByTestId('share-address-save')).toHaveTextContent('다시 확인');
    await pick('share-address-keep');
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([{ mode: 'custom', url: DOMAIN }]);
    expect(status()).toHaveTextContent('확인 불가');
    expect(screen.queryByTestId('share-address-failure')).toBeNull();
    expect(screen.getByTestId('share-address-save')).toHaveTextContent('다시 확인');
  });

  it('takes back that a saved domain was reached', async () => {
    address = custom({ verified: false });
    replies['POST /api/v1/share-address/check'] = () =>
      failure(422, 'SHARE_ADDRESS_UNREACHABLE', { reason: 'other', address });
    await openSettings();
    await pick('share-address-save');
    expect(screen.getByTestId('share-address-failure')).toHaveTextContent(
      '이 서버로 연결되지 않는 주소예요',
    );
    expect(screen.queryByTestId('share-address-keep')).toBeNull();
  });

  it('goes back to the default address by its tab or an empty field', async () => {
    address = custom();
    replies['PATCH /api/v1/share-address'] = () => ({ body: makeShareAddress({ customUrl: DOMAIN }) });
    await openSettings();
    expect(screen.getByTestId('share-address-input')).toHaveValue(DOMAIN);
    await pick('share-address-default');
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([{ mode: 'default' }]);
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('기본 주소로 돌려놨어요.');
    // The domain stays in its field, and is used again only once it is saved.
    await pick('share-address-custom');
    expect(screen.getByTestId('share-address-input')).toHaveValue(DOMAIN);
    expect(sentTo('PATCH /api/v1/share-address')).toHaveLength(1);
  });

  it('forgets the domain when an empty field is saved', async () => {
    address = custom();
    replies['PATCH /api/v1/share-address'] = () => ({
      body: makeShareAddress({ defaultUrl: null, url: null }),
    });
    await openSettings();
    await type('share-address-input', '');
    await pick('share-address-save');
    expect(sentTo('PATCH /api/v1/share-address')).toEqual([{ mode: 'default', forgetCustom: true }]);
    expect(screen.getByTestId('share-default-url')).toHaveTextContent(
      '승인된 앱이 외부에서 접속하면 정해져요',
    );
    expect(status()).toBeEmptyDOMElement();
  });

  it('keeps the domain in use when a change fails', async () => {
    address = custom();
    replies['PATCH /api/v1/share-address'] = () => failure(500, 'INTERNAL');
    await openSettings();
    await pick('share-address-default');
    expect(screen.getByTestId('share-address-error')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('share-address-input')).toHaveValue(DOMAIN));
  });
});
