import { expect, test } from '@playwright/test';

// Smoke flow against the web build: home -> create from template -> draw ->
// select -> save to the browser library -> add page. The desktop Tauri build
// uses the same React app and stores with Rust-backed storage.

test('create, draw, save and add a page', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Sketrix' })).toBeVisible();
  await expect(page.getByText('New document')).toBeVisible();

  await page.getByRole('button', { name: /Dotted whiteboard/ }).click();

  const canvas = page.getByLabel('Drawing canvas');
  await expect(canvas).toBeVisible();
  await expect(page.getByLabel('Document title')).toHaveValue('Untitled');

  await page.getByRole('button', { name: /Ballpoint pen/ }).click();

  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas has no bounding box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx - 160, cy - 90);
  await page.mouse.down();
  for (let i = 0; i <= 20; i += 1) {
    const t = i / 20;
    await page.mouse.move(cx - 160 + 320 * t, cy - 90 + 150 * Math.sin(t * Math.PI) );
  }
  await page.mouse.up();

  await expect(page.getByText(/1 object on page/)).toBeVisible();
  await expect(page.getByText(/Unsaved changes/)).toBeVisible();

  await page.getByRole('button', { name: /^Save / }).click();
  await expect(page.getByText(/Saved 'Untitled'/)).toBeVisible();
  await expect(page.getByText(/Saved \d/)).toBeVisible();

  const library = await page.evaluate(() => localStorage.getItem('sketrix.browser.library.v1'));
  expect(library).toContain('Untitled.sketrix');

  await page.getByRole('button', { name: 'Add page' }).click();
  await expect(page.getByText('Pages · 2')).toBeVisible();
});

test('command palette opens, filters and closes', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Blank whiteboard/ }).click();
  await expect(page.getByLabel('Drawing canvas')).toBeVisible();

  await page.keyboard.press('Control+K');
  const paletteInput = page.getByLabel('Command search');
  await expect(paletteInput).toBeVisible();
  await paletteInput.fill('zoom in');
  await expect(page.getByRole('option', { name: /Zoom in/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(paletteInput).toHaveCount(0);
});
