// tests/e2e/specs/22-comments.spec.js
// F23 — Feed comment threads (v1.4). AC-23.1 through AC-23.10. (Numbered F23/AC-23.x because F22/AC-22.x
// are already taken by v1.3's polish pass in spec.md; this file is 22-* only because it is the 22nd spec file.)
//
// design.md §3.6c is the behavior spec; contract.md §6.A/§6.E (embedded select), §6.I
// (addComment), §6.J (softDeleteComment) and §7.12 (sanitizeComment) are the data-layer contract.
//
// EVERY network call in this file is mocked (helpers/mock.js: mockHomeDataAndWrites /
// mockHistoryFirstPageAndWrites for feeds + pets, mockCommentWrites for feed_comments) — nothing
// here ever reaches the live Supabase project, and it needs none. The DB-level guarantees (anon
// can only INSERT id/feed_id/body/author, only UPDATE deleted_at, no DELETE, the 1..280 check)
// are the migration's job (backend/schema.sql) and are not re-proven here.
//
// Fixture times are written with an explicit -07:00 offset (America/Los_Angeles is on PDT on
// 2026-09-16) rather than `new Date(y, m, d, h)`, so the assertions below don't depend on the
// Node process's own TZ matching the browser's emulated timezone.

'use strict';

const { test, expect } = require('../helpers/fixtures');
const { gotoHome, gotoHistory, seedQaLoggerName } = require('../helpers/app');
const {
  rowCommentButton,
  rowEditButton,
  rowDeleteButton,
  commentThread,
  commentInput,
  commentPostButton,
  commentCloseButton,
  commentDeleteButton,
  commentItems,
  confirmCancelButton,
  confirmDeleteButton,
  confirmRetryButton,
  editTimeInput,
  headline,
  counterPill,
  logButton,
  recentRows,
} = require('../helpers/selectors');
const {
  mockHomeDataAndWrites,
  mockHistoryFirstPageAndWrites,
  mockCommentWrites,
  countFeedRequests,
} = require('../helpers/mock');
const { assertTapTarget, scanForSeriousViolations, summarizeViolations } = require('../helpers/a11y');
const { shot } = require('../helpers/screenshot');
const { contrast } = require('../helpers/color');
const { QA_LOGGED_BY, CONSTANTS, SUPABASE_URL } = require('../config');

// Wednesday 2026-09-16, 8:00 PM Pacific: well after 3 AM (so "Today" is unambiguous) and well
// before midnight (no test straddles a day boundary mid-run).
const NOW = new Date('2026-09-16T20:00:00-07:00');
// What a comment posted "now" is stamped with by mockCommentWrites: 8:01 PM.
const POST_TIME = new Date('2026-09-16T20:01:00-07:00');

const PET_ID = '00000000-0000-4000-9000-000000000000'; // MOCK_PET_IDS.pumo

function feedAt(id, time, { loggedBy = 'Sam', comments } = {}) {
  const feed = { id, pet_id: PET_ID, created_at: `2026-09-16T${time}:17.342-07:00`, logged_by: loggedBy };
  // `comments` left undefined => the key is omitted entirely (a client-created feed shape).
  if (comments !== undefined) feed.comments = comments;
  return feed;
}
function commentAt(feedId, id, author, body, time) {
  return { id, feed_id: feedId, body, author, created_at: `2026-09-16T${time}:05.000-07:00` };
}

// Feed A (7:42 AM, Sam) carries two comments; feed B (10:00 AM, Alex) has none.
const FEED_A_ID = '11111111-1111-4111-8111-111111111111';
const FEED_B_ID = '22222222-2222-4222-8222-222222222222';
const FEED_C_ID = '33333333-3333-4333-8333-333333333333';
function feedA() {
  return feedAt(FEED_A_ID, '07:42', {
    loggedBy: 'Sam',
    comments: [
      commentAt(FEED_A_ID, 'c1', 'Sam', 'ate half', '07:48'),
      commentAt(FEED_A_ID, 'c2', null, "he lied, I already fed him", '08:15'),
    ],
  });
}
function feedB() {
  return feedAt(FEED_B_ID, '10:00', { loggedBy: 'Alex', comments: [] });
}

// Home with feeds newest-first (B at 10:00, then A at 7:42), comment writes mocked and wired to
// the same state so a later refresh sees what the UI did.
async function setupHome(page, { recent = [feedB(), feedA()], todayCount = recent.length, commentOpts = {}, homeOpts = {} } = {}) {
  await page.clock.install({ time: NOW });
  const state = await mockHomeDataAndWrites(page, { recent, todayCount, ...homeOpts });
  const comments = await mockCommentWrites(page, state, { now: POST_TIME, ...commentOpts });
  await gotoHome(page);
  return { state, ...comments };
}

