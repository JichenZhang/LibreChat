import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { NEW_CHAT_PATH } from '../helpers';
import { resetPinnedState } from './pinned.helpers';
const modelTrigger = (page: Page) => page.getByRole('button', { name: 'Select a model' }).first();

/**
 * The query reaches the list after a debounce, and until then the unfiltered menu is still
 * rendered, so its options would pass for results. Only the search results render the
 * results announcement, so waiting on it waits for the list the query produced.
 */
async function openModelSearch(page: Page, query: string) {
  await modelTrigger(page).click();
  const search = page.locator('#model-search');
  await expect(search).toBeVisible();
  await search.fill(query);
  await expect(page.getByRole('listbox').getByRole('alert')).toHaveText(/results? found/i);
  await expect(page.getByRole('option').first()).toBeVisible();
  return search;
}

test.describe('model selector search', () => {
  test.afterEach(async ({ page }) => {
    await resetPinnedState(page);
  });
  test('keyboard navigation reaches every rendered search result @scenario:model-selector-search-keyboard-navigation-reaches-every-rendered-result', async ({
    page,
  }) => {
    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
    const search = await openModelSearch(page, 'mock');
    const options = page.locator('[role="option"]');
    const optionCount = await options.count();
    expect(optionCount).toBeGreaterThan(1);

    for (let index = 0; index < Math.min(optionCount, 3); index++) {
      await search.press('ArrowDown');
      await expect(search).toBeFocused();
    }
    const announcement = page.locator('[role="alert"]').first();
    const initialAnnouncement = await announcement.textContent();
    await search.fill('zzzz-no-results');
    await expect(announcement).toHaveText(/no results/i);
    expect(await announcement.textContent()).not.toBe(initialAnnouncement);
  });

  test('pinning a search result is keyboard reachable @scenario:model-selector-search-result-pin-is-keyboard-reachable', async ({
    page,
  }) => {
    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
    await resetPinnedState(page);
    const search = await openModelSearch(page, 'mock');
    const modelRows = page.getByRole('option').filter({ hasText: /mock-model-[a-z]/i });
    const tabbablePin = modelRows.locator('button[aria-label="Pin"][tabindex="0"]');

    for (
      let index = 0, optionCount = await page.getByRole('option').count();
      index <= optionCount && (await tabbablePin.count()) === 0;
      index++
    ) {
      await search.press('ArrowDown');
    }
    await expect(tabbablePin).toHaveCount(1);
    const activeRow = tabbablePin.locator('xpath=ancestor::*[@role="option"][1]');
    const modelName = (await activeRow.innerText()).match(/mock-model-[a-z]/i)?.[0];
    expect(modelName).toBeTruthy();
    const row = page.getByRole('option').filter({ hasText: modelName! }).first();
    await page.keyboard.press('Tab');
    await expect(tabbablePin).toBeFocused();
    await tabbablePin.press('Enter');
    await expect(row.locator('button[aria-label="Unpin"]')).toHaveCount(1);
  });

  test('search options expose one global position sequence @scenario:model-selector-search-options-report-global-positions', async ({
    page,
  }) => {
    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
    await openModelSearch(page, 'mock');

    const options = page.locator('[role="option"][aria-posinset]');
    await expect(options.first()).toBeVisible();
    const metadata = await options.evaluateAll((nodes) =>
      nodes.map((node) => ({
        position: Number(node.getAttribute('aria-posinset')),
        setSize: Number(node.getAttribute('aria-setsize')),
      })),
    );
    expect(metadata.length).toBeGreaterThan(0);
    expect(new Set(metadata.map((entry) => entry.setSize)).size).toBe(1);
    expect(metadata.map((entry) => entry.position)).toEqual(
      Array.from({ length: metadata.length }, (_, index) => index + 1),
    );
  });

  test('mobile search rows keep their controls inside the popover @scenario:model-selector-search-row-fits-mobile-popover', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
    await openModelSearch(page, 'mock');

    const row = page
      .locator('[role="option"]')
      .filter({
        has: page.locator('button[aria-label="Pin"]'),
      })
      .first();
    const pin = row.locator('button[aria-label="Pin"]');
    const menu = page.locator('[role="listbox"]').first();
    const rowBox = await row.boundingBox();
    const pinBox = await pin.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(pinBox).not.toBeNull();
    expect(menuBox).not.toBeNull();
    expect(rowBox!.x).toBeGreaterThanOrEqual(menuBox!.x);
    expect(pinBox!.x + pinBox!.width).toBeLessThanOrEqual(menuBox!.x + menuBox!.width + 1);
    expect(pinBox!.x + pinBox!.width).toBeLessThanOrEqual(390);
  });
});

const endpoint = 'Codex Mirror';
const sol = 'gpt-6.2-sol';
const astra = 'gpt-6.3-astra';
const terra = 'gpt-6.4-terra';
const deepseek = 'DeepSeek Official';

