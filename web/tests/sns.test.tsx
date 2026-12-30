import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectTransferPanel } from '../src/components/DirectTransferPanel';
import { UploadPanel } from '../src/components/UploadPanel';
import { WebSettingsPanel } from '../src/components/WebSettingsPanel';
import type { BundleDto, SnsJobDto } from '../src/types/api';
import { toUploadItems } from '../src/utils/snsFiles';
import { findSnsLink, parseSnsUrl } from '../src/utils/snsUrl';
import { makeShareAddress } from './shareFixtures';
import { makeStorage, storageList } from './storageFixtures';

const LINK = 'https://x.com/sample_artist/status/1890';
const OTHER_LINK = 'https://www.pixiv.net/artworks/123';
const OFF = { connected: false, accountHint: null, updatedAt: null };

function makeJob(jobId: string, names: string[], changes: Partial<SnsJobDto> = {}): SnsJobDto {
  return {
    jobId,
    provider: 'x',
    sourceUrl: LINK,
    title: null,
    author: 'sample_artist',
    expiresAt: Date.now() + 1_800_000,
    files: names.map((originalName, sortOrder) => ({
      id: `${jobId}-${sortOrder + 1}`,
      originalName,
      mimeType: originalName.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
      size: 1024 * 1024,
      sha256: '',
      width: 10,
      height: 10,
      durationSec: originalName.endsWith('.mp4') ? 72 : null,
      hasThumbnail: true,
      sortOrder,
    })),
    ...changes,
  };
}

type Reply = { status?: number; body: unknown };
type Request = { method: string; path: string; body: unknown; signal?: AbortSignal | null };

let replies: Record<string, (request: Request) => Reply | Promise<Reply>>;
let sent: Request[];
/** Uploads that wait for an answer. */
let uploads: { url: string; form: FormData; answer: (status: number, body: unknown) => Promise<void> }[];

const sentTo = (route: string) => sent.filter(({ method, path }) => `${method} ${path}` === route);

beforeEach(() => {
  sent = [];
  uploads = [];
  replies = {
    'GET /api/v1/direct-transfers/targets': () => ({
      body: {
        items: [
          {
            id: 'd1',
            name: '내 갤럭시',
            model: null,
            directReceiveEnabled: true,
            hasFcmToken: true,
            lastUsedAt: 1,
          },
        ],
      },
    }),
    'GET /api/v1/storages': () => ({ body: storageList(makeStorage()) }),
    'GET /api/v1/share-address': () => ({ body: makeShareAddress() }),
    'GET /api/v1/sns/sessions': () => ({ body: { x: OFF, pixiv: OFF } }),
  };
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const request = {
      method: init?.method ?? 'GET',
      path: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      signal: init?.signal,
    };
    sent.push(request);
    const reply = replies[`${request.method} ${request.path}`];
    const { status = 200, body } = reply ? await reply(request) : { body: { deleted: true } };
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      status = 0;
      responseText = '';
      private url = '';
      onload?: () => void;
      onabort?: () => void;
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      abort() {
        this.onabort?.();
      }
      send(form: FormData) {
        const answer = async (status: number, body: unknown) => {
          this.status = status;
          this.responseText = JSON.stringify(body);
          await act(async () => this.onload?.());
        };
        uploads.push({ url: this.url, form, answer });
      }
    },
  );
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});

const failure = (status: number, code: string, details?: unknown) => ({
  status,
  body: { error: { code, message: code, details } },
});

/** Pastes and tells whether the page took the paste over. */
async function paste(text: string, files: File[] = [], target: EventTarget = window) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
      files,
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    },
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const click = (testId: string) =>
  act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });

const names = (testId: string) =>
  within(screen.getByTestId(testId))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.name, .doc-name')?.textContent);

function renderUpload(storage = makeStorage()) {
  const onUploadComplete = vi.fn();
  const view = render(
    <UploadPanel
      storages={[storage]}
      storage={storage}
      onBackHome={vi.fn()}
      onTriggerDialogue={vi.fn()}
      onTapAmbient={vi.fn()}
      onUploadComplete={onUploadComplete}
    />,
  );
  return { ...view, onUploadComplete };
}

