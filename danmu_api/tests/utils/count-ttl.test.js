import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Globals } from '../../configs/globals.js';
import { commentFreshMinutes, commentIsFresh, getCommentCache, setCommentCache, getCommentCacheEntry, clearCommentCache } from '../../utils/cache-util.js';
import { writePersistedCommentCache, getCommentCacheStateWithL2, writePersistedFormattedCache, getFormattedCommentCacheWithL2 } from '../../utils/comment-cache-store.js';
import { formatDanmuResponse } from '../../utils/danmu-util.js';

function setup(max = 1440) {
  Globals.init({ LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: String(max), COMMENT_CACHE_MIN_COUNT: '100', LOCAL_CACHE_ENABLED: 'true' });
  Globals.deployPlatform = 'node';
  Globals.localCacheValid = true;
  clearCommentCache();
}

test('各档上下界、精确到期和配置上限', () => {
  setup();
  for (const [n, minutes] of [[0,0],[99,0],[100,10],[499,10],[500,30],[1499,30],[1500,120],[2999,120],[3000,1440],[6000,1440]]) {
    assert.equal(commentFreshMinutes(n), minutes);
    const ts = 10_000;
    assert.equal(commentIsFresh(ts, n, ts + minutes * 60_000 - 1), minutes > 0);
    assert.equal(commentIsFresh(ts, n, ts + minutes * 60_000), false);
  }
  setup(3);
  assert.equal(commentFreshMinutes(6000), 3);
});

test('低于最低条数时不保留，过期时返回兜底快照', async () => {
  setup();
  const small = Array(7).fill({ m: 'a' });
  assert.equal(setCommentCache('small', small), null);
  assert.equal(getCommentCache('small'), null);
  const comments = Array(260).fill({ m: 'b' });
  setCommentCache('test', comments, { timestamp: Date.now() - 11 * 60_000 });
  assert.equal(getCommentCache('test'), null);
  const result = await getCommentCacheStateWithL2('test');
  assert.equal(result.comments, null);
  assert.equal(result.staleComments.length, 260);
});

test('磁盘回填保留采集时间，格式缓存与原始快照一起失效', async t => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'danmu-ttl-'));
  process.chdir(dir);
  t.after(async () => { process.chdir(cwd); await rm(dir, { recursive: true, force: true }); });
  setup();
  const first = Array(562).fill({ m: 'a', p: '1,1,1' });
  const timestamp = Date.now() - 29 * 60_000;
  setCommentCache('ep', first, { timestamp });
  assert(await writePersistedCommentCache('ep', first));
  assert(await writePersistedFormattedCache('ep', 'xml', { type:'xml', data:'first' }));
  Globals.commentCache = new Map();
  const result = await getCommentCacheStateWithL2('ep');
  assert.equal(result.comments.length, 562);
  assert.equal(getCommentCacheEntry('ep').timestamp, timestamp);
  assert.equal((await getFormattedCommentCacheWithL2('ep','xml')).result.data, 'first');
  const res = await formatDanmuResponse({ comments: result.comments, count:562 }, 'json', {cacheKey:'ep'});
  assert.equal(res.headers.get('X-Danmu-Count'),'562');
  const remaining = Number(res.headers.get('X-Danmu-TTL'));
  assert(remaining > 0 && remaining <= 60);
  setCommentCache('ep', Array(1574).fill({ m:'b' }));
  assert.equal(await getFormattedCommentCacheWithL2('ep','xml'), null);
  const expired = Array(260).fill({m:'b'});
  setCommentCache('old', expired, { timestamp: Date.now() - 11 * 60_000 });
  assert(await writePersistedCommentCache('old', expired));
  Globals.commentCache = new Map();
  const stale = await getCommentCacheStateWithL2('old');
  assert.equal(stale.comments, null);
  assert.equal(stale.staleComments.length, 260);
});