async function setupHistory(page, { feeds = [feedB(), feedA()], commentOpts = {} } = {}) {
  await page.clock.install({ time: NOW });
  const state = await mockHistoryFirstPageAndWrites(page, feeds);
  const comments = await mockCommentWrites(page, state, { now: POST_TIME, ...commentOpts });
  await gotoHistory(page, 'pumo');
  return { state, ...comments };
}

// The row that holds feed A / feed B (home). Located by its Comments button's own label, which
// carries the feed's time, so it keeps working after the row re-renders into a thread.
function rowOf(page, timeText) {
  return page.locator('.row', { hasText: timeText });
}

async function shotBothSchemes(page, { n = 22, screen, state }) {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(100);
  await shot(page, { n, screen, state, scheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(100);
  await shot(page, { n, screen, state, scheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
}

const announcer = (page) => page.locator('#status-region');

test.describe('F23 — Feed comment threads (v1.4)', () => {
  test.beforeEach(async ({ context }) => {
    await seedQaLoggerName(context, QA_LOGGED_BY);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.1 — comments ride along in the SAME requests as the feeds (contract.md §6.A/§6.E).
  // -----------------------------------------------------------------------------------------

  test('AC-23.1a — home: the recent-feeds GET embeds live comments in one request; the count GET does not', async ({
    page,
  }) => {
    const urls = [];
    page.on('request', (req) => {
      if (req.method() === 'GET' && req.url().includes('/rest/v1/')) urls.push(req.url());
    });
    await setupHome(page);
    await expect(rowCommentButton(page)).toHaveCount(2);

    const feedGets = urls.filter((u) => u.includes('/rest/v1/feeds'));
    const recent = feedGets.map((u) => new URL(u)).find((u) => u.searchParams.get('limit') === String(CONSTANTS.RECENT_LIST_SIZE));
    expect(recent, 'a recent-feeds GET should have been made').toBeTruthy();
    expect(recent.searchParams.get('select')).toBe(
      'id,pet_id,created_at,logged_by,comments:feed_comments(id,feed_id,body,author,created_at)'
    );
    expect(recent.searchParams.get('feed_comments.deleted_at')).toBe('is.null');
    expect(recent.searchParams.get('feed_comments.order')).toBe('created_at.asc');
    expect(recent.searchParams.get('deleted_at')).toBe('is.null');
    expect(recent.searchParams.get('pet_id')).toMatch(/^eq\./);

    const count = feedGets.map((u) => new URL(u)).find((u) => u.searchParams.get('select') === 'id');
    expect(count, 'the today-count GET should be unchanged (select=id, no embed)').toBeTruthy();
    expect(count.search).not.toContain('feed_comments');

    // No separate per-feed comment request was needed to render the badges.
    expect(urls.filter((u) => u.includes('/rest/v1/feed_comments'))).toHaveLength(0);
  });

  test('AC-23.1b — history: the first-page GET embeds live comments the same way', async ({ page }) => {
    const urls = [];
    page.on('request', (req) => {
      if (req.method() === 'GET' && req.url().includes('/rest/v1/feeds')) urls.push(req.url());
    });
    await setupHistory(page);
    await expect(rowCommentButton(page)).toHaveCount(2);

    const first = urls.map((u) => new URL(u)).find((u) => u.searchParams.get('limit') === String(CONSTANTS.HISTORY_PAGE_SIZE));
    expect(first).toBeTruthy();
    expect(first.searchParams.get('select')).toBe(
      'id,pet_id,created_at,logged_by,comments:feed_comments(id,feed_id,body,author,created_at)'
    );
    expect(first.searchParams.get('feed_comments.deleted_at')).toBe('is.null');
    expect(first.searchParams.get('feed_comments.order')).toBe('created_at.asc');
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.2 — the Comments button: order, label, badge.
  // -----------------------------------------------------------------------------------------

  test('AC-23.2a — home: a Comments button sits LEFT of Edit and Delete on every row (comment, edit, delete)', async ({
    page,
  }) => {
    await setupHome(page);
    const row = rowOf(page, '7:42');
    const boxes = [];
    for (const btn of [rowCommentButton(row), rowEditButton(row), rowDeleteButton(row)]) {
      boxes.push(await btn.boundingBox());
    }
    expect(boxes[0].x).toBeLessThan(boxes[1].x);
    expect(boxes[1].x).toBeLessThan(boxes[2].x);
    // DOM (and therefore tab) order matches the visual order.
    const order = await row.locator('.row__actions button').evaluateAll((els) => els.map((el) => el.className));
    expect(order).toEqual(['row__comment', 'row__edit', 'row__delete']);
  });

  test('AC-23.2b — home: badge shows the live count; its aria-label carries the count; the badge itself is aria-hidden', async ({
    page,
  }) => {
    await setupHome(page);
    const withTwo = rowCommentButton(rowOf(page, '7:42'));
    await expect(withTwo).toHaveAccessibleName(/^Comments on feed from .+, 2 comments$/);
    const badge = withTwo.locator('.row__badge');
    await expect(badge).toHaveText('2');
    await expect(badge).toHaveAttribute('aria-hidden', 'true');

    const none = rowCommentButton(rowOf(page, '10:00'));
    await expect(none).toHaveAccessibleName(/^Add a comment to feed from .+/);
    await expect(none.locator('.row__badge')).toHaveCount(0);

    await shotBothSchemes(page, { screen: 'home', state: 'comment-badge' });
  });

  test('AC-23.2c — a feed with no `comments` key at all (a client-created feed) is treated as having none', async ({
    page,
  }) => {
    await setupHome(page, { recent: [feedAt(FEED_C_ID, '12:00', { loggedBy: 'Sam' })] });
    const btn = rowCommentButton(page);
    await expect(btn).toHaveAccessibleName(/^Add a comment to feed from /);
    await expect(btn.locator('.row__badge')).toHaveCount(0);
    await btn.click();
    await expect(page.getByText('No comments yet.')).toBeVisible();
  });

  test('AC-23.2d — history: rows carry the same Comments button and badge', async ({ page }) => {
    await setupHistory(page);
    const withTwo = rowCommentButton(page).filter({ hasText: '' }).nth(1); // feeds are newest-first: B, then A
    await expect(withTwo).toHaveAccessibleName(/^Comments on feed from .+, 2 comments$/);
    await expect(withTwo.locator('.row__badge')).toHaveText('2');
  });

  test('AC-23.2e — a count over 9 reads "9+" on the badge but the aria-label keeps the real number', async ({ page }) => {
    const many = feedAt(FEED_C_ID, '12:00', {
      loggedBy: 'Sam',
      comments: Array.from({ length: 12 }, (_, i) => commentAt(FEED_C_ID, `m${i}`, 'Sam', `note ${i}`, '12:30')),
    });
    await setupHome(page, { recent: [many] });
    const btn = rowCommentButton(page);
    await expect(btn.locator('.row__badge')).toHaveText('9+');
    await expect(btn).toHaveAccessibleName(/, 12 comments$/);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.3 — opening the thread.
  // -----------------------------------------------------------------------------------------

  test('AC-23.3a — tapping Comments replaces the row with the thread: heading, each comment with author and time, composer', async ({
    page,
  }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();

    const thread = commentThread(page);
    await expect(thread).toBeVisible();
    await expect(thread).toHaveAttribute('data-row-open', 'true');
    await expect(thread.getByText(/^Comments on /)).toBeVisible();

    const items = commentItems(thread);
    await expect(items).toHaveCount(2);
    // Oldest first, body then a "{author} · {time}" caption (author null reads "Someone").
    await expect(items.nth(0).locator('.thread__body')).toHaveText('ate half');
    await expect(items.nth(0).locator('.thread__meta')).toHaveText(/^Sam · Today, 7:48\s?AM$/);
    await expect(items.nth(1).locator('.thread__body')).toHaveText('he lied, I already fed him');
    await expect(items.nth(1).locator('.thread__meta')).toHaveText(/^Someone · Today, 8:15\s?AM$/);
    await expect(items.nth(0).locator('.thread__meta time')).toHaveAttribute('datetime', /^2026-09-16T/);

    // Each comment has its own x, named for its author.
    await expect(commentDeleteButton(items.nth(0), "Sam")).toBeVisible();
    await expect(commentDeleteButton(items.nth(1), 'Someone')).toBeVisible();

    // The composer: a single-line input with a visually-hidden label, placeholder and maxlength.
    const input = commentInput(thread);
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('maxlength', String(CONSTANTS.COMMENT_MAX_LENGTH));
    await expect(input).toHaveAttribute('placeholder', 'Add a comment');
    await expect(input).toHaveAttribute('type', 'text');
    await expect(commentCloseButton(thread)).toBeVisible();
    await expect(commentPostButton(thread)).toBeVisible();

    await shotBothSchemes(page, { screen: 'home', state: 'thread-open' });
  });

  test('AC-23.3b — an empty thread reads "No comments yet."', async ({ page }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '10:00')).click();
    await expect(commentThread(page).getByText('No comments yet.')).toBeVisible();
    await expect(commentItems(commentThread(page))).toHaveCount(0);
    await shotBothSchemes(page, { screen: 'home', state: 'thread-empty' });
  });

  test('AC-23.3c — history: the same thread opens inline on a history row', async ({ page }) => {
    await setupHistory(page);
    await rowCommentButton(page).nth(1).click(); // A (feeds are newest-first: B, A)
    const thread = commentThread(page);
    await expect(commentItems(thread)).toHaveCount(2);
    await expect(commentInput(thread)).toBeFocused();
    await shotBothSchemes(page, { screen: 'history', state: 'thread-open' });
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.4 — one open row at a time, shared with Edit and Delete.
  // -----------------------------------------------------------------------------------------

  test('AC-23.4 — opening a thread closes another row\'s open Edit/Delete/thread, and vice versa', async ({ page }) => {
    await setupHome(page);

    // Thread on A, then Edit on B: the thread closes.
    await rowCommentButton(rowOf(page, '7:42')).click();
    await expect(commentThread(page)).toHaveCount(1);
    await rowEditButton(rowOf(page, '10:00')).click();
    await expect(commentThread(page)).toHaveCount(0);
    await expect(editTimeInput(page.locator('.row--edit-open'))).toBeVisible();

    // Thread on A again: B's editor closes.
    await rowCommentButton(rowOf(page, '7:42')).click();
    await expect(page.locator('.row--edit-open')).toHaveCount(0);
    await expect(commentThread(page)).toHaveCount(1);

    // Delete on B: the thread closes, the delete confirmation opens.
    await rowDeleteButton(rowOf(page, '10:00')).click();
    await expect(commentThread(page)).toHaveCount(0);
    await expect(page.locator('.row--confirm')).toHaveCount(1);

    // Thread on A while B's delete confirmation is open: B's confirmation closes.
    await rowCommentButton(rowOf(page, '7:42')).click();
    await expect(page.locator('.row--confirm')).toHaveCount(0);
    await expect(commentThread(page)).toHaveCount(1);

    // Thread on B: A's thread closes, never two threads at once, and B shows its own (empty) thread.
    await rowCommentButton(rowOf(page, '10:00')).click();
    await expect(commentThread(page)).toHaveCount(1);
    await expect(commentThread(page).getByText('No comments yet.')).toBeVisible();
    // ...and A (now closed) is back to a normal row whose badge still reads 2.
    await expect(rowCommentButton(rowOf(page, '7:42')).locator('.row__badge')).toHaveText('2');

    // Thread on A again: B's closes (still exactly one thread), showing A's own comments.
    await rowCommentButton(rowOf(page, '7:42')).click();
    await expect(commentThread(page)).toHaveCount(1);
    await expect(commentItems(commentThread(page))).toHaveCount(2);

    // Opening an editor on the row whose thread is open closes the thread, same as any row.
    await rowEditButton(rowOf(page, '10:00')).click();
    await expect(commentThread(page)).toHaveCount(0);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.5 — closing: Close, Escape, focus, and the badge updating without a list re-render.
  // -----------------------------------------------------------------------------------------

  test('AC-23.5a — Close returns to the normal row and focuses the Comments button', async ({ page }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    await commentCloseButton(commentThread(page)).click();
    await expect(commentThread(page)).toHaveCount(0);
    await expect(rowCommentButton(rowOf(page, '7:42'))).toBeFocused();
    await expect(page.locator('[data-row-open]')).toHaveCount(0);
  });

  test('AC-23.5b — Escape closes the thread (focus back on the Comments button), with no network call', async ({ page }) => {
    const { log } = await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    await expect(commentInput(commentThread(page))).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(commentThread(page)).toHaveCount(0);
    await expect(rowCommentButton(rowOf(page, '7:42'))).toBeFocused();
    expect(log.posts).toHaveLength(0);
    expect(log.patches).toHaveLength(0);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.6 — posting.
  // -----------------------------------------------------------------------------------------

  test('AC-23.6a — Post sends {id, feed_id, body, author} (never created_at), appends the returned comment, keeps the thread open, clears and refocuses the input, announces', async ({
    page,
  }) => {
    const { log } = await setupHome(page);
    const feedGets = countFeedRequests(page, 'GET');
    await rowCommentButton(rowOf(page, '10:00')).click();
    const thread = commentThread(page);
    const input = commentInput(thread);
    await input.fill('  ate   half\nof it  ');
    await commentPostButton(thread).click();

    await expect(commentItems(thread)).toHaveCount(1);
    await expect(commentItems(thread).first().locator('.thread__body')).toHaveText('ate half of it');
    await expect(commentItems(thread).first().locator('.thread__meta')).toHaveText(new RegExp(`^${QA_LOGGED_BY} · Today, 8:01\\s?PM$`));
    await expect(thread).toBeVisible(); // still open
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(announcer(page)).toHaveText('Comment added.');

    expect(log.posts).toHaveLength(1);
    const sent = log.posts[0].body;
    expect(Object.keys(sent).sort()).toEqual(['author', 'body', 'feed_id', 'id']);
    expect(sent.feed_id).toBe(FEED_B_ID);
    expect(sent.body).toBe('ate half of it'); // sanitizeComment: trimmed, whitespace collapsed
    expect(sent.author).toBe(QA_LOGGED_BY);
    expect(sent.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(log.posts[0].url).toBe(`${SUPABASE_URL}/rest/v1/feed_comments`);

    // No list re-render or refetch was triggered by the success.
    const getsAfterLoad = feedGets.count;
    await page.waitForTimeout(600);
    expect(feedGets.count).toBe(getsAfterLoad);
  });

  test('AC-23.6b — Enter in the input posts; the badge is right when the thread closes, with no list refetch', async ({
    page,
  }) => {
    const { log } = await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await commentInput(thread).fill('third one');
    const feedGetsBefore = countFeedRequests(page, 'GET');
    await commentInput(thread).press('Enter');
    await expect(commentItems(thread)).toHaveCount(3);
    expect(log.posts).toHaveLength(1);

    await commentCloseButton(thread).click();
    const btn = rowCommentButton(rowOf(page, '7:42'));
    await expect(btn).toHaveAccessibleName(/, 3 comments$/);
    await expect(btn.locator('.row__badge')).toHaveText('3');
    await page.waitForTimeout(400);
    expect(feedGetsBefore.count).toBe(0);
  });

  test('AC-23.6c — an empty or whitespace-only comment is ignored: no network call, thread stays open', async ({ page }) => {
    const { log } = await setupHome(page);
    await rowCommentButton(rowOf(page, '10:00')).click();
    const thread = commentThread(page);
    await commentPostButton(thread).click();
    await commentInput(thread).fill('   \t  ');
    await commentInput(thread).press('Enter');
    await commentPostButton(thread).click();
    await page.waitForTimeout(400);
    expect(log.posts).toHaveLength(0);
    await expect(thread).toBeVisible();
    await expect(thread.getByText('No comments yet.')).toBeVisible();
  });

  test('AC-23.6d — an author-less logger posts with author null and reads "Someone"', async ({ browser }) => {
    // A fresh context with NO saved name (the default beforeEach seeds one).
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      const { log } = await setupHome(page);
      await rowCommentButton(rowOf(page, '10:00')).click();
      await commentInput(commentThread(page)).fill('who fed him?');
      await commentPostButton(commentThread(page)).click();
      await expect(commentItems(commentThread(page))).toHaveCount(1);
      expect(log.posts[0].body.author).toBeNull();
      await expect(commentItems(commentThread(page)).first().locator('.thread__meta')).toHaveText(/^Someone · /);
    } finally {
      await context.close();
    }
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.7 — post failure and Retry.
  // -----------------------------------------------------------------------------------------

  test('AC-23.7a — a failed post shows "Couldn\'t post." with Retry/Cancel and the typed text kept; Retry reuses the SAME id and succeeds', async ({
    page,
  }) => {
    const { log } = await setupHome(page, { commentOpts: { postFailFirst: 1 } });
    await rowCommentButton(rowOf(page, '10:00')).click();
    const thread = commentThread(page);
    await commentInput(thread).fill('he lied');
    await commentPostButton(thread).click();

    await expect(thread.getByText("Couldn't post.")).toBeVisible();
    await expect(commentInput(thread)).toHaveValue('he lied'); // typed text kept
    await expect(thread.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(thread.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(commentItems(thread)).toHaveCount(0);
    await shotBothSchemes(page, { screen: 'home', state: 'comment-post-failed' });

    await thread.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(commentItems(thread)).toHaveCount(1);
    await expect(commentInput(thread)).toHaveValue('');
    await expect(announcer(page)).toHaveText('Comment added.');
    expect(log.posts).toHaveLength(2);
    expect(log.posts[1].body.id).toBe(log.posts[0].body.id); // same id => never a duplicate
    expect(log.posts[1].body.body).toBe('he lied');
  });

  test('AC-23.7b — Cancel after a failed post returns to the thread with the text still in the input, no comment added', async ({
    page,
  }) => {
    const { log } = await setupHome(page, { commentOpts: { postFailFirst: 1 } });
    await rowCommentButton(rowOf(page, '10:00')).click();
    const thread = commentThread(page);
    await commentInput(thread).fill('typed but not sent');
    await commentPostButton(thread).click();
    await expect(thread.getByText("Couldn't post.")).toBeVisible();
    await thread.getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(thread.getByText("Couldn't post.")).toHaveCount(0);
    await expect(commentInput(thread)).toHaveValue('typed but not sent');
    await expect(commentInput(thread)).toBeFocused();
    await expect(commentItems(thread)).toHaveCount(0);
    expect(log.posts).toHaveLength(1);
  });

  test('AC-23.7c — lost response: the first POST is stored but never answered; Retry gets 409/23505, the api fetches the row by id, and exactly one comment shows', async ({
    page,
  }) => {
    const { log } = await setupHome(page, { commentOpts: { postLostResponseFirst: true } });
    await rowCommentButton(rowOf(page, '10:00')).click();
    const thread = commentThread(page);
    await commentInput(thread).fill('did he eat?');
    await commentPostButton(thread).click();
    await expect(thread.getByText("Couldn't post.")).toBeVisible();

    await thread.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(commentItems(thread)).toHaveCount(1);
    await expect(commentItems(thread).first().locator('.thread__body')).toHaveText('did he eat?');
    expect(new Set(log.posts.map((p) => p.body.id)).size).toBe(1); // one id, ever
    expect(log.gets).toHaveLength(1);
    expect(log.gets[0]).toContain(`id=eq.${log.posts[0].body.id}`);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.8 — deleting a comment.
  // -----------------------------------------------------------------------------------------

  test('AC-23.8a — x turns just that comment into "Delete this comment?" with Cancel/Delete; Cancel restores it, no network call', async ({
    page,
  }) => {
    const { log } = await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await commentDeleteButton(commentItems(thread).nth(0), 'Sam').click();

    const first = commentItems(thread).nth(0);
    await expect(first.getByText('Delete this comment?')).toBeVisible();
    await expect(confirmCancelButton(first)).toBeFocused();
    await expect(confirmDeleteButton(first)).toBeVisible();
    // The other comment is untouched.
    await expect(commentItems(thread).nth(1).getByText('Delete this comment?')).toHaveCount(0);
    await expect(commentDeleteButton(commentItems(thread).nth(1), 'Someone')).toBeVisible();
    await shotBothSchemes(page, { screen: 'home', state: 'comment-delete-confirm' });

    await confirmCancelButton(first).click();
    await expect(thread.getByText('Delete this comment?')).toHaveCount(0);
    await expect(commentItems(thread)).toHaveCount(2);
    await expect(commentDeleteButton(commentItems(thread).nth(0), 'Sam')).toBeFocused();
    expect(log.patches).toHaveLength(0);
  });

  test('AC-23.8b — Delete PATCHes only deleted_at (id-filtered, deleted_at=is.null), removes the comment, announces, keeps the thread open, and needs no list refetch', async ({
    page,
  }) => {
    const { log } = await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    const feedGets = countFeedRequests(page, 'GET');
    await commentDeleteButton(commentItems(thread).nth(0), 'Sam').click();
    await confirmDeleteButton(commentItems(thread).nth(0)).click();

    await expect(commentItems(thread)).toHaveCount(1);
    await expect(commentItems(thread).first().locator('.thread__body')).toHaveText('he lied, I already fed him');
    await expect(thread).toBeVisible();
    await expect(announcer(page)).toHaveText('Comment deleted.');

    expect(log.patches).toHaveLength(1);
    expect(Object.keys(log.patches[0].body)).toEqual(['deleted_at']);
    const u = new URL(log.patches[0].url);
    expect(u.pathname).toBe('/rest/v1/feed_comments');
    expect(u.searchParams.get('id')).toBe('eq.c1');
    expect(u.searchParams.get('deleted_at')).toBe('is.null');
    await page.waitForTimeout(400);
    expect(feedGets.count).toBe(0);

    // Closing shows the lowered count on the badge.
    await commentCloseButton(thread).click();
    await expect(rowCommentButton(rowOf(page, '7:42')).locator('.row__badge')).toHaveText('1');
  });

  test('AC-23.8c — deleting the last comment leaves "No comments yet." and, once closed, no badge', async ({ page }) => {
    const feed = feedAt(FEED_C_ID, '12:00', { comments: [commentAt(FEED_C_ID, 'only', 'Sam', 'just one', '12:10')] });
    await setupHome(page, { recent: [feed] });
    await rowCommentButton(page).click();
    const thread = commentThread(page);
    await commentDeleteButton(thread, 'Sam').click();
    await confirmDeleteButton(thread).click();
    await expect(thread.getByText('No comments yet.')).toBeVisible();
    await commentCloseButton(thread).click();
    await expect(rowCommentButton(page)).toHaveAccessibleName(/^Add a comment to feed from /);
    await expect(rowCommentButton(page).locator('.row__badge')).toHaveCount(0);
  });

  test('AC-23.8d — a failed delete shows "Couldn\'t delete." inline with Retry/Cancel; Retry succeeds', async ({ page }) => {
    const { log } = await setupHome(page, { commentOpts: { deleteFailFirst: 1 } });
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await commentDeleteButton(commentItems(thread).nth(0), 'Sam').click();
    await confirmDeleteButton(commentItems(thread).nth(0)).click();

    const first = commentItems(thread).nth(0);
    await expect(first.getByText("Couldn't delete.")).toBeVisible();
    await expect(confirmRetryButton(first)).toBeVisible();
    await expect(confirmCancelButton(first)).toBeVisible();
    await expect(commentItems(thread)).toHaveCount(2); // nothing removed yet

    await confirmRetryButton(first).click();
    await expect(commentItems(thread)).toHaveCount(1);
    expect(log.patches).toHaveLength(2);
    expect(log.patches[1].id).toBe('c1');
  });

  test('AC-23.8e — alreadyDeleted (another phone got there first) also removes the comment locally', async ({ page }) => {
    await setupHome(page, { commentOpts: { alreadyDeletedIds: ['c2'] } });
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await commentDeleteButton(commentItems(thread).nth(1), 'Someone').click();
    await confirmDeleteButton(commentItems(thread).nth(1)).click();
    await expect(commentItems(thread)).toHaveCount(1);
    await expect(commentItems(thread).first().locator('.thread__body')).toHaveText('ate half');
    await expect(announcer(page)).toHaveText('Comment deleted.');
  });

  test('AC-23.8f — Escape during a comment\'s delete confirm cancels just the confirm; a second Escape closes the thread', async ({
    page,
  }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await commentDeleteButton(commentItems(thread).nth(0), 'Sam').click();
    await expect(thread.getByText('Delete this comment?')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(thread.getByText('Delete this comment?')).toHaveCount(0);
    await expect(thread).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(commentThread(page)).toHaveCount(0);
  });

  // -----------------------------------------------------------------------------------------
  // AC-23.9 — layout budget, tap targets, accessibility.
  // -----------------------------------------------------------------------------------------

  test('AC-23.9a — 375x553: header through the Log button still fits with no scroll, rows stay 56px tall (no extra line), no horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 553 });
    const recent = [
      feedAt('aaaaaaaa-0000-4000-8000-000000000001', '18:20', {
        loggedBy: 'Sam',
        comments: [
          commentAt('aaaaaaaa-0000-4000-8000-000000000001', 'k1', 'Sam', 'ate half', '18:25'),
          commentAt('aaaaaaaa-0000-4000-8000-000000000001', 'k2', 'Alex', 'he lied', '18:40'),
        ],
      }),
      feedAt('aaaaaaaa-0000-4000-8000-000000000002', '13:00', {
        loggedBy: 'Alexandra',
        comments: Array.from({ length: 12 }, (_, i) => commentAt('aaaaaaaa-0000-4000-8000-000000000002', `n${i}`, 'Sam', `n${i}`, '13:30')),
      }),
      feedAt('aaaaaaaa-0000-4000-8000-000000000003', '05:30', { loggedBy: null, comments: [] }),
    ];
    await setupHome(page, { recent, todayCount: 3 });
    await expect(rowCommentButton(page)).toHaveCount(3);

    expect(await page.evaluate(() => window.scrollY), 'page should not have scrolled on load').toBe(0);
    const mustFit = [headline(page), counterPill(page), recentRows(page).nth(0), recentRows(page).nth(1), recentRows(page).nth(2), logButton(page)];
    for (const locator of mustFit) {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, 'element bottom should be within the 553px viewport').toBeLessThanOrEqual(553);
    }
    // Rows are the unchanged 56px floor (+1px divider on every row but the last): the badge adds
    // no line and no height.
    for (let i = 0; i < 3; i++) {
      const box = await recentRows(page).nth(i).boundingBox();
      expect(box.height, `row ${i} height`).toBeLessThanOrEqual(i < 2 ? 57.5 : 56.5);
      expect(box.height).toBeGreaterThanOrEqual(55.5);
    }
    // No horizontal overflow from three 44px buttons plus the label.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // Each row's label stays on one line and the three buttons stay inside the row.
    for (let i = 0; i < 3; i++) {
      const row = recentRows(page).nth(i);
      const rowBox = await row.boundingBox();
      const lastBtn = await rowDeleteButton(row).boundingBox();
      expect(lastBtn.x + lastBtn.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    }
    await shot(page, { n: 22, screen: 'home', state: 'viewport-375x553', scheme: 'light' });
  });

  test('AC-23.9b — tap targets: Comments and each comment x are at least 44x44; Post/Close at least 44 tall', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 553 });
    await setupHome(page);
    await assertTapTarget(rowCommentButton(rowOf(page, '7:42')), { minW: 44, minH: 44 });
    await rowCommentButton(rowOf(page, '7:42')).click();
    const thread = commentThread(page);
    await assertTapTarget(commentDeleteButton(commentItems(thread).nth(0), 'Sam'), { minW: 44, minH: 44 });
    await assertTapTarget(commentDeleteButton(commentItems(thread).nth(1), 'Someone'), { minW: 44, minH: 44 });
    await assertTapTarget(commentPostButton(thread), { minW: 44, minH: 44 });
    await assertTapTarget(commentCloseButton(thread), { minW: 44, minH: 44 });
    await assertTapTarget(commentInput(thread), { minW: 44, minH: 44 });
  });

  test('AC-23.9c — axe: no serious/critical violations with a thread open (and a comment delete confirm), light + dark', async ({
    page,
  }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(100);
      let res = await scanForSeriousViolations(page);
      expect(res.passes, `thread open, ${scheme}: ${JSON.stringify(summarizeViolations(res.all))}`).toBe(true);
    }
    await commentDeleteButton(commentItems(commentThread(page)).nth(0), 'Sam').click();
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(100);
      const res = await scanForSeriousViolations(page);
      expect(res.passes, `comment delete confirm, ${scheme}: ${JSON.stringify(summarizeViolations(res.all))}`).toBe(true);
    }
  });

  test('AC-23.9d — the comment input has a 3:1+ border against its background in light and dark (same tokens as the edit-time input)', async ({
    page,
  }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '10:00')).click();
    const input = commentInput(commentThread(page));
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(100);
      const [border, bg, parentBg] = await input.evaluate((el) => {
        const cs = getComputedStyle(el);
        return [cs.borderTopColor, cs.backgroundColor, getComputedStyle(el.parentElement).backgroundColor];
      });
      expect(contrast(border, bg), `${scheme}: border vs input fill`).toBeGreaterThanOrEqual(3);
      expect(contrast(border, parentBg), `${scheme}: border vs row background`).toBeGreaterThanOrEqual(3);
    }
  });

  // -----------------------------------------------------------------------------------------
  // Regressions this feature could cause elsewhere.
  // -----------------------------------------------------------------------------------------

  test('AC-23.10a — editing a feed\'s time keeps its comments (the PATCH response is a bare row; the badge must not vanish)', async ({
    page,
  }) => {
    await setupHome(page);
    await rowEditButton(rowOf(page, '7:42')).click();
    const row = page.locator('.row--edit-open');
    await editTimeInput(row).fill('07:50');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    const btn = rowCommentButton(page.locator('.row', { hasText: '7:50' }));
    await expect(btn).toHaveAccessibleName(/, 2 comments$/);
  });

  test('AC-23.10b — a comment posted on one row survives another row\'s delete (local re-render) without a refetch', async ({
    page,
  }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '7:42')).click();
    await commentInput(commentThread(page)).fill('still here');
    await commentPostButton(commentThread(page)).click();
    await expect(commentItems(commentThread(page))).toHaveCount(3);
    await commentCloseButton(commentThread(page)).click();

    // Delete the OTHER row: the list is rebuilt locally from state.
    await rowDeleteButton(rowOf(page, '10:00')).click();
    await confirmDeleteButton(page.locator('.row--confirm')).click();
    await expect(page.locator('.row')).toHaveCount(1);
    await expect(rowCommentButton(page)).toHaveAccessibleName(/, 3 comments$/);
  });

  test('AC-23.10c — a background refresh does not rebuild the list under an open thread', async ({ page }) => {
    await setupHome(page);
    await rowCommentButton(rowOf(page, '10:00')).click();
    await commentInput(commentThread(page)).fill('half-typed');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await page.waitForTimeout(2600);
    await expect(commentThread(page)).toBeVisible();
    await expect(commentInput(commentThread(page))).toHaveValue('half-typed');
  });
});
