import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

import { SharePage } from '../share/SharePage';

const OPEN = {
  state: 'open',
  title: '여행',
  bundleCreatedAt: Date.parse('2026-12-19T07:40:00Z'),
  files: [
    { name: 'a.png', size: 1024, mimeType: 'image/png' },
    { name: 'b.pdf', size: 2048, mimeType: 'application/pdf' },
  ],
  totalSize: 3072,
  expiresAt: 5 * 3_600_000,
  remaining: 1 as number | null,
  now: 0,
};
const fetchMock = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
const refuse = (status: number, code: string) => reply({ error: { code, message: code } }, status);

async function open() {
  render(<SharePage />);
  await act(async () => {});
}
const click = (testId: string) =>
  act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
const unlock = async (password: string) => {
  fireEvent.change(screen.getByTestId('public-password'), { target: { value: password } });
  await click('public-unlock');
};

/** Addresses the browser was sent to. */
let followed: string[];

beforeEach(() => {
  followed = [];
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    followed.push(this.getAttribute('href')!);
  });
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('share page', () => {
  it('shows the bundle and lets the browser download it', async () => {
    reply(OPEN);
    await open();
    expect(fetchMock.mock.calls[0]![0]).toBe('info');
    const card = screen.getByTestId('public-open');
    for (const text of ['여행', '2개, 3.0 KB', '5시간 남음', 'a.png', '1.0 KB', 'b.pdf']) {
      expect(card).toHaveTextContent(text);
    }
    expect(screen.getByTestId('public-remaining')).toHaveTextContent('1회');

    reply({ path: 'file/ticket', remaining: 0 });
    await click('public-download');
    const [path, init] = fetchMock.mock.calls[1]!;
    expect(path).toBe('download');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'X-Ariel-Share': '1', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(followed).toEqual(['file/ticket']);
    expect(screen.getByRole('status')).toHaveTextContent('다운로드를 시작했어요');
    expect(screen.getByTestId('public-remaining')).toHaveTextContent('0회');
    expect(screen.getByTestId('public-download')).toBeDisabled();
  });

  it('names a bundle without a title by its time, and a missing limit', async () => {
    reply({ ...OPEN, title: null, remaining: null });
    await open();
    expect(screen.getByTestId('public-open')).toHaveTextContent('2026-12-19 16:40');
    expect(screen.getByTestId('public-remaining')).toHaveTextContent('무제한');
  });

  it('shows nothing of a locked bundle until the password is right', async () => {
    reply({ state: 'locked' });
    await open();
    expect(document.body).not.toHaveTextContent('여행');
    refuse(401, 'SHARE_PASSWORD_WRONG');
    await unlock('no');
    expect(screen.getByRole('alert')).toHaveTextContent('비밀번호가 맞지 않아요');
    expect(screen.getByTestId('public-password')).toHaveValue('');
    expect(screen.getByTestId('public-password')).toHaveFocus();
    refuse(429, 'SHARE_PASSWORD_LOCKED');
    await unlock('again');
    expect(screen.getByRole('alert')).toHaveTextContent('잠시 뒤에 다시 입력해 주세요');
    reply(OPEN);
    await unlock('1225');
    expect(fetchMock.mock.calls.at(-1)![1]!.body).toBe('{"password":"1225"}');
    expect(screen.getByTestId('public-open')).toHaveTextContent('여행');
  });

  it('tells that a link is over, also when that happens on the page', async () => {
    reply({ state: 'closed' });
    await open();
    expect(screen.getByTestId('public-closed')).toHaveTextContent('받을 수 없는 링크예요');
  });

  it.each([
    [410, 'SHARE_CLOSED', 'public-closed'],
    [401, 'SHARE_PASSWORD_REQUIRED', 'public-locked'],
  ])('follows a refused download (%i)', async (status, code, card) => {
    reply(OPEN);
    await open();
    refuse(status, code);
    await click('public-download');
    expect(screen.getByTestId(card)).toBeInTheDocument();
    expect(followed).toEqual([]);
  });
});
