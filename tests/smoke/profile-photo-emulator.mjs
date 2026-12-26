// With a disposable test copy running: node tests/smoke/profile-photo-emulator.mjs <qa-directory>
// The emulator issues HTTP download URLs. Give just this upload a first-party
// HTTPS alias in Playwright; never put a localhost exception in app code or rules.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';

const qa = (file) => import(pathToFileURL(resolve(process.argv[2], file)));
const { findRun } = await qa('testcopy.mjs');
const { openAs } = await qa('browser.mjs');
const { connect, Person } = await qa('people.mjs');
const run = findRun();
const place = await connect('testcopy');
assert.equal(run.checkout, process.cwd());
for (const endpoint of [run.app, place.auth, place.firestore]) {
    assert.equal(new URL(endpoint).hostname, '127.0.0.1');
}
assert.ok(place.project.startsWith('demo-'));
const accounts = JSON.parse(readFileSync(run.accounts, 'utf8'));
const owner = new Person(place, accounts.parent);
const viewer = new Person(place, accounts.coach);
await owner.enter();
await viewer.enter();
const memberIds = [owner.uid, viewer.uid].sort();
const friendship = 'friendships/' + memberIds.join('__');
if (!await owner.get(friendship)) {
    await owner.set(friendship, { requesterId: owner.uid, recipientId: viewer.uid, memberIds, status: 'pending' });
    await viewer.set(friendship, { status: 'accepted' }, { only: ['status'] });
}

const storage = `http://127.0.0.1:${run.ports.storage}/v0/b/${place.project}.appspot.com/o/`;
const alias = 'https://allplays.ai/__smoke__/avatar/';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQrJgGAAHVASijfq9bAAAAAElFTkSuQmCC', 'base64');
let uploaded;
async function servePhoto(page) {
    await page.route(alias + '**', async (route) => {
        const request = route.request();
        if (request.url() !== uploaded?.url || request.headers().referer) return route.abort();
        const response = await fetch(uploaded.local, { redirect: 'error' });
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!response.ok || !bytes.equals(png)) return route.abort();
        await route.fulfill({ contentType: 'image/png', body: bytes });
    });
}

async function checkImage(page, selector) {
    const image = page.locator(selector);
    await expect(image).toHaveAttribute('src', uploaded.url);
    await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(1);
}

const parent = await openAs({ run, role: 'parent', size: 'phone' });
try {
    const { page } = parent;
    await servePhoto(page);
    // Wrap only the Storage SDK download result in the unminified emulator bundle.
    // Use the actual object and download token, not a canned successful upload.
    let aliasEnabled = true;
    await page.exposeFunction('aliasProfilePhoto', (local) => {
        if (!aliasEnabled || !local.startsWith(storage)) return local;
        const path = decodeURIComponent(local.slice(storage.length).split('?')[0]);
        if (!path.startsWith(`profile-photos/users/${owner.uid}/`)) return local;
        uploaded = { local, path, url: alias + encodeURIComponent(path) };
        return uploaded.url;
    });
    await page.route(run.app + 'assets/*.js', async (route) => {
        const response = await route.fetch({ maxRedirects: 0 });
        const body = (await response.text()).replace('function getDownloadURL(', `
            async function getDownloadURL(ref) {
                return window.aliasProfilePhoto(await emulatorDownloadURL(ref));
            }
            function emulatorDownloadURL(`);
        await route.fulfill({ response, body });
    });
    await parent.open('/#/profile/settings');
    async function upload() {
        await page.locator('input[type=file]').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
        await expect(page.locator('.profile-summary-card img')).toHaveAttribute('src', /^blob:/);
        await page.getByRole('button', { name: 'Save profile' }).click();
    }
    async function hasPhotoPair() {
        const saved = await owner.get('users/' + owner.uid);
        return Boolean(uploaded && saved.photoPath === uploaded.path && saved.photoUrl === uploaded.url);
    }
    await upload();
    await expect.poll(hasPhotoPair, { timeout: 20000 }).toBe(true);
    await expect.poll(async () => (await viewer.get('publicUserProfiles/' + owner.uid))?.photoUrl === uploaded.url).toBe(true);
    await checkImage(page, '.profile-summary-card img');
    await page.reload();
    await checkImage(page, '.profile-summary-card img');

    // An unaliased HTTP replacement must not silently clear the working photo.
    aliasEnabled = false;
    await upload();
    await expect(page.getByText(/Profile photo URL is invalid/)).toBeVisible({ timeout: 20000 });
    assert.ok(await hasPhotoPair());
} finally {
    await parent.close();
}

const coach = await openAs({ run, role: 'coach', size: 'phone' });
try {
    await servePhoto(coach.page);
    await coach.open('/#/people/' + owner.uid);
    await checkImage(coach.page, 'header.app-card img');
    console.log('Uploaded PNG persisted in both profiles and rendered for the owner and an accepted friend.');
} finally {
    await coach.close();
}
