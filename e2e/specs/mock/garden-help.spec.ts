import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { setupHelpFixture } from './garden-help-fixture';
import { sendMessageAndWaitForCompletion } from './helpers';

const helpSite = 'http://127.0.0.1:25482';
const email = 'garden-help-u2@example.invalid';
const password = 'GardenHelpLocalFixture123!';
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ baseURL }) => setupHelpFixture(baseURL));
test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByTestId('login-button').click();
  await page.waitForURL('**/c/**');
});

test('work chat and its native Help side chat keep separate drafts; expand, edge Handle and reload preserve the same chat', async ({
  page,
}) => {
  await page.goto('/c/new');
  await sendMessageAndWaitForCompletion(
    page,
    'E2E_REPLY:U2 work goal is to preserve the sheet layout',
  );
  const main = page.getByRole('textbox', { name: 'Message input' }).first();
  await main.fill('PRIVATE WORK DRAFT');
  let agentRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/agents/'))
      agentRequests++;
  });
  const preference = () => page.evaluate(() => localStorage.getItem('lastConversationSetup_0'));
  const ordinaryPreference = await preference();
  await page.getByRole('button', { name: 'Garden Help', exact: true }).click();
  const panel = page.locator('[data-side-chat]');
  const frame = page.locator('[data-side-chat]');
  const input = frame.getByRole('textbox', { name: 'Message input' });
  await expect(input).toBeVisible();
  expect(await preference()).toBe(ordinaryPreference);
  await expect(panel.getByRole('region', { name: 'Source snapshot', exact: true })).toHaveCount(0);
  await expect(frame.getByRole('region', { name: 'Source snapshot', exact: true })).toHaveCount(0);
  expect(agentRequests).toBe(0);
  const helpId = await panel.getAttribute('data-side-chat');
  const sourceURL = '/c/' + helpId + '?gardenHelp=1';
  await frame.getByRole('button', { name: 'I am having trouble with Garden', exact: true }).click();
  await expect(input).toHaveValue('I am having trouble with Garden');
  await input.fill('E2E_REPLY:NATIVE_HELP_SENTINEL');
  await input.press('Enter');
  await expect(
    frame.getByText('E2E reply NATIVE_HELP_SENTINEL', { exact: true }).last(),
  ).toBeVisible();
  await expect(
    frame.getByRole('button', { name: 'I am having trouble with Garden', exact: true }),
  ).toHaveCount(0);
  await input.fill('PRIVATE HELP DRAFT');
  await input.press('Escape');
  await expect(panel).not.toBeVisible();
  const keyboardLauncher = page.getByRole('button', { name: 'Garden Help', exact: true });
  await expect(keyboardLauncher).toBeFocused();
  await keyboardLauncher.press('Enter');
  await expect(input).toHaveValue('PRIVATE HELP DRAFT');
  const popupPromise = page.waitForEvent('popup');
  await panel.getByRole('button', { name: 'Expand in a new tab', exact: true }).click();
  const expanded = await popupPromise;
  await expect(panel).not.toBeVisible();
  await expect(expanded.getByRole('textbox', { name: 'Message input' })).toHaveValue(
    'PRIVATE HELP DRAFT',
  );
  await expanded.getByRole('textbox', { name: 'Message input' }).fill('EXPANDED HELP DRAFT');
  await expanded.close();
  await page.getByRole('button', { name: 'Garden Help', exact: true }).click();
  await expect(input).toHaveValue('EXPANDED HELP DRAFT');
  await input.fill('PRIVATE HELP DRAFT');
  expect(await preference()).toBe(ordinaryPreference);
  expect(await panel.getAttribute('data-side-chat')).toBe(helpId);
  await expect(panel.getByRole('region', { name: 'Source snapshot', exact: true })).toHaveCount(0);
  await expect(frame.getByRole('region', { name: 'Source snapshot', exact: true })).toHaveCount(0);
  await expect(main).toHaveValue('PRIVATE WORK DRAFT');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const launcher = page.getByRole('button', { name: 'Garden Help', exact: true });
  await expect(launcher).toBeVisible();
  const circle = (await launcher.boundingBox())!;
  expect(circle.width).toBe(48);
  expect(circle.height).toBe(48);
  await page.mouse.move(circle.x + 24, circle.y + 24);
  await page.mouse.down();
  await page.mouse.move(388, 450, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await launcher.boundingBox())?.width).toBe(44);
  expect((await launcher.boundingBox())?.height).toBe(64);
  await page.reload();
  await expect.poll(async () => (await launcher.boundingBox())?.width).toBe(44);
  await launcher.click();
  await expect(input).toHaveValue('PRIVATE HELP DRAFT');
  expect(await panel.getAttribute('data-side-chat')).toBe(helpId);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  const handle = (await launcher.boundingBox())!;
  await page.mouse.move(handle.x + 22, handle.y + 32);
  await page.mouse.down();
  await page.mouse.move(160, 420, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await launcher.boundingBox())?.width).toBe(48);
  await launcher.click();
  await expect(panel).toHaveRole('dialog');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  const requestsBeforeReopen = agentRequests;
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        localStorage.setItem('color-theme', value);
        localStorage.setItem('lang', JSON.stringify('zh-Hans'));
      }, theme);
      await page.reload();
      const entry = page.getByRole('button', { name: 'Garden 帮助', exact: true });
      await entry.click();
      await expect(panel).toHaveRole(width === 375 ? 'dialog' : 'region');
      await expect(panel).toHaveAttribute('data-side-chat', helpId!);
      await expect(panel.getByRole('textbox', { name: '消息输入' })).toHaveValue(
        'PRIVATE HELP DRAFT',
      );
      await expect(panel.getByRole('button', { name: '在新标签页中展开' })).toBeVisible();
      await expect(entry).not.toBeVisible();
      await page.screenshot({
        path: resolve(process.env.E2E_HELP_EVIDENCE!, 'side-' + width + '-' + theme + '.png'),
      });
      await panel.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(entry).toBeVisible();
    }
  }
  expect(agentRequests).toBe(requestsBeforeReopen);
  // Restore the existing journey's language before its cold/native navigation assertions.
  await page.evaluate(() => localStorage.setItem('lang', JSON.stringify('en')));
  await page.reload();
  const bounded = await page.context().newPage();
  await bounded.goto(sourceURL);
  const expected = new URL(sourceURL!, 'http://127.0.0.1:25483');
  await expect.poll(() => new URL(bounded.url()).pathname).toBe(expected.pathname);
  await expect(bounded.getByRole('button', { name: 'Select a model', exact: true })).toHaveCount(0);
  // Cold direct/history navigation must recover the server-owned Help marker.
  await bounded.goto(new URL(expected.pathname, 'http://127.0.0.1:25483').href);
  // The server-owned marker can restore Help without normalizing its display query.
  await expect.poll(() => new URL(bounded.url()).pathname).toBe(expected.pathname);
  await expect(bounded.getByRole('textbox', { name: 'Message input' })).toHaveValue(
    'PRIVATE HELP DRAFT',
  );
  await expect(bounded.getByRole('button', { name: 'Select a model', exact: true })).toHaveCount(0);
  await bounded.reload();
  await expect(bounded.getByRole('textbox', { name: 'Message input' })).toHaveValue(
    'PRIVATE HELP DRAFT',
  );
  await expect.poll(() => new URL(bounded.url()).pathname).toBe(expected.pathname);
  await bounded.close();
  const ordinary = await page.context().newPage();
  await ordinary.goto('/c/new');
  await expect(ordinary.getByRole('button', { name: 'Select a model', exact: true })).toHaveText(
    'Work fixture',
  );
  await ordinary.close();
});

