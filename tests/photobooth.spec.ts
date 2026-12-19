import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

const manifest = JSON.parse(await readFile(new URL('../src/frame-manifest.json', import.meta.url), 'utf8')) as {
  id: string; title: string; preview: string; width: number; height: number;
  slots: { x: number; y: number; width: number; height: number }[];
}[];
type Sample = { x: number; y: number; color: number[] };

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

async function select(page: Page, frame: typeof manifest[number]) {
  await page.getByRole('button', { name: new RegExp(frame.title) }).click();
  await page.getByRole('button', { name: '테스트 영상 사용' }).click();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
}

async function capture(page: Page, frame: typeof manifest[number], info: TestInfo) {
  const samples = await samplesFor(frame);
  await page.evaluate(() => {
    const state = { starts: {} as Record<number, number>, shutters: [] as number[] };
    (window as unknown as { justismTiming: typeof state }).justismTiming = state;
    const observer = new MutationObserver(() => {
      const label = document.querySelector('.capture-heading h1')?.textContent;
      const index = Number(label?.match(/^(\d)번째 컷$/)?.[1]);
      const timer = document.querySelector('[data-testid="countdown"]')?.textContent;
      if (index && timer === '13초' && state.starts[index] == null) state.starts[index] = performance.now();
      if (index && document.querySelector('[data-testid="shutter"]') && state.shutters[index - 1] == null) state.shutters[index - 1] = performance.now();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole('button', { name: '촬영 시작' }).click();

  for (let i = 0; i < 4; i++) {
    await expect(page.getByRole('heading', { name: `${i + 1}번째 컷` })).toBeVisible();
    await expect(page.getByTestId('countdown')).toHaveText('13초');
    const targets = [...samples[i].transparent, samples[i].sticker];
    await expect.poll(async () => page.getByTestId('live-preview').evaluate((element, points) => {
      const canvas = element as HTMLCanvasElement;
      const context = canvas.getContext('2d')!;
      return points.every((point) => {
        const pixel = context.getImageData(Math.floor(canvas.width * point.x), Math.floor(canvas.height * point.y), 1, 1).data;
        return point.color.every((channel, index) => Math.abs(channel - pixel[index]) <= 35);
      });
    }, targets), { timeout: 4000 }).toBe(true);
    if (i === 0) await page.screenshot({ path: info.outputPath(`${frame.id}-viewfinder.png`) });
    await expect(page.getByTestId('countdown')).toHaveText('3초');
    await expect(page.getByTestId('countdown')).toHaveText('2초');
    await expect(page.getByTestId('countdown')).toHaveText('1초');
    await expect(page.getByTestId('shutter')).toBeAttached();
    await expect(page.getByTestId('shot-count')).toHaveText(`${i + 1} / 4`);
  }
  const timing = await page.evaluate(() => (window as unknown as { justismTiming: { starts: Record<number, number>; shutters: number[] } }).justismTiming);
  expect(timing.shutters).toHaveLength(4);
  for (let i = 0; i < 4; i++) {
    const elapsed = timing.shutters[i] - timing.starts[i + 1];
    expect(elapsed).toBeGreaterThanOrEqual(12800);
    expect(elapsed).toBeLessThan(14500);
  }
  console.log(`${frame.id} intervals: ${timing.shutters.map((value, index) => Math.round(value - timing.starts[index + 1])).join(', ')} ms`);
  await expect(page.getByRole('heading', { name: '촬영 완료!' })).toBeVisible({ timeout: 85000 });
  await expect(page.getByTestId('final-preview')).toBeVisible();
  await page.screenshot({ path: info.outputPath(`${frame.id}-review.png`) });
  expect(await page.locator('input').count()).toBe(2);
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
  const name = browserName === 'chromium' ? '테스트가' : '웹킷테스트';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${baseURL}#/booth`);
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.locator('input')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Justism Standard/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('booth-selection.png') });

  for (const [i, frame] of manifest.entries()) {
    await select(page, frame);
    await capture(page, frame, info);
    await page.getByLabel('학번').fill(id);
    await page.getByLabel('이름').fill(name);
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
        expect(Array.from(form.keys()).sort()).toEqual(['frame', 'name', 'photo', 'preview', 'requestId', 'studentId']);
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
  }
  await page.getByRole('link', { name: '학생 조회 화면' }).click();
  await expect(page.getByLabel('학번')).toHaveValue('');
  await page.goBack();
  await expect(page.getByRole('heading', { name: '프레임을 선택하세요.' })).toBeVisible();
  await expect(page.getByTestId('final-preview')).toHaveCount(0);
  expect(errors).toEqual([]);

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2, hasTouch: true, acceptDownloads: true });
  const student = await mobile.newPage();
  await student.goto(baseURL!);
  await student.reload(); // project-path refresh
  await expect(student.locator('input')).toHaveCount(2);
  await expect(student.getByText('저스트 포토부스', { exact: true })).toBeVisible();
  await expect(student.getByText('부스에서 찍은 사진을 학번과 이름으로 찾고 고화질로 저장하세요.', { exact: true })).toBeVisible();
  await expect(student.getByText('등록한 학번과 이름이 일치하는 사진을 조회할 수 있습니다. 두 정보를 아는 사람도 사진을 받을 수 있으니 유의해 주세요.')).toHaveCount(0);
  await student.screenshot({ path: info.outputPath('student-mobile.png'), fullPage: true });
  await student.getByLabel('학번').fill(String(Number(id)));
  await student.getByLabel('이름').fill(name);
  await student.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(student.getByRole('heading', { name: '사진을 찾지 못했어요.' })).toBeVisible();
  await student.getByLabel('학번').fill(id);
  await student.getByLabel('이름').fill('다른이름');
  await student.getByRole('button', { name: '내 사진 찾기' }).click();
  await expect(student.getByRole('heading', { name: '사진을 찾지 못했어요.' })).toBeVisible();
  await student.getByLabel('이름').fill(` ${name.normalize('NFD')} `);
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
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (deny) { deny = false; return Promise.reject(new DOMException('Test permission denial', 'NotAllowedError')); }
      if (constraints?.audio !== false || (constraints.video as MediaTrackConstraints)?.facingMode == null) throw new Error('Unexpected camera constraints');
      // A moving synthetic MediaStream exercises the same getUserMedia/video
      // recovery path without depending on Windows' virtual camera driver.
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(25);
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
  await page.goto(`${baseURL}#/booth`);
  await page.getByRole('button', { name: /Justism Standard/ }).click();
  await page.getByRole('button', { name: '카메라 켜기' }).click();
  await expect(page.getByRole('alert')).toContainText('카메라 권한이 꺼져 있습니다.');
  await page.getByRole('button', { name: '카메라 다시 연결' }).click();
  await expect(page.getByRole('button', { name: '촬영 시작' })).toBeEnabled({ timeout: 25000 });
  const constraints = await page.locator('video').evaluate((element) => {
    const stream = (element as HTMLVideoElement).srcObject as MediaStream;
    return { audio: stream.getAudioTracks().length, video: stream.getVideoTracks().length };
  });
  expect(constraints).toEqual({ audio: 0, video: 1 });
  await page.getByRole('button', { name: '촬영 시작' }).click();
  await expect(page.getByTestId('countdown')).toHaveText('10초');
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await page.waitForTimeout(14000);
  await expect(page.getByTestId('shot-count')).toHaveText('0 / 4');
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.getByTestId('countdown')).toHaveText('13초');
  await expect(page.getByTestId('countdown')).toHaveText('10초');
  await page.locator('video').evaluate((element) => { ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].stop(); });
  await expect(page.getByText('촬영 일시 정지')).toBeVisible();
  await page.getByRole('button', { name: '카메라 다시 연결' }).click();
  await expect(page.getByTestId('countdown')).toHaveText('13초');
  await expect(page.getByTestId('shutter')).toBeAttached({ timeout: 18000 });
  await expect(page.getByTestId('shot-count')).toHaveText('1 / 4');
  await page.screenshot({ path: info.outputPath('camera-recovered.png') });
  await page.getByRole('button', { name: '촬영 취소' }).click();
  await expect(page.getByTestId('live-preview')).toHaveCount(0);
  await context.close();
});
