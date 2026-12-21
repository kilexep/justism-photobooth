import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

const manifest = JSON.parse(await readFile(new URL('../src/frame-manifest.json', import.meta.url), 'utf8')) as {
  id: string; title: string; preview: string; width: number; height: number;
  slots: { x: number; y: number; width: number; height: number }[];
}[];
type Sample = { x: number; y: number; color: number[] };
type CameraProbe = { requests: number; streams: MediaStream[] };
type PlayedSound = { sound: string; time: number; state: AudioContextState | 'media' };

function installCaptureAudioProbe() {
  const played: PlayedSound[] = [];
  (window as unknown as { justismPlayed: PlayedSound[] }).justismPlayed = played;
  if (typeof AudioBufferSourceNode !== 'undefined') {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      start.apply(this, args);
      const duration = this.buffer?.duration ?? 0;
      if (duration >= .1) {
        const sound = duration < .17 ? 'countdown' : duration < .25 ? 'shutter' : duration < 1 ? 'button' : 'airhorn';
        played.push({ sound, time: performance.now(), state: this.context.state });
      }
    };
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!(this instanceof HTMLAudioElement)) return play.call(this);
    const sound = new URL(this.src).pathname.split('/').pop()!.replace('.wav', '');
    return play.call(this).then(() => {
      if (sound !== 'silence') played.push({ sound, time: performance.now(), state: 'media' });
    });
  };
}

const playedSounds = (page: Page) => page.evaluate(() => (window as unknown as { justismPlayed: PlayedSound[] }).justismPlayed);
const soundNames = async (page: Page) => (await playedSounds(page)).map((sound) => sound.sound);

async function cameraSnapshot(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as { justismCameraProbe: CameraProbe }).justismCameraProbe;
    const video = document.querySelector<HTMLVideoElement>('.booth-camera-source');
    return {
      requests: probe.requests,
      current: video?.srcObject ? probe.streams.indexOf(video.srcObject as MediaStream) : -1,
      tracks: probe.streams.map((stream) => stream.getVideoTracks()[0].readyState),
    };
  });
}

async function samplesFor(frame: typeof manifest[number]) {
  const data = await readFile(new URL(`../public/frames/${frame.preview}`, import.meta.url));
  const { data: rgba, info } = await sharp(data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const scale = info.width / frame.width;
  const get = (x: number, y: number) => Array.from(rgba.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4));
  return frame.slots.map((slot) => {
    const transparent: Sample[] = [];
    for (const side of [0.07, 0.93]) {
      const color = side < .5 ? [236, 113, 72] : [34, 185, 176];
      for (const y of [.26, .35, .44, .55, .67, .78, .88]) {
        const px = Math.floor((slot.x + slot.width * side) * scale);
        const py = Math.floor((slot.y + slot.height * y) * scale);
        if ([-2, 0, 2].every((dx) => [-2, 0, 2].every((dy) => get(px + dx, py + dy)[3] === 0))) {
          transparent.push({ x: side, y, color }); break;
        }
      }
    }
    expect(transparent).toHaveLength(2);
    let sticker: Sample | undefined;
    // Sample a solid, uniform part of the original sticker within each slot.
    for (let y = Math.ceil(slot.y * scale) + 12; y < (slot.y + slot.height) * scale - 12 && !sticker; y += 2) {
      for (let x = Math.ceil(slot.x * scale) + 12; x < (slot.x + slot.width) * scale - 12; x += 2) {
        const pixel = get(x, y);
        if (pixel[3] < 240 || pixel.slice(0, 3).every((channel) => channel < 28)) continue;
        if (![-1, 0, 1].every((dx) => [-1, 0, 1].every((dy) => get(x + dx, y + dy).every((channel, i) => Math.abs(channel - pixel[i]) <= 16)))) continue;
        sticker = { x: (x / scale - slot.x) / slot.width, y: (y / scale - slot.y) / slot.height, color: pixel.slice(0, 3) };
        break;
      }
    }
    expect(sticker).toBeDefined();
    return { transparent, sticker: sticker! };
  });
}

async function select(page: Page, frame: typeof manifest[number], first: boolean) {
  await page.getByRole('button', { name: new RegExp(frame.title) }).click();
  await expect(page.getByRole('button', { name: '카메라 켜기' })).toHaveCount(0);
  await expect(page.getByText('카메라 미리보기를 준비해 주세요.')).toHaveCount(0);
  if (first) {
    await expect(page.getByRole('alert')).toContainText('사용할 수 있는 카메라를 찾지 못했습니다.');
    await page.getByRole('button', { name: '테스트 영상 사용' }).click();
  }
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  await expect(page.getByRole('button', { name: '즉시 촬영' })).toHaveCount(0);
  await expect(page.locator('.shot-current')).toHaveCount(0);
}

function previewMatches(page: Page, points: Sample[]) {
  return page.getByTestId('live-preview').evaluate((element, targets) => {
    const canvas = element as HTMLCanvasElement;
    const context = canvas.getContext('2d')!;
    return targets.every((point) => {
      const pixel = context.getImageData(Math.floor(canvas.width * point.x), Math.floor(canvas.height * point.y), 1, 1).data;
      return point.color.every((channel, index) => Math.abs(channel - pixel[index]) <= 35);
    });
  }, points);
}