test('native once approval copies verified source to real Help/PG, then own/shared views show a real maintainer update', async ({
  page,
  browser,
}) => {
  await page.getByRole('button', { name: 'Garden Help', exact: true }).click();
  const frame = page.locator('[data-side-chat]');
  const input = frame.getByRole('textbox', { name: 'Message input' });
  await expect(input).toBeVisible();
  await input.fill('P2，E2E_GARDEN_HELP_SUBMIT synthetic own current message');
  await input.press('Enter');
  await expect(
    frame.getByText('Visible to all signed-in Garden users', { exact: true }),
  ).toBeVisible();
  await frame.getByText(/Submitted materials \(1\)/).click();
  await expect(frame.getByText(/synthetic own current message/).last()).toBeVisible();
  await page.screenshot({
    path: resolve(process.env.E2E_HELP_EVIDENCE!, 'H1-R1-native-approval.png'),
  });
  await frame.getByRole('button', { name: 'Submit to Garden Help', exact: true }).click();
  const ownLink = frame.getByRole('link', { name: 'My feedback', exact: true });
  await expect(ownLink).toBeVisible({ timeout: 30000 });
  await page.screenshot({
    path: resolve(process.env.E2E_HELP_EVIDENCE!, 'H1-R1-native-receipt.png'),
  });
  const ownURL = (await ownLink.getAttribute('href'))!;
  const issueURL = (await frame
    .getByRole('link', { name: 'Shared issue', exact: true })
    .getAttribute('href'))!;
  await page.context().addCookies([{ name: 'u2actor', value: 'u2-alice', url: helpSite }]);
  const own = await page.context().newPage();
  await own.goto(ownURL);
  await expect(own.getByText('仅你和 Garden Help 维护者可见', { exact: true })).toBeVisible();
  await expect(own.getByText(/PRIVATE WORK DRAFT/)).toHaveCount(0);
  await own.getByText('原文片段 1', { exact: true }).click();
  await expect(own.getByText(/synthetic own current message/)).toBeVisible();
  const maintainer = await browser.newContext();
  await maintainer.addCookies([{ name: 'u2actor', value: 'u2-maintainer', url: helpSite }]);
  const manage = await maintainer.newPage();
  await manage.goto(issueURL);
  await manage.getByLabel('真实处理状态', { exact: true }).selectOption('planned');
  await manage
    .getByLabel('公开处理说明', { exact: true })
    .fill('U2 maintainer reviewed the approved summary.');
  await manage.getByLabel('维护者优先级', { exact: true }).selectOption('P2');
  await manage.getByRole('button', { name: '保存处理结果', exact: true }).click();
  await expect(
    manage.getByText('处理结果已保存，所有已登录 Garden 用户可见。', { exact: true }),
  ).toBeVisible();
  const bob = await browser.newContext();
  await bob.addCookies([{ name: 'u2actor', value: 'u2-bob', url: helpSite }]);
  const shared = await bob.newPage();
  await shared.goto(issueURL);
  await expect(
    shared.getByText('U2 maintainer reviewed the approved summary.', { exact: true }).first(),
  ).toBeVisible();
  await expect(shared.getByText(/已计划/).first()).toBeVisible();
  const feedbackId = new URL(ownURL).searchParams.get('id');
  expect((await shared.request.get(`${helpSite}/api/help/feedback/${feedbackId}`)).status()).toBe(
    404,
  );
  await shared.screenshot({
    path: resolve(process.env.E2E_HELP_EVIDENCE!, 'H1-R1-shared-progress.png'),
    fullPage: false,
  });
  await shared.getByLabel('你的紧急程度', { exact: true }).selectOption('P1');
  await shared.getByRole('button', { name: '保存我的建议', exact: true }).click();
  await expect(shared.getByText('你的建议已保存。', { exact: true })).toBeVisible();
  await shared.goto(helpSite + '/feedback/');
  await expect(
    shared
      .locator('article')
      .filter({
        has: shared.locator(
          'a[href="' + new URL(issueURL).pathname + new URL(issueURL).search + '"]',
        ),
      })
      .getByText('仅给过建议 · 你的紧急程度：P1', { exact: true }),
  ).toBeVisible();
  await shared.setViewportSize({ width: 390, height: 844 });
  expect(await shared.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await shared.screenshot({
    path: resolve(process.env.E2E_HELP_EVIDENCE!, 'H1-R1-participation-narrow.png'),
    fullPage: true,
  });
  const issueId = new URL(issueURL).searchParams.get('id');
  await manage.goto(helpSite + '/manage/?id=' + issueId);
  await expect(manage.getByText(/P1：1 人/)).toBeVisible();
  await manage.getByText('查看个人建议', { exact: true }).click();
  await expect(manage.getByText(/u2-bob · P1/)).toBeVisible();
  await expect(manage.getByText('已授权的反馈摘要', { exact: true })).toBeVisible();
  await manage.screenshot({
    path: resolve(process.env.E2E_HELP_EVIDENCE!, 'H1-R1-maintainer.png'),
    fullPage: true,
  });
  await own.goto(issueURL);
  await own.getByLabel('你的紧急程度', { exact: true }).selectOption('P2');
  await own.getByRole('button', { name: '保存我的建议', exact: true }).click();
  await expect(own.getByText('你的建议已保存。', { exact: true })).toBeVisible();
  await own.goto(ownURL);
  await own.getByRole('button', { name: '删除我的反馈', exact: true }).click();
  const deletion = own.getByRole('dialog');
  await expect(deletion.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await expect(deletion.getByText(/原聊天和当前紧急程度建议会保留/)).toBeVisible();
  const deleting = own.waitForResponse(
    (response) =>
      response.url().includes('/api/help/feedback/') && response.request().method() === 'DELETE',
  );
  await deletion.getByRole('button', { name: '删除我的反馈', exact: true }).click();
  const deleted = await deleting;
  expect(await deleted.text()).toContain('deleted');
  expect(deleted.status()).toBe(200);
  await expect(
    own.getByText('反馈及你提交的材料已删除；原聊天和当前意见保留。', { exact: true }),
  ).toBeVisible();
  await expect(
    own
      .locator('article')
      .filter({
        has: own.locator('a[href="' + new URL(issueURL).pathname + new URL(issueURL).search + '"]'),
      })
      .getByText('仅给过建议 · 你的紧急程度：P2', { exact: true }),
  ).toBeVisible();
  await own.goto(issueURL);
  await own.getByRole('button', { name: '撤回我的建议', exact: true }).click();
  await expect(own.getByText('你的建议已撤回。', { exact: true })).toBeVisible();
  await shared.goto(helpSite + '/manage/');
  await expect(
    shared.getByText('你没有访问这份材料或管理操作的权限。', { exact: true }),
  ).toBeVisible();
  await shared.goto(issueURL);
  await shared.getByLabel('你的紧急程度', { exact: true }).selectOption('P0');
  await bob.addCookies([{ name: 'u2actor', value: 'u2-alice', url: helpSite }]);
  await shared.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(
    shared.getByText('身份或权限已变化，旧材料和编辑已清除。请重新加载。', { exact: true }),
  ).toBeVisible();
  await expect(shared.getByLabel('你的紧急程度', { exact: true })).toHaveCount(0);
  await bob.clearCookies();
  await shared.reload();
  await expect(shared.getByText('登录已失效，请重新登录。', { exact: true })).toBeVisible();
  await expect(shared.getByRole('link', { name: '重新登录', exact: true })).toBeVisible();
  await maintainer.close();
  await bob.close();
  await own.close();
});
