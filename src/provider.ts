import type { VaultProvider, ProviderContext, DownloadFile, ExecuteTaskResult, AddTaskResult, DeleteTaskResult, TaskErrorResult, Page, Response } from '@vault-flow/provider-api';
import { MediaType, FileStatus, DownloadStatus, TaskState } from '@vault-flow/provider-api';
import { TwitterItem, TwitterApiResponse, parseApiResponse, getMediaUrls } from './api';
import { BOOKMARKS_URL, UnbookmarkResult, unbookmarkPage } from './actions';

function sanitizeDirName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.+$/, '')
    .replace(/\s+$/, '')
    .trim() || 'unknown';
}

export class XBookmarksProvider implements VaultProvider {
  constructor() {}

  private async checkLogin(ctx: ProviderContext, page: Page, timeout = 60000): Promise<{ username: string; userId: string }> {
    let username = '', userId = '';
    try {
      await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout });
      const currentUrl = page.url();
      if (currentUrl.includes('/login') || currentUrl.includes('/i/flow/login') || currentUrl.includes('/i/jf/onboarding') || currentUrl.includes('mode=login')) {
        return { username: '', userId: '' };
      }
      for (let i = 0; i < 10; i++) {
        const result = await page.evaluate(() => {
          const btn = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
          if (!btn) return { name: '', id: '' };
          const nameImg = btn.querySelector('img[alt]');
          const name = nameImg?.getAttribute('alt') || '';
          let displayName = name;
          if (!displayName) {
            const avatarDiv = btn.querySelector('div[aria-label]');
            displayName = avatarDiv?.getAttribute('aria-label') || '';
          }
          let handle = '';
          const allSpans = btn.querySelectorAll('span');
          for (const s of allSpans) {
            if (s.textContent?.startsWith('@')) {
              handle = s.textContent.replace(/^@/, '');
              break;
            }
          }
          if (!handle) {
            const handleSpan = btn.querySelector('span[class*="r-16dba41"]');
            handle = handleSpan?.textContent?.replace(/^@/, '') || '';
          }
          return { name: displayName, id: handle };
        });
        if (result.id) { username = result.name || result.id; userId = result.id; break; }
        await new Promise<void>(r => setTimeout(r, 1000));
      }
      if (!userId) {
        const fallback = await page.evaluate(() => {
          const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
          if (profileLink) {
            const href = (profileLink.getAttribute('href') || '').replace(/^\//, '');
            if (href && !href.startsWith('i/')) return href;
          }
          return '';
        });
        if (fallback) { username = fallback; userId = fallback; }
      }
    } catch (err) {
      console.error('[twitter] checkLogin error:', (err as Error).message);
    }
    return { username, userId };
  }

  private msg(locale: string, key: string, fallback: string): string {
    const messages: Record<string, Record<string, string>> = {
      'login_required': { 'zh-CN': '请先登录', 'zh-TW': '請先登入', 'en-US': 'Please log in first' },
      'name_required': { 'zh-CN': '请填写任务名称', 'zh-TW': '請填寫任務名稱', 'en-US': 'Task name is required' },
      'login_failed': { 'zh-CN': 'X 登录检测失败，无法识别用户', 'zh-TW': 'X 登入偵測失敗，無法識別使用者', 'en-US': 'X login check failed - could not detect user' },
      'login_expired': { 'zh-CN': 'X 登录已过期', 'zh-TW': 'X 登入已過期', 'en-US': 'X login expired' },
    };
    const m = messages[key];
    return m ? (m[locale] || m['en-US'] || fallback) : fallback;
  }

  async addTask(ctx: ProviderContext): Promise<AddTaskResult | TaskErrorResult> {
    const taskName = ((ctx.config.taskName as string) || '').trim();
    if (!taskName) {
      return { success: false, message: this.msg(ctx.locale, 'name_required', 'Task name is required') };
    }
    const context = await ctx.getBrowserContext(ctx.taskId);
    const page = await context.newPage();
    try {
      const { username } = await this.checkLogin(ctx, page, 30000);
      if (!username) {
        return { success: false, message: this.msg(ctx.locale, 'login_required', 'Please log in first') };
      }
    } finally {
      await page.close().catch(() => {});
    }
    return { success: true, name: taskName };
  }

  async deleteTask(ctx: ProviderContext, taskId: string): Promise<DeleteTaskResult | TaskErrorResult> {
    return { success: true };
  }

  async onTaskConfigUpdate(_ctx: ProviderContext, _taskId: string): Promise<DeleteTaskResult> {
    return { success: true };
  }

  private async collectItems(page: Page, maxItems = 100, timeout = 60000): Promise<TwitterItem[]> {
    const allItems: TwitterItem[] = [];
    const seenIds = new Set<string>();

    const responseHandler = async (res: Response) => {
      const url = res.url();
      if (!url.includes('Bookmarks')) return;
      try {
        const text = await res.text();
        let parsed: TwitterApiResponse | null = null;
        try { parsed = JSON.parse(text); } catch (_e) {
          const match = text.match(/=\s*({.+})\s*;?\s*$/s);
          if (match) { try { parsed = JSON.parse(match[1]); } catch (_e2) { /* */ } }
        }
        if (!parsed?.data?.bookmark_timeline_v2?.timeline?.instructions?.length) return;
        for (const item of parseApiResponse(parsed)) {
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            allItems.push(item);
          }
        }
      } catch (_e) { /* */ }
    };

    page.on('response', responseHandler);
    try {
      await page.goto(BOOKMARKS_URL, { waitUntil: 'domcontentloaded', timeout });
      // Wait for initial items
      for (let i = 0; i < 15 && allItems.length === 0; i++) {
        await new Promise<void>(r => setTimeout(r, 1000));
      }
      // Scroll to load more
      while (allItems.length < maxItems) {
        const prevCount = allItems.length;
        await page.evaluate(() => window.scrollBy(0, window.innerHeight * 3));
        await new Promise<void>(r => setTimeout(r, 2000));
        // Wait for network activity
        for (let i = 0; i < 5 && allItems.length === prevCount; i++) {
          await new Promise<void>(r => setTimeout(r, 1000));
        }
        if (allItems.length === prevCount) break; // No new items loaded
      }
      console.log(`[twitter] collectItems: ${allItems.length} items collected`);
      return allItems.slice(0, maxItems);
    } finally {
      page.off('response', responseHandler);
    }
  }

  async executeTask(ctx: ProviderContext): Promise<ExecuteTaskResult> {
    const startTime = Date.now();
    console.log(`[twitter] executeTask: ${ctx.taskId}`);

    let page: Page | null = null;

    try {
      const context = await ctx.getBrowserContext(ctx.taskId);
      const cookieStr = (await context.cookies()).map(c => `${c.name}=${c.value}`).join('; ');
      page = await context.newPage();

      const { username } = await this.checkLogin(ctx, page);
      if (!username) {
        ctx.addLog('warn', 'X login expired - checkLogin returned empty username');
        return { state: TaskState.LoginExpired, message: this.msg(ctx.locale, 'login_expired', 'X login expired'), downloaded: 0, failed: 0, total: 0, duration: Date.now() - startTime };
      }
      ctx.addLog('info', `X login OK: ${username}`);

      const handleUnbookmark = async (item: TwitterItem) => {
        const actionPage = await context.newPage();
        let result: UnbookmarkResult = { ok: false, reason: 'unknown' };
        try {
          result = await unbookmarkPage(actionPage, item.detailUrl);
        } catch (err) {
          result = { ok: false, reason: 'exception', detail: (err as Error).message };
        } finally {
          await actionPage.close().catch(() => {});
        }
        if (!result.ok) {
          const detailInfo = result.detail ? ` | detail: ${result.detail}` : '';
          ctx.addLog('warn', `Unbookmark failed: ${item.id} (${item.authorId}) | reason: ${result.reason}${detailInfo}`);
        }
      };

      // Phase 1: Collect items
      const items = await this.collectItems(page);
      await page.close().catch(() => {});
      page = null;
      ctx.addLog('info', `Collected ${items.length} items`);

      // Phase 2: Download all items
      ctx.emitTaskProgress(0, items.length);
      let downloaded = 0, failed = 0;
      for (let i = 0; i < items.length; i++) {
        ctx.emitTaskProgress(i, items.length);
        const item = items[i];
        if (ctx.hasSuccessfulDownloadRecord(item.id)) {
          if (item.bookmarked) await handleUnbookmark(item);
          continue;
        }
        const mediaUrls = getMediaUrls(item);
        if (mediaUrls.length === 0) {
          ctx.addLog('info', `No media: ${item.id} (${item.authorId})`);
          ctx.addDownloadRecord({
            id: item.id, author: item.author, authorId: item.authorId, desc: item.desc,
            state: DownloadStatus.Success, stateMessage: 'status.no_media',
            files: [{ type: MediaType.Text, filename: 'status.no_media', url: '', fileSize: 0, fileExpectedSize: 0, fileStatus: FileStatus.Success }],
            dataJson: { detailUrl: item.detailUrl, raw: item.raw }
          });
          if (item.bookmarked) await handleUnbookmark(item);
          continue;
        }
        try {
          const files: DownloadFile[] = [];
          const downloadPathTemplate = (ctx.config.downloadPath as string) || '{type}/{task}/{author_id}_{author}';
          const vars: Record<string, string> = {
            type: 'x', task: sanitizeDirName(ctx.config.taskName as string || 'default'),
            author: sanitizeDirName(item.author || 'unknown'), author_id: item.authorId || 'unknown'
          };
          const userDir = ctx.path.join(ctx.downloadDir, downloadPathTemplate.replace(/\{(\w+)\}/g, (_, k) => vars[k] || k));
          if (!ctx.fs.existsSync(userDir)) ctx.fs.mkdirSync(userDir, { recursive: true });
          for (const dl of mediaUrls) {
            files.push({ type: dl.type, filename: dl.filename, url: dl.urls[0] || '', fileSize: 0, fileExpectedSize: 0, fileStatus: FileStatus.Downloading });
          }
          ctx.addDownloadRecord({
            id: item.id, author: item.author, authorId: item.authorId, desc: item.desc,
            state: DownloadStatus.Downloading, stateMessage: '',
            files, dataJson: { detailUrl: item.detailUrl, raw: item.raw }
          });
          await Promise.all(mediaUrls.map(async (dl, fi) => {
            const dest = ctx.path.join(userDir, dl.filename);
            for (const url of dl.urls) {
              try {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 30000);
                const resp = await fetch(url, {
                  headers: { 'Cookie': cookieStr, 'Referer': 'https://x.com/' },
                  signal: controller.signal,
                });
                clearTimeout(timeout);
                if (!resp.ok) {
                  ctx.addLog('warn', `HTTP ${resp.status} for ${dl.filename}: ${url.slice(0, 80)}`);
                  continue;
                }
                if (!resp.body) throw new Error('empty response body');
                // Stream to disk chunk by chunk — buffering whole media files
                // in memory OOM-killed the host process on small machines.
                ctx.fs.writeFileSync(dest, new Uint8Array(0));
                const reader = resp.body.getReader();
                let received = 0;
                for (; ;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value && value.length) {
                    ctx.fs.appendFileSync(dest, value);
                    received += value.length;
                  }
                }
                files[fi].fileSize = received;
                files[fi].fileExpectedSize = Number(resp.headers.get('content-length')) || received;
                files[fi].url = url;
                files[fi].fileStatus = FileStatus.Success;
                ctx.updateDownloadRecord(item.id, { files });
                return;
              } catch (e) {
                ctx.addLog('warn', `Download error for ${dl.filename}: ${(e as Error).message?.slice(0, 80)}`);
                continue;
              }
            }
            // Drop the partial file of a failed attempt.
            ctx.fs.writeFileSync(dest, new Uint8Array(0));
            files[fi].fileStatus = FileStatus.Failed;
            ctx.updateDownloadRecord(item.id, { files });
          }));
          const allSuccess = files.length > 0 && files.every(f => f.fileStatus === FileStatus.Success);
          if (allSuccess) {
            ctx.updateDownloadRecord(item.id, { state: DownloadStatus.Success, stateMessage: '', files });
            ctx.addLog('info', `Downloaded: ${item.author} (${item.authorId})/${item.id} | ${files.length} files`);
            downloaded++;
            if (item.bookmarked) await handleUnbookmark(item);
          } else {
            const failedFiles = files.filter(f => f.fileStatus !== FileStatus.Success).map(f => `${f.filename}(${f.fileStatus})`).join(', ');
            ctx.updateDownloadRecord(item.id, { state: DownloadStatus.Failed, stateMessage: `partial: ${failedFiles}`, files });
            ctx.addLog('warn', `Partial download failed: ${item.id} (${item.authorId}) | failed files: ${failedFiles}`);
            failed++;
          }
        } catch (err) {
          ctx.addLog('error', `Download error: ${item.id} - ${(err as Error).message}`);
          ctx.addDownloadRecord({
            id: item.id, author: item.author, authorId: item.authorId, desc: item.desc,
            state: DownloadStatus.Failed, stateMessage: (err as Error).message.slice(0, 50),
            files: [], dataJson: { detailUrl: item.detailUrl, raw: item.raw }
          });
          failed++;
        }
        ctx.emitTaskProgress(i + 1, items.length);
      }

      return {
        state: TaskState.Success,
        message: 'ok',
        downloaded, failed,
        total: downloaded + failed,
        duration: Date.now() - startTime
      };
    } catch (err) {
      ctx.addLog('error', `X task error: ${(err as Error).message}`);
      return { state: TaskState.Error, message: (err as Error).message, downloaded: 0, failed: 0, total: 0, duration: Date.now() - startTime };
    } finally {
      if (page) await page.close().catch(() => {});
    }
  }
}