async function capture(page: Page, frame: typeof manifest[number], info: TestInfo) {
  const samples = await samplesFor(frame);
  await expect.poll(() => previewMatches(page, samples[0].transparent)).toBe(true);
  expect(await previewMatches(page, [samples[0].sticker])).toBe(false);
  await page.evaluate(() => {
    const state = { starts: {} as Record<number, number>, shutters: [] as number[] };
    (window as unknown as { justismTiming: typeof state }).justismTiming = state;
    const observer = new MutationObserver(() => {
      const label = document.querySelector('.capture-heading h1')?.textContent;
      const index = Number(label?.match(/^(\d)번째 컷$/)?.[1]);
      const timer = document.querySelector('[data-testid="countdown"]')?.textContent;
      if (index && timer === '6초' && state.starts[index] == null) state.starts[index] = performance.now();
      if (index && document.querySelector('[data-testid="shutter"]') && state.shutters[index - 1] == null) state.shutters[index - 1] = performance.now();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole('button', { name: '촬영 시작' }).click();

  for (let i = 0; i < 4; i++) {
    await expect(page.getByRole('heading', { name: `${i + 1}번째 컷` })).toBeVisible();
    await expect(page.getByTestId('countdown')).toHaveText('6초');
    await expect(page.locator('.final-count')).toHaveCount(0);
    const targets = [...samples[i].transparent, samples[i].sticker];
    await expect.poll(() => previewMatches(page, targets), { timeout: 4000 }).toBe(true);
    if (i === 0) await page.screenshot({ path: info.outputPath(`${frame.id}-viewfinder.png`) });
    for (let remaining = 3; remaining >= 1; remaining--) {
      await expect(page.getByTestId('countdown')).toHaveText(`${remaining}초`);
      await expect(page.locator('.final-count')).toHaveText(String(remaining));
    }
    await expect(page.getByTestId('shutter')).toBeAttached();
    await expect(page.getByTestId('shot-count')).toHaveText(`${i + 1} / 4`);
  }
  const timing = await page.evaluate(() => (window as unknown as { justismTiming: { starts: Record<number, number>; shutters: number[] } }).justismTiming);
  expect(timing.shutters).toHaveLength(4);
  for (let i = 0; i < 4; i++) {
    const elapsed = timing.shutters[i] - timing.starts[i + 1];
    expect(elapsed).toBeGreaterThanOrEqual(5800);
    expect(elapsed).toBeLessThan(7500);
  }
  console.log(`${frame.id} intervals: ${timing.shutters.map((value, index) => Math.round(value - timing.starts[index + 1])).join(', ')} ms`);
  await expect(page.getByRole('heading', { name: '촬영 완료!' })).toBeVisible({ timeout: 85000 });
  await expect(page.getByTestId('final-preview')).toBeVisible();
  await expect(page.getByTestId('confetti')).toBeVisible();
  await page.screenshot({ path: info.outputPath(`${frame.id}-review.png`) });
  expect(await page.locator('input').count()).toBe(1);
}

async function checkDownloaded(file: string, frame: typeof manifest[number]) {
  const expected = await samplesFor(frame);
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  expect(info.width).toBe(6192); expect(info.height).toBe(18456);
  for (const [i, slot] of frame.slots.entries()) {
    for (const sample of [...expected[i].transparent, expected[i].sticker]) {
      const x = Math.floor(slot.x + slot.width * sample.x);
      const y = Math.floor(slot.y + slot.height * sample.y);
      const pixel = data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3);
      expect(sample.color.every((value, index) => Math.abs(value - pixel[index]) <= 36), `${frame.id}, slot ${i + 1}: ${sample.color} vs ${pixel}`).toBe(true);
    }
  }
}

test('two editions: four real countdowns, retry, separate student profile and native-size download', async ({ browser, browserName, baseURL }, info) => {
  const context = await browser.newContext({ viewport: { width: 1194, height: 834 }, acceptDownloads: true });
  const page = await context.newPage();
  const id = browserName === 'chromium' ? '00123' : '00456';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const probe: CameraProbe = { requests: 0, streams: [] };
    (window as unknown as { justismCameraProbe: CameraProbe }).justismCameraProbe = probe;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { probe.requests++; throw new DOMException('No test device', 'NotFoundError'); } } });
  });
  await page.goto(`${baseURL}booth/`);
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.locator('input')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Justism Standard/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('booth-selection.png') });

  for (const [i, frame] of manifest.entries()) {
    await select(page, frame, i === 0);
    expect((await cameraSnapshot(page)).requests).toBe(1);
    await capture(page, frame, info);
    await page.getByLabel('학번').fill(id);
    if (i === 0 && browserName === 'chromium') {
      await context.setOffline(true);
      await page.getByRole('button', { name: '사진 저장하기' }).click();
      await expect(page.getByRole('alert')).toContainText('네트워크 연결');
      await expect(page.getByTestId('final-preview')).toBeVisible();
      await context.setOffline(false);
      // The server commits a photo but the client loses the response. The
      // following retry must return the same record and never create a duplicate.
      await page.route('**/api/mock/save', async (route) => {
        expect(route.request().headers()['authorization']).toBeUndefined();
        const body = route.request().postDataBuffer();
        expect(body).not.toBeNull();
        const form = await new Response(body!, { headers: { 'Content-Type': route.request().headers()['content-type'] } }).formData();
        expect(Array.from(form.keys()).sort()).toEqual(['frame', 'photo', 'preview', 'requestId', 'studentId']);
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('failed');
      }, { times: 1 });
      await page.getByRole('button', { name: '저장 다시 시도' }).click();
      await expect(page.getByRole('alert')).toContainText('네트워크 연결');
      await expect(page.getByLabel('학번')).toHaveValue(id);
      await expect(page.getByTestId('final-preview')).toBeVisible();
      await page.getByRole('button', { name: '저장 다시 시도' }).click();
    } else {
      await page.getByRole('button', { name: '사진 저장하기' }).click();
    }
    await expect(page.getByRole('heading', { name: '사진 저장 완료!' })).toBeVisible({ timeout: 25000 });
    await expect(page.locator('input')).toHaveCount(0);
    await expect(page.getByTestId('final-preview')).toHaveCount(0);
    await page.getByRole('button', { name: '다음 팀 촬영' }).click();
    await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
    expect((await cameraSnapshot(page)).requests).toBe(1);
  }
  await expect(page.getByRole('link', { name: '학생 조회 화면' })).toHaveCount(0);
  await page.goto(`${baseURL}lookup/`);
  await expect(page.getByLabel('학번')).toHaveValue('');
  await page.goBack();
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.getByTestId('final-preview')).toHaveCount(0);
  expect(errors).toEqual([]);

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2, hasTouch: true, acceptDownloads: true });
  const student = await mobile.newPage();
  await student.goto(`${baseURL}lookup/`);
  await student.reload(); // project-path refresh
  await expect(student.locator('input')).toHaveCount(1);
  await expect(student.getByText('저스트 포토부스', { exact: true })).toBeVisible();
  await expect(student.getByText('부스에서 찍은 사진을 학번으로 찾고 고화질로 저장하세요.', { exact: true })).toBeVisible();
  await expect(student.getByText('등록한 학번과 이름이 일치하는 사진을 조회할 수 있습니다. 두 정보를 아는 사람도 사진을 받을 수 있으니 유의해 주세요.')).toHaveCount(0);
  await student.screenshot({ path: info.outputPath('student-mobile.png'), fullPage: true });
  await student.getByLabel('학번').fill(String(Number(id)));
  await student.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(student.getByRole('heading', { name: '사진을 찾지 못했어요.' })).toBeVisible();
  await student.getByLabel('학번').fill('987654321');
  await student.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(student.getByRole('heading', { name: '사진을 찾지 못했어요.' })).toBeVisible();
  await student.getByLabel('학번').fill(` ${id} `);
  await student.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(student.getByRole('heading', { name: '내 사진 2장' })).toBeVisible();
  await expect(student.locator('.result-image img')).toHaveCount(2);
  for (const frame of manifest) {
    const card = student.locator('.result-card').filter({ has: student.getByRole('heading', { name: frame.title }) });
    await expect.poll(() => card.locator('img').evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(516);
    expect(await card.locator('img').evaluate((element) => {
      const image = element.getBoundingClientRect(); const parent = element.parentElement!.getBoundingClientRect();
      return image.height <= parent.height + 1 && image.width <= parent.width + 1 && getComputedStyle(element).objectFit === 'contain';
    })).toBe(true);
    const pending = student.waitForEvent('download');
    await card.getByRole('button', { name: '고화질 사진 저장' }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(/^Justism-[\da-f-]+\.jpg$/);
    const path = info.outputPath(`${frame.id}-download.jpg`);
    await download.saveAs(path);
    await checkDownloaded(path, frame);
  }
  await student.screenshot({ path: info.outputPath('student-results.png'), fullPage: true });
  await student.reload();
  await expect(student.getByLabel('학번')).toHaveValue('');
  await expect(student.locator('.result-card')).toHaveCount(0);
  await mobile.close(); await context.close();
});