const pickLocal = (testId: string, name: string) =>
  act(async () => {
    fireEvent.change(screen.getByTestId(testId), {
      target: { files: [new File(['abc'], name, { type: 'text/plain' })] },
    });
  });

/** Answers each extraction when the test says so. */
function holdExtractions() {
  const waiting: ((reply: Reply) => void)[] = [];
  replies['POST /api/v1/sns/extract'] = ({ signal }) =>
    new Promise((resolve, reject) => {
      waiting.push(resolve);
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  return (index: number, reply: Reply) => act(async () => waiting[index]!(reply));
}

describe('links to posts', () => {
  it('knows the posts of every service', () => {
    const posts: Record<string, string[]> = {
      x: [
        LINK,
        'https://twitter.com/a_b/status/12?s=20',
        'https://mobile.x.com/i/web/status/12/photo/1',
        'http://www.x.com/i/status/12',
      ],
      pixiv: [
        OTHER_LINK,
        'https://pixiv.net/en/artworks/9',
        'https://www.pixiv.net/member_illust.php?mode=medium&illust_id=5',
      ],
      bluesky: [
        'https://bsky.app/profile/a.bsky.social/post/3k2a',
        'https://bsky.app/profile/did:plc:abc/post/3k2a',
      ],
      reddit: [
        'https://www.reddit.com/r/pics/comments/1abcd/some_title/',
        'https://old.reddit.com/gallery/1abcd',
        'https://www.reddit.com/r/pics/s/AbCdEf',
        'https://redd.it/1abcd',
        'https://v.redd.it/abc123',
      ],
      tiktok: [
        'https://www.tiktok.com/@some.one/video/7123',
        'https://www.tiktok.com/@some.one/photo/7123',
        'https://vt.tiktok.com/ZSabc/',
        'https://vm.tiktok.com/ZSabc',
      ],
    };
    for (const [provider, urls] of Object.entries(posts)) {
      for (const url of urls) expect(parseSnsUrl(url), url).toMatchObject({ provider });
    }
  });

  it('turns the mirrors of X into links that the server takes', () => {
    for (const host of ['fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'www.fixvx.com']) {
      expect(parseSnsUrl(`https://${host}/a/status/12/photo/1`)).toEqual({
        provider: 'x',
        url: 'https://x.com/i/status/12',
      });
    }
  });

  it('refuses everything else', () => {
    for (const url of [
      'https://x.com/sample_artist',
      'https://x.com.evil.example/a/status/12',
      'https://user@x.com/a/status/12',
      'https://x.com:8443/a/status/12',
      'https://fxtwitter.com/a',
      'https://www.pixiv.net/users/3',
      'https://www.reddit.com/r/pics/',
      'https://example.com/a/status/12',
      'ftp://x.com/a/status/12',
      'x.com/a/status/12',
      '글',
      '',
    ]) {
      expect(parseSnsUrl(url), url).toBeNull();
    }
  });

  it('finds a link among other text', () => {
    expect(findSnsLink(`이 그림 봐 (${LINK}).`)?.url).toBe(LINK);
    expect(findSnsLink(`${LINK}를 봐`)?.url).toBe(LINK);
    expect(findSnsLink(`https://example.com/ 그리고\n${OTHER_LINK}`)?.url).toBe(OTHER_LINK);
    expect(findSnsLink('https://example.com/a 그냥 글')).toBeNull();
  });

  it('names the order of all files once extracted ones are among them', () => {
    const local = new File(['a'], 'a.txt');
    const media = (id: string) => ({
      snsJobId: 'j',
      snsFileId: id,
      expiresAt: 0,
      name: id,
      type: 'image/png',
      size: 1,
      lastModified: 0,
      hasThumbnail: false,
      durationSec: null,
    });
    expect(toUploadItems([local], ['b1'])).toEqual({ files: [local] });
    expect(toUploadItems([media('1'), local, media('2')], ['b1'])).toEqual({
      files: [local],
      snsSources: [{ jobId: 'j', fileIds: ['1', '2'] }],
      itemOrder: [
        { kind: 'bundle', fileId: 'b1' },
        { kind: 'sns', jobId: 'j', fileId: '1' },
        { kind: 'local', index: 0 },
        { kind: 'sns', jobId: 'j', fileId: '2' },
      ],
    });
  });
});

describe('pasting a link on the upload screen', () => {
  it('leaves links in the fields and other text alone, and prefers files', async () => {
    renderUpload();
    const title = screen.getByTestId('upload-title-input');
    title.focus();
    expect(await paste(LINK, [], title)).toBe(false);
    title.blur();
    expect(await paste('그냥 글')).toBe(false);
    expect(await paste(LINK, [new File(['a'], 'a.txt')])).toBe(true);
    expect(sentTo('POST /api/v1/sns/extract')).toEqual([]);
    expect(names('upload-file-rail')).toEqual(['a.txt']);
  });

  it('adds the media behind the picked files in the order of the links and uploads the mix', async () => {
    const answer = holdExtractions();
    const { onUploadComplete } = renderUpload();
    await pickLocal('upload-file-input', '먼저.txt');
    expect(await paste(LINK)).toBe(true);
    // The picked file stays while the media is on its way.
    expect(names('upload-file-rail')).toEqual(['먼저.txt']);
    expect(screen.getByTestId('sns-loading')).toHaveClass('compact');
    expect(screen.getByTestId('upload-submit-btn')).toBeDisabled();
    await paste(OTHER_LINK);
    await paste(OTHER_LINK);
    expect(sentTo('POST /api/v1/sns/extract').map(({ body }) => body)).toEqual([{ url: LINK }]);

    await answer(0, { status: 201, body: makeJob('a', ['x_01.jpg', 'x_02.mp4']) });
    expect(screen.getByTestId('sns-loading')).toBeInTheDocument();
    await pickLocal('upload-file-input', '나중.txt');
    await answer(1, { status: 201, body: makeJob('b', ['pixiv_01.jpg'], { provider: 'pixiv' }) });
    expect(screen.queryByTestId('sns-loading')).toBeNull();
    expect(sentTo('POST /api/v1/sns/extract')).toHaveLength(2);
    expect(names('upload-file-rail')).toEqual([
      '먼저.txt',
      'x_01.jpg',
      'x_02.mp4',
      '나중.txt',
      'pixiv_01.jpg',
    ]);
    expect(screen.getByAltText('x_01.jpg')).toHaveAttribute(
      'src',
      '/api/v1/sns/jobs/a/files/a-1/thumbnail',
    );
    expect(screen.getByTestId('upload-file-list')).toHaveTextContent('5개3.0 MB');
    expect(screen.getByText('01:12')).toBeInTheDocument();

    // The lightbox shows the whole picture and plays the video.
    fireEvent.click(screen.getByLabelText('x_01.jpg 미리보기'));
    expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/sns/jobs/a/files/a-1/preview',
    );
    await click('lightbox-next-btn');
    expect(screen.getByTestId('lightbox-video')).toHaveAttribute(
      'src',
      '/api/v1/sns/jobs/a/files/a-2/preview',
    );
    await click('lightbox-close-btn');

    fireEvent.click(screen.getByLabelText('x_01.jpg 제거'));
    await click('upload-submit-btn');
    const [{ form, answer: finish }] = uploads as [(typeof uploads)[0]];
    // The server reads these before any file.
    expect([...form.keys()]).toEqual(['snsSources', 'itemOrder', 'files', 'files']);
    expect(JSON.parse(String(form.get('snsSources')))).toEqual([
      { jobId: 'a', fileIds: ['a-2'] },
      { jobId: 'b', fileIds: ['b-1'] },
    ]);
    expect(JSON.parse(String(form.get('itemOrder')))).toEqual([
      { kind: 'local', index: 0 },
      { kind: 'sns', jobId: 'a', fileId: 'a-2' },
      { kind: 'local', index: 1 },
      { kind: 'sns', jobId: 'b', fileId: 'b-1' },
    ]);
    expect(sent.filter(({ method }) => method === 'DELETE')).toEqual([]);
    await finish(201, { bundle: { id: 'n' }, evictedBundleIds: [], storage: makeStorage() });
    expect(onUploadComplete).toHaveBeenCalledOnce();
    expect(sent.filter(({ method }) => method === 'DELETE').map(({ path }) => path)).toEqual([
      '/api/v1/sns/jobs/a',
      '/api/v1/sns/jobs/b',
    ]);
  });

  it('uploads extracted media alone and counts it against the storage', async () => {
    replies['POST /api/v1/sns/extract'] = () => ({ status: 201, body: makeJob('a', ['x_01.jpg']) });
    const { unmount } = renderUpload();
    await paste(LINK);
    await click('upload-submit-btn');
    expect([...uploads[0]!.form.keys()]).toEqual(['snsSources', 'itemOrder']);
    unmount();

    renderUpload(makeStorage({ maxBytes: 1024 }));
    await paste(LINK);
    expect(screen.getByTestId('upload-error-banner')).toHaveTextContent('단일 묶음 상한을 초과');
  });

  it('deletes a job once its last file is off the list', async () => {
    replies['POST /api/v1/sns/extract'] = () => ({
      status: 201,
      body: makeJob('a', ['x_01.jpg', 'x_02.jpg']),
    });
    renderUpload();
    await paste(LINK);
    fireEvent.click(screen.getByLabelText('x_01.jpg 제거'));
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(0);
    fireEvent.click(screen.getByLabelText('x_02.jpg 제거'));
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(1);
    await paste(LINK);
    await click('upload-clear-btn');
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(2);
  });

  it('stops on cancel and on leaving the screen, and deletes what was fetched', async () => {
    const answer = holdExtractions();
    const { unmount } = renderUpload();
    await paste(LINK);
    await paste(OTHER_LINK);
    expect(screen.queryByTestId('upload-empty-file-placeholder')).toBeNull();
    await click('sns-cancel-btn');
    expect(sentTo('POST /api/v1/sns/extract')[0]!.signal!.aborted).toBe(true);
    expect(screen.queryByTestId('sns-loading')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The link behind it is given up as well.
    expect(sentTo('POST /api/v1/sns/extract')).toHaveLength(1);

    await paste(LINK);
    await answer(1, { status: 201, body: makeJob('a', ['x_01.jpg']) });
    await paste(OTHER_LINK);
    unmount();
    expect(sentTo('POST /api/v1/sns/extract')[2]!.signal!.aborted).toBe(true);
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(1);
  });

  it('tells apart why media could not be fetched and keeps the picked files', async () => {
    renderUpload();
    await pickLocal('upload-file-input', '먼저.txt');
    for (const [link, status, code, details, message] of [
      [LINK, 401, 'SNS_AUTH_REQUIRED', { provider: 'x' }, '설정에서 X 로그인을 연결해 주세요'],
      [OTHER_LINK, 401, 'SNS_AUTH_EXPIRED', { provider: 'pixiv' }, 'Pixiv 로그인 세션이 만료됐어요'],
      // The server names the service only for a login, so the link has to tell.
      [OTHER_LINK, 502, 'SNS_IP_BLOCKED', undefined, 'Pixiv 서버에서 요청이 차단되어'],
      [LINK, 422, 'SNS_NO_MEDIA', undefined, '가져올 이미지나 영상이 없어요'],
      [LINK, 503, 'SNS_EXTRACTOR_UNAVAILABLE', undefined, '서버에 필요한 프로그램이 없어'],
    ] as const) {
      replies['POST /api/v1/sns/extract'] = () => failure(status, code, details);
      await paste(link);
      expect(screen.getByTestId('sns-error-banner'), code).toHaveTextContent(message);
      expect(names('upload-file-rail')).toEqual(['먼저.txt']);
      expect(screen.getByTestId('upload-submit-btn')).toBeEnabled();
    }
  });

  it('takes expired media off the list and says so', async () => {
    let count = 0;
    replies['POST /api/v1/sns/extract'] = () => {
      count += 1;
      const expiresAt = count === 1 ? Date.now() - 1 : Date.now() + 1_800_000;
      return { status: 201, body: makeJob(`j${count}`, [`x_0${count}.jpg`], { expiresAt }) };
    };
    renderUpload();
    await pickLocal('upload-file-input', '먼저.txt');
    await paste(LINK);
    await paste(OTHER_LINK);
    await click('upload-submit-btn');
    await uploads[0]!.answer(404, { error: { code: 'SNS_JOB_NOT_FOUND', message: 'gone' } });
    expect(names('upload-file-rail')).toEqual(['먼저.txt', 'x_02.jpg']);
    expect(screen.getByTestId('upload-error-banner')).toHaveTextContent('보관 시간이 지나');

    // The server lost its jobs although none looks expired, for example after a restart.
    await click('upload-submit-btn');
    await uploads[1]!.answer(404, { error: { code: 'SNS_JOB_NOT_FOUND', message: 'gone' } });
    expect(names('upload-file-rail')).toEqual(['먼저.txt']);
  });
});

describe('pasting a link on the direct transfer screen', () => {
  const bundle = {
    id: 'bundle-1',
    files: [
      {
        id: 'f1',
        bundleId: 'bundle-1',
        originalName: '묶음.txt',
        mimeType: 'text/plain',
        size: 3,
        sortOrder: 0,
        thumbnailUrl: null,
      },
    ],
  } as unknown as BundleDto;

  const renderDirect = async (initialBundle: BundleDto | null = null) => {
    const onDraftChange = vi.fn();
    const view = render(
      <DirectTransferPanel
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onDraftChange={onDraftChange}
        initialBundle={initialBundle}
      />,
    );
    await screen.findByTestId('direct-target-d1');
    return { ...view, onDraftChange };
  };
  const track = () => screen.getByTestId('direct-slide-track');

  it('goes back to the files while fetching, then sends the bundle and the media in order', async () => {
    const answer = holdExtractions();
    const { unmount, onDraftChange } = await renderDirect(bundle);
    expect(track()).toHaveClass('step-2');
    await paste(LINK);
    expect(track()).toHaveClass('step-1');
    expect(onDraftChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('direct-next-step-btn')).toBeDisabled();
    expect(screen.getByTestId('direct-pick-files-btn')).toBeDisabled();
    expect(screen.getByLabelText('2단계 기기 선택')).toBeDisabled();
    expect(screen.getByTestId('direct-send-btn')).toBeDisabled();

    await answer(0, { status: 201, body: makeJob('a', ['x_01.jpg']) });
    await pickLocal('direct-file-input', '나중.txt');
    expect(names('direct-file-rail')).toEqual(['묶음.txt', 'x_01.jpg', '나중.txt']);
    await click('direct-next-step-btn');
    await click('direct-send-btn');
    const { form, answer: finish } = uploads[0]!;
    expect([...form.keys()]).toEqual([
      'targetDeviceId',
      'sourceBundleId',
      'sourceFileIds',
      'snsSources',
      'itemOrder',
      'files',
    ]);
    expect(JSON.parse(String(form.get('itemOrder')))).toEqual([
      { kind: 'bundle', fileId: 'f1' },
      { kind: 'sns', jobId: 'a', fileId: 'a-1' },
      { kind: 'local', index: 0 },
    ]);
    // Nothing is taken in while files are on their way.
    expect(await paste(OTHER_LINK)).toBe(false);

    await finish(201, { transfer: {}, pushStatus: 'sent', directStorage: {} });
    // The result still shows the pictures, so the job goes with the screen.
    expect(names('direct-file-rail')).toContain('x_01.jpg');
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(0);
    unmount();
    expect(sentTo('DELETE /api/v1/sns/jobs/a')).toHaveLength(1);
  });

  it('sends extracted media alone and returns to the files when it expired', async () => {
    replies['POST /api/v1/sns/extract'] = () => ({ status: 201, body: makeJob('a', ['x_01.jpg']) });
    await renderDirect();
    await paste(LINK);
    await click('direct-next-step-btn');
    await click('direct-send-btn');
    expect([...uploads[0]!.form.keys()]).toEqual(['targetDeviceId', 'snsSources', 'itemOrder']);
    await uploads[0]!.answer(404, { error: { code: 'SNS_JOB_NOT_FOUND', message: 'gone' } });
    expect(screen.queryByTestId('direct-failed-view')).toBeNull();
    expect(track()).toHaveClass('step-1');
    expect(screen.getByTestId('sns-error-banner')).toHaveTextContent('보관 시간이 지나');
    expect(screen.getByTestId('direct-empty-dropzone')).toBeInTheDocument();
  });
});

describe('SNS card of the web settings', () => {
  const ON = { connected: true, accountHint: '@sample_artist', updatedAt: Date.UTC(2026, 11, 20, 3) };
  const renderSettings = async () => {
    const storage = makeStorage();
    render(
      <WebSettingsPanel
        onBackHome={vi.fn()}
        onAnnounceStatus={vi.fn()}
        storages={storageList(storage)}
        failed={false}
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('settings-tab-server'));
    await screen.findByTestId('sns-status-x');
  };
  const input = async (label: string, value: string) =>
    act(async () => {
      fireEvent.input(screen.getByLabelText(label), { target: { value } });
    });

  it('sorts the cards into two tabs below the title', async () => {
    await renderSettings();
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['일반', '서버']);
    expect(screen.getByRole('tablist')).not.toHaveClass('cols-3');
    expect(screen.getByTestId('settings-tab-server')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('storage-settings-card')).toBeInTheDocument();
    const pageOf = (testId: string) => screen.getByTestId(testId).closest('.tab-slide-page')!;
    const expectOpen = (testId: string, open: boolean) => {
      expect(pageOf(testId)).toHaveAttribute('data-active', String(open));
      expect(pageOf(testId).hasAttribute('inert')).toBe(!open);
      expect(pageOf(testId).getAttribute('aria-hidden')).toBe(open ? null : 'true');
    };
    expectOpen('web-video-card', false);
    expectOpen('storage-settings-card', true);
    const body = () =>
      document.querySelector('.tab-slide-page[data-active="true"] > .desk-panel-body')!;
    expect(body()).not.toContainElement(screen.getByRole('tablist'));

    body().scrollTop = 90;
    await click('settings-tab-general');
    expect(body().scrollTop).toBe(0);
    expect(body().children).toHaveLength(1);
    expect(body()).toContainElement(screen.getByTestId('web-video-card'));
    expectOpen('web-video-card', true);
    expectOpen('storage-settings-card', false);

    // Coming back to the server tab starts at its top again.
    await click('settings-tab-server');
    expect(body().scrollTop).toBe(0);
  });

  it('comes last, saves typed cookies and removes a login', async () => {
    replies['PUT /api/v1/sns/sessions/x'] = () => ({ body: { x: ON, pixiv: OFF } });
    replies['DELETE /api/v1/sns/sessions/x'] = () => ({ body: { x: OFF, pixiv: OFF } });
    // As newer browsers do, which once broke the page when the form closed.
    Element.prototype.scrollIntoView = vi.fn(() => Promise.resolve()) as never;
    await renderSettings();
    const card = screen.getByTestId('sns-settings-card');
    expect(card.nextElementSibling).toBeNull();
    expect(card.previousElementSibling).toBe(screen.getByTestId('share-settings-card'));
    expect(screen.queryByRole('button', { name: 'X (Twitter) 로그인' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'X (Twitter) 직접 입력' }));
    expect(screen.getByLabelText('auth_token')).toHaveAttribute('type', 'password');
    expect(screen.getByTestId('sns-save-x')).toBeDisabled();
    await input('auth_token', ' token-value ');
    expect(screen.getByTestId('sns-save-x')).toBeDisabled();
    await input('ct0', 'csrf-value');
    await click('sns-save-x');
    expect(sentTo('PUT /api/v1/sns/sessions/x').map(({ body }) => body)).toEqual([
      { authToken: 'token-value', ct0: 'csrf-value' },
    ]);
    expect(screen.queryByTestId('sns-manual-x')).toBeNull();
    expect(screen.getByTestId('sns-status-x')).toHaveTextContent('연결됨');
    expect(document.body.innerHTML).not.toContain('token-value');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'X (Twitter) 연결 해제' }));
    });
    expect(screen.getByTestId('sns-status-x')).toHaveTextContent('미연결');
  });

  it('keeps the form open when the server refuses the values', async () => {
    replies['PUT /api/v1/sns/sessions/pixiv'] = () => failure(400, 'INVALID_SNS_SESSION');
    await renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Pixiv 직접 입력' }));
    await input('PHPSESSID', 'bad');
    await click('sns-save-pixiv');
    expect(screen.getByTestId('sns-settings-error')).toHaveTextContent('세션 값이 올바르지 않아요');
    expect(screen.getByLabelText('PHPSESSID')).toHaveValue('bad');
    fireEvent.click(within(screen.getByTestId('sns-manual-pixiv')).getByText('취소'));
    expect(screen.queryByLabelText('PHPSESSID')).toBeNull();
  });
});