/** Exercise the installed client with synthetic directory responses only. */
async function gardenDirectory(page: Page, access = false) {
  const state = { access, updated: false, requestCount: 0 };
  await page.route(
    (url) => url.pathname === '/api/config',
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.modelSpecs = {
        gardenPicker: true,
        addedEndpoints: [endpoint, deepseek],
        prioritize: true,
        enforce: false,
        list: [
          {
            name: 'garden-codex-sol',
            label: 'GPT-6.2 Sol',
            softDefault: true,
            preset: { endpoint, model: sol },
          },
        ],
      };
      await route.fulfill({ response, json });
    },
  );
  await page.route('**/api/endpoints', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({
      response,
      json: Object.fromEntries(
        [endpoint, ...(state.access ? [deepseek] : [])].map((name) => [
          name,
          { ...config['Mock Provider C'], name, type: 'custom' },
        ]),
      ),
    });
  });
  await page.route(
    (url) => url.pathname === '/api/models' && url.searchParams.get('endpoint') === endpoint,
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get('view')).toBe('picker');
      state.requestCount++;
      const ids = [sol, 'codex-auto-review', astra];
      if (state.updated) ids.push(terra);
      const firstSeen = { [sol]: 1, [astra]: 2, [terra]: 3 };
      await route.fulfill({ json: { ids, firstSeen } });
    },
  );
  return state;
}

for (const width of [390, 1280]) {
  test('Garden selects a newly discovered chat model at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await gardenDirectory(page);
    await page.goto(NEW_CHAT_PATH);
    const trigger = modelTrigger(page);
    await expect(trigger).toContainText('GPT-6.2 Sol');
    await trigger.click();
    const options = page.getByRole('listbox').getByRole('option');
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText(astra);
    await expect(options.first()).toBeInViewport();
    await expect(options.last()).toContainText('GPT-6.2 Sol');
    await expect(page.getByRole('listbox')).toHaveCount(1);
    await options.first().hover();
    const pin = options.first().getByRole('button');
    const box = await pin.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await options.first().click();
    expect(state.requestCount).toBe(1);
    await expect(trigger).toContainText(astra);
    state.updated = true;
    await page.reload();
    await expect(trigger).toContainText(astra);
    await trigger.click();
    await expect(options).toHaveCount(3);
    await expect(options.first()).toContainText(terra);
    await expect(options.last()).toContainText('GPT-6.2 Sol');
    const search = page.locator('#model-search');
    await search.fill('review');
    await expect(options).toHaveCount(0);
    await search.clear();
    await expect(options).toHaveCount(3);
    await search.fill('6.3 Astra');
    await expect(options).toHaveCount(1);
    await search.press('ArrowDown');
    await search.press('Enter');
    await expect(trigger).toContainText(astra);
    expect(state.requestCount).toBe(2);

    // Check the outgoing choice at the HTTP boundary without contacting any provider.
    const chat = (url: URL) => url.pathname.startsWith('/api/agents/chat');
    await page.route(chat, (route) => route.fulfill({ status: 503, json: { error: 'fixture' } }));
    const input = page.getByRole('textbox', { name: 'Message input' });
    await input.fill('Picker wire check');
    const sent = page.waitForRequest(
      (request) => request.method() === 'POST' && chat(new URL(request.url())),
    );
    await page.getByTestId('send-button').click();
    expect((await sent).postDataJSON()).toMatchObject({ endpoint, model: astra });
  });
}

test('Garden recovers a failed catalog without changing the model or restoring revoked access', async ({
  page,
}) => {
  const state = await gardenDirectory(page, true);
  let disconnected = true;
  let count = 0;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const id = 'deepseek-v4-pro';
  await page.route(
    (url) => url.pathname === '/api/models' && url.searchParams.get('endpoint') === deepseek,
    async (route) => {
      count++;
      if (disconnected) return route.abort('internetdisconnected');
      await delayed;
      await route.fulfill({ json: { ids: [id], firstSeen: { [id]: 42 } } });
    },
  );
  await page.goto(NEW_CHAT_PATH);
  const trigger = modelTrigger(page);
  await trigger.click();
  const options = page.getByRole('listbox').getByRole('option');
  const retry = options.filter({ hasText: /DeepSeek Official.*Retry/i });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await expect(options.filter({ hasText: astra })).toBeVisible();
  const failedAttempts = count;
  disconnected = false;
  await retry.click();
  await expect.poll(() => count).toBeGreaterThan(failedAttempts);
  await expect(page.locator('#model-search')).toBeHidden();
  await trigger.click();
  await options.filter({ hasText: astra }).click();
  await expect(trigger).toContainText(astra);
  release();
  await trigger.click();
  await expect(options.filter({ hasText: id })).toBeVisible();
  await expect(trigger).toContainText(astra);
  const before = count;
  state.access = false;
  await page.reload();
  await expect(trigger).toContainText(astra);
  await trigger.click();
  await expect(options).toHaveCount(2);
  await page.locator('#model-search').fill('deepseek');
  await expect(options).toHaveCount(0);
  expect(count).toBe(before);
});