test('camera denial, permission recovery, hidden page and camera restart preserve the current shot', async ({ browser, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Chromium permission fixture');
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  await context.grantPermissions(['camera']);
  const page = await context.newPage();
  await page.addInitScript(() => {
    let deny = true;
    const probe: CameraProbe = { requests: 0, streams: [] };
    (window as unknown as { justismCameraProbe: CameraProbe }).justismCameraProbe = probe;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      probe.requests++;
      if (deny) { deny = false; return Promise.reject(new DOMException('Test permission denial', 'NotAllowedError')); }
      if (constraints?.audio !== false || (constraints.video as MediaTrackConstraints)?.facingMode == null) throw new Error('Unexpected camera constraints');
      // A moving synthetic MediaStream exercises the same getUserMedia/video
      // recovery path without depending on Windows' virtual camera driver.
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(25);
      probe.streams.push(stream);
      function draw() {
        if (stream.getVideoTracks()[0].readyState === 'ended') return;
        context.fillStyle = '#348a90'; context.fillRect(0, 0, 800, 600);
        context.fillStyle = '#fcbe41'; context.fillRect(120 + Math.sin(performance.now() / 500) * 80, 120, 180, 180);
        requestAnimationFrame(draw);
      }
      draw();
      return stream;
    };
  });
  await page.goto(`${baseURL}booth/`);
  await page.getByRole('button', { name: /Justism Standard/ }).click();
  await expect(page.getByRole('alert')).toContainText('카메라 권한이 꺼져 있습니다.');
  expect((await cameraSnapshot(page)).requests).toBe(1);
  await page.getByRole('button', { name: '카메라 다시 연결' }).click();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  const constraints = await page.locator('video').evaluate((element) => {
    const stream = (element as HTMLVideoElement).srcObject as MediaStream;
    return { audio: stream.getAudioTracks().length, video: stream.getVideoTracks().length, inline: (element as HTMLVideoElement).playsInline };
  });
  expect(constraints).toEqual({ audio: 0, video: 1, inline: true });
  expect(await cameraSnapshot(page)).toEqual({ requests: 2, current: 0, tracks: ['live'] });
  await page.getByRole('button', { name: '촬영 시작' }).click();
  await expect(page.getByTestId('countdown')).toHaveText('2초');
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await expect(page.getByRole('button', { name: '즉시 촬영' })).toBeDisabled();
  await page.waitForTimeout(7000);
  await expect(page.getByTestId('shot-count')).toHaveText('0 / 4');
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  expect(await cameraSnapshot(page)).toEqual({ requests: 2, current: 0, tracks: ['live'] });
  await expect(page.getByTestId('countdown')).toHaveText('2초');
  // A paused preview must resume the existing live camera instead of asking
  // for permission on every playback problem.
  await page.locator('video').evaluate((element) => (element as HTMLVideoElement).pause());
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await page.getByRole('button', { name: '카메라 다시 연결' }).click();
  await expect(page.getByRole('button', { name: '즉시 촬영' })).toBeEnabled();
  expect(await cameraSnapshot(page)).toEqual({ requests: 2, current: 0, tracks: ['live'] });
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  await expect(page.getByTestId('countdown')).toHaveText('2초');
  await page.locator('video').evaluate((element) => { ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].stop(); });
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await page.getByRole('button', { name: '카메라 다시 연결' }).click();
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  await expect.poll(() => cameraSnapshot(page)).toEqual({ requests: 3, current: 1, tracks: ['ended', 'live'] });
  await expect(page.getByTestId('shutter')).toBeAttached({ timeout: 10000 });
  await expect(page.getByTestId('shot-count')).toHaveText('1 / 4');
  await page.screenshot({ path: info.outputPath('camera-recovered.png') });
  await page.getByRole('button', { name: '촬영 취소' }).click();
  await expect(page.getByTestId('live-preview')).toHaveCount(0);
  expect(await cameraSnapshot(page)).toEqual({ requests: 3, current: 1, tracks: ['ended', 'live'] });
  await page.getByRole('button', { name: /Startup Edition/ }).click();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  expect(await cameraSnapshot(page)).toEqual({ requests: 3, current: 1, tracks: ['ended', 'live'] });
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  await page.getByRole('link', { name: '관리자', exact: true }).click();
  await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
  await expect.poll(() => cameraSnapshot(page)).toEqual({ requests: 3, current: -1, tracks: ['ended', 'ended'] });
  await context.close();
});

test('iPad fullscreen recovery and immediate shutter preserve all four slots', async ({ browser, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Simulated iPad fullscreen and permission behavior');
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/605.1.15' });
  const page = await context.newPage();
  await page.addInitScript(() => {
    let fullscreen: Element | null = null;
    const probe: CameraProbe = { requests: 0, streams: [] };
    (window as unknown as { justismCameraProbe: CameraProbe }).justismCameraProbe = probe;
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreen });
    Element.prototype.requestFullscreen = async function () { fullscreen = this; document.dispatchEvent(new Event('fullscreenchange')); };
    document.exitFullscreen = async () => { fullscreen = null; document.dispatchEvent(new Event('fullscreenchange')); };
    // WebKit dismisses native fullscreen when the system keyboard takes focus.
    document.addEventListener('focusin', (event) => {
      if (event.target instanceof HTMLInputElement && fullscreen) void document.exitFullscreen();
    }, true);
    navigator.mediaDevices.getUserMedia = async () => {
      probe.requests++;
      // Model a camera permission dialog interrupting native fullscreen.
      if (fullscreen) await document.exitFullscreen();
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(25);
      probe.streams.push(stream);
      const draw = () => {
        if (stream.getVideoTracks()[0].readyState === 'ended') return;
        context.fillStyle = '#348a90'; context.fillRect(0, 0, 800, 600);
        context.fillStyle = '#fcbe41'; context.fillRect(120 + Math.sin(performance.now() / 500) * 80, 120, 180, 180);
        requestAnimationFrame(draw);
      };
      draw();
      return stream;
    };
  });
  await page.goto(`${baseURL}booth/`);
  const enter = () => page.getByRole('button', { name: '전체 화면 전환' }).click();
  const active = page.getByRole('button', { name: '전체 화면 종료' });
  const paused = page.getByRole('button', { name: '전체 화면으로 복귀' });
  await enter();
  await expect(active).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole('button', { name: '전체 화면 전환' })).toBeVisible();
  await enter();
  await page.getByRole('button', { name: /Justism Standard/ }).click();
  await expect(paused).toBeVisible();
  const start = page.getByRole('button', { name: '촬영 시작' });
  const instant = page.getByRole('button', { name: '즉시 촬영' });
  await expect(start).toBeEnabled({ timeout: 25000 });
  await expect(instant).toHaveCount(0);
  await expect(page.locator('.capture-controls button')).toHaveCount(1);
  await start.click();
  await expect(active).toBeVisible();
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  await expect(instant).toBeEnabled({ timeout: 25000 });
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await expect(page.locator('.capture-controls button')).toHaveCount(1);
  const bounds = await instant.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(768 + 1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true);
  const firstTap = Date.now();
  await instant.click();
  await expect(page.getByTestId('shot-count')).toHaveText('1 / 4', { timeout: 1800 });
  expect(Date.now() - firstTap).toBeLessThan(2000);
  await expect(active).toBeVisible();
  await expect(page.getByRole('heading', { name: '2번째 컷' })).toBeVisible();
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  await instant.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByTestId('shot-count')).toHaveText('2 / 4', { timeout: 1800 });
  await expect(page.getByRole('heading', { name: '3번째 컷' })).toBeVisible();
  await page.evaluate(async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await document.exitFullscreen();
  });
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await expect(instant).toBeDisabled();
  await expect(paused).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(instant).toBeEnabled();
  await instant.click();
  await expect(page.getByTestId('shot-count')).toHaveText('3 / 4');
  await expect(active).toBeVisible();
  await expect(page.getByRole('heading', { name: '4번째 컷' })).toBeVisible();
  await expect(page.getByTestId('countdown')).toHaveText('1초');
  await instant.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByRole('heading', { name: '촬영 완료!' })).toBeVisible({ timeout: 85000 });
  await expect(page.getByTestId('final-preview')).toBeVisible();
  await expect(active).toBeVisible();
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });

  await page.getByRole('button', { name: '다시 촬영하기' }).click();
  await expect(start).toBeEnabled({ timeout: 25000 });
  await expect(instant).toHaveCount(0);
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await start.click();
  for (let cut = 1; cut <= 4; cut++) {
    await expect(instant).toBeEnabled();
    await instant.click();
    await expect(page.getByTestId('shot-count')).toHaveText(`${cut} / 4`);
  }
  await expect(page.getByRole('heading', { name: '촬영 완료!' })).toBeVisible({ timeout: 85000 });
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });

  await page.getByRole('button', { name: '학번 입력', exact: true }).click();
  const keypad = page.getByRole('group', { name: '학번 숫자 키패드' });
  for (const digit of ['0', '0', '9', '8', '6']) await keypad.getByRole('button', { name: digit, exact: true }).click();
  await keypad.getByRole('button', { name: '한 자리 지우기' }).click();
  await keypad.getByRole('button', { name: '7', exact: true }).click();
  await expect(page.getByRole('button', { name: '학번 00987', exact: true })).toBeVisible();
  await expect(active).toBeVisible();
  await page.screenshot({ path: info.outputPath('fullscreen-keypad.png') });
  const reviewSize = await page.evaluate(() => ({ viewport: innerHeight, content: document.documentElement.scrollHeight }));
  expect(reviewSize.content).toBeLessThanOrEqual(reviewSize.viewport + 2);
  await keypad.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.getByLabel('이름')).toHaveCount(0);
  await expect(active).toBeVisible();
  // A system orientation interruption may still exit fullscreen. Saving
  // with the student-number keypad must restore the requested fullscreen.
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('orientationchange'));
    await document.exitFullscreen();
  });
  await expect(paused).toBeVisible();
  await page.getByRole('button', { name: '사진 저장하기' }).click();
  await expect(page.getByRole('heading', { name: '사진 저장 완료!' })).toBeVisible({ timeout: 25000 });
  await expect(active).toBeVisible();
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await active.click();
  await expect(page.getByRole('button', { name: '전체 화면 전환' })).toBeVisible();
  await page.getByRole('button', { name: '다음 팀 촬영' }).click();
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.getByRole('button', { name: '전체 화면 전환' })).toBeVisible();
  await page.getByRole('button', { name: /Startup Edition/ }).click();
  await expect(start).toBeEnabled({ timeout: 25000 });
  await expect(instant).toHaveCount(0);
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await enter();
  await page.getByRole('link', { name: '관리자', exact: true }).click();
  await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect.poll(() => cameraSnapshot(page)).toEqual({ requests: 1, current: -1, tracks: ['ended'] });
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
  await page.goto(`${baseURL}lookup/`);
  await page.getByLabel('학번').fill('00987');
  await page.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(page.getByRole('heading', { name: '내 사진 1장' })).toBeVisible();
  await context.close();
});

test('iPad portrait preview, horizontal four-shot strip, and capture sounds', async ({ browser, baseURL }, info) => {
  const sizes = [{ width: 768, height: 1024 }, { width: 834, height: 1194 }, { width: 1024, height: 1366 }];
  const context = await browser.newContext({ viewport: sizes[0], isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/605.1.15' });
  const page = await context.newPage();
  await page.addInitScript(installCaptureAudioProbe);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: { type: 'ambient' } });
    Object.defineProperty(window, 'OfflineAudioContext', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => { throw new DOMException('No test device', 'NotFoundError'); },
    } });
  });
  const cues = () => soundNames(page);
  const sessionType = () => page.evaluate(() => (navigator as Navigator & { audioSession: { type: string } }).audioSession.type);

  await page.goto(`${baseURL}booth/`);
  const supportsAudio = await page.evaluate(() => typeof AudioContext === 'function');
  if (!supportsAudio) info.annotations.push({ type: 'audio', description: 'This WebKit build has Web Audio disabled; layout and capture are verified without audio.' });
  expect(await sessionType()).toBe('ambient');
  await expect(page.getByText('iPad를 가로로 두면 더 큰 미리보기로 촬영할 수 있어요.')).toHaveCount(0);
  await select(page, manifest[0], true);
  await expect(page.locator('.capture-controls button')).toHaveCount(1);
  await expect(page.locator('.shot-caption span:last-child')).toHaveText(['대기', '대기', '대기', '대기']);
  if (supportsAudio) await expect.poll(cues).toEqual(['button']);
  expect(await sessionType()).toBe('playback');

  const checkLayout = async () => {
    const geometry = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON();
      return {
        viewport: { width: innerWidth, height: innerHeight }, content: document.documentElement.scrollHeight,
        preview: rect('.viewfinder'), controls: rect('.capture-controls'), button: rect('.capture-controls > .button'),
        progress: rect('.progress-panel'),
        shots: Array.from(document.querySelectorAll('.shot-list li'), (shot) => shot.getBoundingClientRect().toJSON()),
      };
    });
    expect(geometry.preview.width).toBeGreaterThanOrEqual(geometry.viewport.width * .9);
    expect(geometry.preview.height / geometry.preview.width).toBeCloseTo(4185 / 5199, 2);
    expect(geometry.controls.top).toBeGreaterThanOrEqual(geometry.preview.bottom);
    expect(geometry.progress.top).toBeGreaterThanOrEqual(geometry.controls.bottom);
    expect(geometry.shots).toHaveLength(4);
    expect(geometry.progress.width).toBeCloseTo(geometry.button.width, 1);
    expect(geometry.shots[0].left).toBeCloseTo(geometry.button.left, 1);
    expect(geometry.shots[3].right).toBeCloseTo(geometry.button.right, 1);
    for (let i = 1; i < 4; i++) {
      expect(geometry.shots[i].top).toBe(geometry.shots[0].top);
      expect(geometry.shots[i].left).toBeGreaterThan(geometry.shots[i - 1].right);
      expect(geometry.shots[i].width).toBeCloseTo(geometry.shots[0].width, 1);
    }
    expect(geometry.content).toBeLessThanOrEqual(geometry.viewport.height + 2);
  };
  for (const size of sizes) {
    await page.setViewportSize(size);
    await checkLayout();
  }
  await page.setViewportSize(sizes[0]);
  await page.screenshot({ path: info.outputPath('portrait-ready.png') });
  await page.getByRole('button', { name: '촬영 시작' }).click();
  await expect.poll(sessionType).toBe('playback');
  await expect(page.getByRole('heading', { name: '1번째 컷' })).toBeVisible();
  await expect(page.getByTestId('countdown')).toHaveText('6초');
  await expect(page.locator('.shot-list li').first()).toHaveClass(/shot-current/);
  const instant = page.getByRole('button', { name: '즉시 촬영' });
  await expect(instant).toBeEnabled();
  for (const size of [...sizes].reverse()) {
    await page.setViewportSize(size);
    await checkLayout();
  }
  await page.screenshot({ path: info.outputPath('portrait-shooting.png') });

  await expect(page.getByTestId('countdown')).toHaveText('4초');
  await expect(page.locator('.final-count')).toHaveCount(0);
  if (supportsAudio) expect(await cues()).toEqual(['button', 'button']);
  for (let remaining = 3; remaining >= 1; remaining--) {
    await expect(page.getByTestId('countdown')).toHaveText(`${remaining}초`);
    await expect(page.locator('.final-count')).toHaveText(String(remaining));
    if (supportsAudio) await expect.poll(cues).toEqual(['button', 'button', ...Array(4 - remaining).fill('countdown')]);
  }
  await expect(page.getByTestId('shot-count')).toHaveText('1 / 4');
  const firstShotSounds = ['button', 'button', 'countdown', 'countdown', 'countdown', 'shutter'];
  if (supportsAudio) await expect.poll(cues).toEqual(firstShotSounds);
  await expect(instant).toBeEnabled();
  await instant.click();
  await expect(page.getByTestId('shot-count')).toHaveText('2 / 4');
  if (supportsAudio) await expect.poll(cues).toEqual([...firstShotSounds, 'shutter']);
  const audio = await playedSounds(page);
  if (supportsAudio) {
    expect(audio.every((sound) => sound.state === 'running' || sound.state === 'media')).toBe(true);
    for (let index = 3; index < firstShotSounds.length; index++) {
      expect(audio[index].time - audio[index - 1].time).toBeGreaterThan(850);
      expect(audio[index].time - audio[index - 1].time).toBeLessThan(1150);
    }
  }
  await page.getByRole('button', { name: '촬영 취소' }).click();
  await page.getByRole('button', { name: /Startup Edition/ }).click();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  await expect(instant).toHaveCount(0);
  if (supportsAudio) await expect.poll(cues).toEqual([...firstShotSounds, 'shutter', 'button']);
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  await page.getByRole('link', { name: '관리자', exact: true }).click();
  await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
  await expect.poll(sessionType).toBe('ambient');
  await context.close();
});

test('iPad media playback works with legacy audio sessions and without Web Audio', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'The Windows WebKit test build cannot play audio.');
  for (const hasWebAudio of [true, false]) {
    const context = await browser.newContext({
      viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPad; CPU OS 16_3 like Mac OS X) AppleWebKit/605.1.15 Safari/605.1.15',
    });
    try {
      const page = await context.newPage();
      await page.addInitScript((hasWebAudio) => {
        Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
        Object.defineProperty(navigator, 'audioSession', { configurable: true, value: undefined });
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
          getUserMedia: async () => { throw new DOMException('No test device', 'NotFoundError'); },
        } });
        if (!hasWebAudio) {
          Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined });
          Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: undefined });
        }
        const probe = { files: [] as string[], authorizedPlayers: 0, webCues: 0 };
        (window as unknown as { justismMediaProbe: typeof probe }).justismMediaProbe = probe;
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
          start.apply(this, args);
          if (this.buffer && this.buffer.duration >= .1) probe.webCues++;
        };
        const authorized = new WeakSet<HTMLAudioElement>();
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          if (!(this instanceof HTMLAudioElement)) return play.call(this);
          if (!authorized.has(this)) {
            if (!navigator.userActivation.isActive) return Promise.reject(new DOMException('Audio element needs a user gesture', 'NotAllowedError'));
            authorized.add(this);
            probe.authorizedPlayers++;
          }
          const file = new URL(this.src).pathname.split('/').pop()!;
          return play.call(this).then(() => { probe.files.push(file); });
        };
      }, hasWebAudio);
      const probe = () => page.evaluate(() => (window as unknown as {
        justismMediaProbe: { files: string[]; authorizedPlayers: number; webCues: number };
      }).justismMediaProbe);
      const sounds = async () => (await probe()).files.filter((file) => file !== 'silence.wav');
      await page.goto(`${baseURL}booth/`);
      expect(await probe()).toEqual({ files: [], authorizedPlayers: 0, webCues: 0 });
      await select(page, manifest[0], true);
      await expect.poll(sounds).toEqual(['button.wav']);
      await page.getByRole('button', { name: '촬영 시작' }).click();
      await expect.poll(sounds).toEqual(['button.wav', 'button.wav']);
      await expect(page.getByTestId('countdown')).toHaveText('4초');
      await expect(page.locator('.final-count')).toHaveCount(0);
      expect(await sounds()).toEqual(['button.wav', 'button.wav']);
      for (let remaining = 3; remaining >= 1; remaining--) {
        await expect(page.getByTestId('countdown')).toHaveText(`${remaining}초`);
        await expect.poll(sounds).toEqual(['button.wav', 'button.wav', ...Array(4 - remaining).fill('countdown.wav')]);
      }
      await expect(page.getByTestId('shot-count')).toHaveText('1 / 4');
      const firstShot = ['button.wav', 'button.wav', ...Array(3).fill('countdown.wav'), 'shutter.wav'];
      await expect.poll(sounds).toEqual(firstShot);
      const instant = page.getByRole('button', { name: '즉시 촬영' });
      await expect(instant).toBeEnabled();
      await instant.click();
      await expect(page.getByTestId('shot-count')).toHaveText('2 / 4');
      await expect.poll(sounds).toEqual([...firstShot, 'shutter.wav']);
      expect((await probe()).authorizedPlayers).toBe(1);
      expect((await probe()).webCues).toBe(0);
      await page.getByRole('button', { name: '촬영 취소' }).click();
      await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test('four-shot completion launches confetti and the requested action sounds', async ({ browser, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Audible playback fixture');
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(installCaptureAudioProbe);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
      Object.defineProperty(navigator, 'audioSession', { configurable: true, value: { type: 'ambient' } });
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
        getUserMedia: async () => { throw new DOMException('No test device', 'NotFoundError'); },
      } });
    });
    const cues = () => soundNames(page);
    await page.goto(`${baseURL}booth/`);
    await select(page, manifest[0], true);
    await expect.poll(cues).toEqual(['button']);
    await page.getByRole('button', { name: '촬영 시작' }).click();
    await expect.poll(cues).toEqual(['button', 'button']);
    const instant = page.getByRole('button', { name: '즉시 촬영' });
    for (let cut = 1; cut <= 4; cut++) {
      await expect(instant).toBeEnabled();
      await instant.click();
      await expect(page.getByTestId('shot-count')).toHaveText(`${cut} / 4`);
      await expect.poll(cues).toEqual(['button', 'button', ...Array(cut).fill('shutter')]);
    }
    await expect(page.getByRole('heading', { name: '촬영 완료!' })).toBeVisible({ timeout: 85000 });
    const celebration = page.getByTestId('confetti');
    await expect(celebration).toBeVisible();
    const complete = ['button', 'button', ...Array(4).fill('shutter'), 'airhorn'];
    await expect.poll(cues).toEqual(complete);
    // Verify rendered color on both sides of the celebratory canvas.
    await expect.poll(() => celebration.evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      const left = new Set<number>();
      const right = new Set<number>();
      for (let y = 0; y < canvas.height; y += 7) {
        for (let x = 0; x < canvas.width; x += 7) {
          const offset = (y * canvas.width + x) * 4;
          if (pixels[offset + 3] < 200) continue;
          (x < canvas.width / 2 ? left : right).add((pixels[offset] << 16) | (pixels[offset + 1] << 8) | pixels[offset + 2]);
        }
      }
      return left.size >= 3 && right.size >= 3;
    }), { timeout: 2000 }).toBe(true);
    await page.screenshot({ path: info.outputPath('confetti-completion.png') });
    await expect(page.locator('input')).toHaveCount(1);
    await page.getByLabel('학번').fill('00888');
    await page.getByRole('button', { name: '사진 저장하기' }).click();
    await expect.poll(cues).toEqual([...complete, 'button']);
    await expect(page.getByRole('heading', { name: '사진 저장 완료!' })).toBeVisible({ timeout: 25000 });
  } finally {
    await context.close();
  }
});

test('one pending camera request survives frame changes and is released on exit', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Synthetic MediaStream permission fixture');
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const probe: CameraProbe = { requests: 0, streams: [] };
    const state = window as unknown as { justismCameraProbe: CameraProbe; justismGrantCamera: () => void };
    state.justismCameraProbe = probe;
    navigator.mediaDevices.getUserMedia = () => new Promise<MediaStream>((resolve) => {
      probe.requests++;
      state.justismGrantCamera = () => {
        const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
        const ctx = canvas.getContext('2d')!;
        const stream = canvas.captureStream(25);
        probe.streams.push(stream);
        const draw = () => {
          if (stream.getVideoTracks()[0].readyState === 'ended') return;
          ctx.fillStyle = '#348a90'; ctx.fillRect(0, 0, 800, 600);
          ctx.fillStyle = '#fcbe41'; ctx.fillRect(120 + Math.sin(performance.now() / 500) * 80, 120, 180, 180);
          requestAnimationFrame(draw);
        };
        draw();
        resolve(stream);
      };
    });
  });
  const grant = () => page.evaluate(() => (window as unknown as { justismGrantCamera: () => void }).justismGrantCamera());
  await page.goto(`${baseURL}booth/`);
  await page.getByRole('button', { name: /Justism Standard/ }).click();
  await expect.poll(async () => (await cameraSnapshot(page)).requests).toBe(1);
  await page.evaluate(() => { window.location.hash = '#/admin'; });
  await expect(page.getByRole('button', { name: '프레임 다시 선택' })).toBeVisible();
  expect((await cameraSnapshot(page)).requests).toBe(1);
  await page.evaluate(() => history.replaceState(null, '', window.location.pathname));
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  await page.getByRole('button', { name: /Startup Edition/ }).click();
  expect((await cameraSnapshot(page)).requests).toBe(1);
  await grant();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  expect(await cameraSnapshot(page)).toEqual({ requests: 1, current: 0, tracks: ['live'] });
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  await page.getByRole('link', { name: '관리자', exact: true }).click();
  await expect.poll(() => cameraSnapshot(page)).toEqual({ requests: 1, current: -1, tracks: ['ended'] });

  await page.goBack();
  await page.getByRole('button', { name: /Justism Standard/ }).click();
  await expect.poll(async () => (await cameraSnapshot(page)).requests).toBe(2);
  await page.getByRole('button', { name: '프레임 다시 선택' }).click();
  await page.getByRole('link', { name: '관리자', exact: true }).click();
  await grant();
  await expect.poll(() => cameraSnapshot(page)).toEqual({ requests: 2, current: -1, tracks: ['ended', 'ended'] });
  await context.close();
});

test('home screen manifest launches the booth in standalone mode under the Pages path', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await context.newPage();
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { configurable: true, value: true }));
  await page.goto(`${baseURL}booth/`);
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.getByRole('button', { name: /전체 화면/ })).toHaveCount(0);
  const link = page.locator('link[rel="manifest"]');
  await expect(link).toHaveCount(1);
  const manifestUrl = await link.evaluate((element) => (element as HTMLLinkElement).href);
  const response = await page.request.get(manifestUrl);
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.display).toBe('standalone');
  expect(new URL(manifest.start_url, manifestUrl).href).toBe(`${baseURL}booth/`);
  expect(new URL(manifest.scope, manifestUrl).href).toBe(baseURL);
  expect(manifest.name).toBe('저스트 포토부스');
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((entry: { sizes: string }) => entry.sizes === `${size}x${size}`);
    expect(icon).toBeDefined();
    const iconUrl = new URL(icon.src, manifestUrl).href;
    expect(iconUrl).toBe(`${baseURL}icons/booth-${size}.png`);
    const response = await page.request.get(iconUrl);
    expect(response.ok()).toBe(true);
    const metadata = await sharp(await response.body()).metadata();
    expect([metadata.format, metadata.width, metadata.height, metadata.hasAlpha]).toEqual(['png', size, size, false]);
  }
  for (const size of [152, 167, 180]) {
    const icon = page.locator(`link[rel="apple-touch-icon"][sizes="${size}x${size}"]`);
    const iconUrl = await icon.evaluate((element) => (element as HTMLLinkElement).href);
    expect(iconUrl).toBe(`${baseURL}icons/booth-${size}.png`);
    const response = await page.request.get(iconUrl);
    expect(response.ok()).toBe(true);
    const metadata = await sharp(await response.body()).metadata();
    expect([metadata.format, metadata.width, metadata.height, metadata.hasAlpha]).toEqual(['png', size, size, false]);
  }
  await page.goto(new URL(manifest.start_url, manifestUrl).href);
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await context.close();
});

test('admin gallery requires a password and shows saved student numbers by frame', async ({ browser, browserName, baseURL }, info) => {
  const context = await browser.newContext({ viewport: { width: 834, height: 1194 } });
  const page = await context.newPage();
  try {
    const api = new URL('/api/mock/', baseURL).href;
    const studentIds = browserName === 'chromium' ? ['007701', '007702'] : ['007711', '007712'];
    const [photo, preview] = await Promise.all([
      sharp({ create: { width: 6192, height: 18456, channels: 3, background: '#275e7a' } }).jpeg().toBuffer(),
      sharp({ create: { width: 516, height: 1538, channels: 3, background: '#275e7a' } }).jpeg().toBuffer(),
    ]);
    for (const [index, frame] of ['standard', 'startup'].entries()) {
      const response = await page.request.post(`${api}save`, { multipart: {
        studentId: studentIds[index], frame, requestId: crypto.randomUUID(),
        photo: { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo },
        preview: { name: 'preview.jpg', mimeType: 'image/jpeg', buffer: preview },
      } });
      expect(response.ok()).toBe(true);
    }

    expect((await page.request.get(`${api}admin-photos`)).status()).toBe(401);
    await page.goto(`${baseURL}booth/`);
    await page.getByRole('link', { name: '관리자', exact: true }).click();
    await expect(page).toHaveURL(`${baseURL}admin/`);
    await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
    await expect(page.locator('.admin-photo-card')).toHaveCount(0);
    await page.getByLabel('비밀번호').fill('0000');
    await page.getByRole('button', { name: '관리자 로그인' }).click();
    await expect(page.getByRole('alert')).toContainText('관리자 비밀번호를 확인해 주세요.');
    await page.getByLabel('비밀번호').fill('2468');
    await page.getByRole('button', { name: '관리자 로그인' }).click();
    await expect(page.getByRole('heading', { name: '저장된 사진' })).toBeVisible();

    const cards = page.locator('.admin-photo-card');
    const first = cards.filter({ hasText: studentIds[0] });
    const second = cards.filter({ hasText: studentIds[1] });
    await expect(first).toContainText('Justism Standard');
    await expect(second).toContainText('Startup Edition');
    await first.scrollIntoViewIfNeeded();
    await expect.poll(() => first.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(516);

    await page.getByRole('button', { name: /Justism Standard/ }).click();
    await expect(first).toBeVisible();
    await expect(second).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Justism Standard/ })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /Startup Edition/ }).click();
    await expect(second).toBeVisible();
    await expect(first).toHaveCount(0);
    await page.getByRole('button', { name: /^전체/ }).click();
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    await page.screenshot({ path: info.outputPath('admin-gallery.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('button', { name: '로그아웃' }).click();
    await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
    await expect(cards).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
  } finally { await context.close(); }
});

test('dedicated photo URLs open directly, survive reload, and preserve old shared links', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 834, height: 1194 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const booth = `${baseURL}booth/`;
  const lookup = `${baseURL}lookup/`;
  const admin = `${baseURL}admin/`;
  const expectBooth = async () => {
    await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Justism Standard/ })).toBeEnabled();
    await expect(page.locator('.student-page')).toHaveCount(0);
    await expect(page.getByRole('link', { name: '학생 조회 화면' })).toHaveCount(0);
    const links = await page.locator('.booth-header a').evaluateAll((elements) => elements.map((element) => (element as HTMLAnchorElement).href));
    expect(links).toEqual([admin]);
    await expect.poll(() => page.locator('.option-art img').evaluateAll((images) => images.length === 2 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  };
  const expectLookup = async () => {
    await expect(page.getByLabel('학번')).toBeVisible();
    await expect(page.getByRole('button', { name: '내 사진 찾기' })).toBeVisible();
    await expect(page.locator('.booth-page')).toHaveCount(0);
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
    await expect.poll(() => page.locator('.hero-strip img').evaluateAll((images) => images.length === 2 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  };
  const expectAdmin = async () => {
    await expect(page.getByRole('heading', { name: '관리자 페이지' })).toBeVisible();
    await expect(page.getByLabel('비밀번호')).toBeVisible();
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
  };
  try {
    for (const [url, check] of [[booth, expectBooth], [lookup, expectLookup], [admin, expectAdmin]] as const) {
      const response = await page.goto(url);
      expect(response?.status()).toBe(200);
      await expect(page).toHaveURL(url);
      await check();
      await page.reload();
      await expect(page).toHaveURL(url);
      await check();
    }

    // A dedicated path still selects the camera even if Safari removes or
    // someone appends a fragment to the address.
    await page.goto(`${booth}#/admin`);
    await expectBooth();
    await page.getByRole('link', { name: '관리자', exact: true }).click();
    await expect(page).toHaveURL(admin);
    await expectAdmin();
    await page.getByRole('link', { name: '촬영 화면' }).click();
    await expect(page).toHaveURL(booth);
    await expectBooth();

    for (const [oldUrl, url, check] of [[baseURL!, lookup, expectLookup], [`${baseURL}#/booth`, booth, expectBooth], [`${baseURL}#/admin`, admin, expectAdmin]] as const) {
      await page.goto(oldUrl);
      await expect(page).toHaveURL(url);
      await check();
    }
  } finally { await context.close(); }
});
