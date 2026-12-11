import { APP_FAVICON_DATA_URL } from './icon.ts';

/** 轻量单页中文 Web UI：零外部 CDN、原生 `<dialog>`、实时 SSE 日志与单步重跑。 */
export function renderAppHtml(csrfToken: string): string {
  const safeToken = csrfToken.replace(/[^a-fA-F0-9]/g, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="td-csrf" content="${safeToken}" />
  <title>教学设计助手</title>
  <link rel="icon" type="image/svg+xml" href="${APP_FAVICON_DATA_URL}" />
  <style>
    :root {
      --bg: #f5f7fa;
      --card: #ffffff;
      --border: #dfe4ec;
      --text: #1b2430;
      --muted: #5c6776;
      --primary: #1f4e79;
      --primary-hover: #173b5c;
      --ok: #1b6e41;
      --ok-bg: #eaf6ef;
      --warn: #8a5300;
      --warn-bg: #fff6e5;
      --err: #a61d24;
      --err-bg: #fef1f1;
      --radius: 10px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.5;
    }
    header {
      background: var(--card);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand h1 { margin: 0; font-size: 18px; font-weight: 700; color: var(--primary); }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
    }
    .badge-ok { background: var(--ok-bg); color: var(--ok); }
    .badge-warn { background: var(--warn-bg); color: var(--warn); }
    .badge-neutral { background: #eef1f6; color: var(--muted); }
    .header-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .layout {
      max-width: 1180px;
      margin: 18px auto;
      padding: 0 16px;
      display: grid;
      grid-template-columns: 300px 1fr;
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 860px) { .layout { grid-template-columns: 1fr; } }
    .panel {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .panel-title {
      margin: 0 0 12px;
      font-size: 15px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .lesson-list { display: flex; flex-direction: column; gap: 8px; max-height: 70vh; overflow-y: auto; }
    .lesson-item {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      cursor: pointer;
      background: #fff;
      text-align: left;
      width: 100%;
      transition: border-color .15s, background-color .15s;
    }
    .lesson-item:hover { border-color: var(--primary); background: #f8fbff; }
    .lesson-item.active { border-color: var(--primary); background: #eef5fc; }
    .lesson-name { font-weight: 700; font-size: 14px; color: var(--text); margin-bottom: 3px; }
    .lesson-meta { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
    .lesson-tags { display: flex; gap: 6px; flex-wrap: wrap; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
    @media (max-width: 640px) { .grid-2, .grid-3 { grid-template-columns: 1fr; } }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; color: var(--text); }
    .hint { font-size: 12px; color: var(--muted); margin-top: 3px; }
    input, select, textarea {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #cbd3df;
      border-radius: 7px;
      font: inherit;
      color: var(--text);
      background: #fff;
    }
    textarea { min-height: 92px; resize: vertical; }
    input:focus, select:focus, textarea:focus { outline: 2px solid #9dc1e6; border-color: var(--primary); }
    .field { margin-bottom: 12px; }
    button {
      font: inherit;
      font-weight: 600;
      border-radius: 7px;
      padding: 8px 14px;
      cursor: pointer;
      border: 1px solid transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary { background: var(--primary); color: #fff; }
    .btn-primary:hover:not(:disabled) { background: var(--primary-hover); }
    .btn-secondary { background: #fff; color: var(--text); border-color: var(--border); }
    .btn-secondary:hover:not(:disabled) { background: #f3f6fa; }
    .btn-danger { background: #fff; color: var(--err); border-color: #f2b8bc; }
    .btn-danger:hover:not(:disabled) { background: var(--err-bg); }
    .btn-sm { padding: 5px 10px; font-size: 12px; }
    .actions-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .checkbox-inline {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 500;
      font-size: 13px;
      cursor: pointer;
      margin: 0;
    }
    .checkbox-inline input { width: auto; }
    details.secondary-actions { margin-top: 10px; }
    details.secondary-actions summary {
      cursor: pointer;
      font-size: 13px;
      color: var(--muted);
      user-select: none;
    }
    .secondary-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
    .banner {
      border-radius: 8px;
      padding: 12px 14px;
      margin-top: 14px;
      border: 1px solid transparent;
    }
    .banner-ok { background: var(--ok-bg); border-color: #b7e1c9; }
    .banner-warn { background: var(--warn-bg); border-color: #f2d39c; }
    .banner-err { background: var(--err-bg); border-color: #f5c2c5; color: var(--err); }
    .banner-title { font-weight: 700; margin-bottom: 6px; color: var(--text); }
    .banner-err .banner-title { color: var(--err); }
    .banner-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
    pre.log-box {
      margin: 10px 0 0;
      padding: 10px 12px;
      background: #f8fafc;
      border: 1px solid var(--border);
      border-radius: 7px;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      max-height: 220px;
      overflow-y: auto;
      color: #273244;
    }
    dialog {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 0;
      width: min(560px, 94vw);
      box-shadow: 0 18px 48px rgba(15, 23, 42, 0.18);
    }
    dialog::backdrop { background: rgba(15, 23, 42, 0.45); }
    .dlg-head {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .dlg-head h2 { margin: 0; font-size: 16px; }
    .dlg-body { padding: 16px 18px; max-height: 75vh; overflow-y: auto; }
    .dlg-foot {
      padding: 12px 18px;
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      flex-wrap: wrap;
    }
    .section-sep { border: 0; border-top: 1px solid var(--border); margin: 16px 0; }
    .danger-zone {
      background: #fff8f8;
      border: 1px solid #f4d0d2;
      border-radius: 8px;
      padding: 12px;
      margin-top: 12px;
    }
    .empty-state { color: var(--muted); font-size: 13px; padding: 12px 0; }
    .file-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="${APP_FAVICON_DATA_URL}" alt="" width="26" height="26" style="border-radius:6px;display:block;" />
      <h1>教学设计助手</h1>
      <span id="apiStatusBadge" class="badge badge-warn">未配置 API</span>
      <span id="workspaceBadge" class="badge badge-neutral"></span>
    </div>
    <div class="header-actions">
      <button type="button" id="openWorkspaceBtn" class="btn-secondary btn-sm">打开保存目录</button>
      <button type="button" id="openSettingsBtn" class="btn-secondary btn-sm">API 与目录设置</button>
      <button type="button" id="shutdownBtn" class="btn-secondary btn-sm">退出服务</button>
    </div>
  </header>

  <main class="layout">
    <aside class="panel">
      <div class="panel-title">
        <span>我的课题</span>
        <button type="button" id="newLessonBtn" class="btn-secondary btn-sm">新建课题</button>
      </div>
      <div id="lessonList" class="lesson-list">
        <div class="empty-state">正在读取保存目录...</div>
      </div>
    </aside>

    <section class="panel">
      <div class="panel-title">
        <span id="formHeading">新建教学设计</span>
        <button type="button" id="openLessonDirBtn" class="btn-secondary btn-sm hidden">打开本课文件夹</button>
      </div>

      <form id="lessonForm">
        <div class="grid-2">
          <div class="field">
            <label for="titleInput">课题名称 *</label>
            <input id="titleInput" required placeholder="例如：浮力" />
          </div>
          <div class="field">
            <label for="methodSelect">教学方法</label>
            <select id="methodSelect"></select>
            <div id="methodDesc" class="hint"></div>
          </div>
        </div>

        <div class="grid-3">
          <div class="field">
            <label for="stageInput">学段 *</label>
            <input id="stageInput" required value="初中" placeholder="小学 / 初中 / 高中" />
          </div>
          <div class="field">
            <label for="gradeInput">年级 *</label>
            <input id="gradeInput" required value="八年级" placeholder="例如：八年级" />
          </div>
          <div class="field">
            <label for="subjectInput">学科 *</label>
            <input id="subjectInput" required value="物理" placeholder="例如：物理" />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="durationInput">课时（分钟）*</label>
            <input id="durationInput" type="number" min="1" max="300" required value="45" />
          </div>
          <div class="field">
            <label for="textbookInput">教材版本（选填）</label>
            <input id="textbookInput" placeholder="例如：人教版八年级下册" />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="learnersInput">学情备注（选填）</label>
            <input id="learnersInput" placeholder="例如：已学过二力平衡与液体压强" />
          </div>
          <div class="field">
            <label for="requirementsInput">教学要求（选填）</label>
            <input id="requirementsInput" placeholder="例如：安排一个学生分组实验" />
          </div>
        </div>

        <div class="field">
          <label for="pastedMaterialInput">教材原文 / 参考资料（选填，可直接粘贴）</label>
          <textarea id="pastedMaterialInput" placeholder="在此粘贴课文内容、知识点或教学参考文字（仅作数据参考）"></textarea>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="materialFilesInput">导入文本资料（.txt / .md）</label>
            <input id="materialFilesInput" type="file" accept=".txt,.md,text/plain,text/markdown" multiple />
            <div id="materialFilesChips" class="file-chips"></div>
          </div>
          <div class="field">
            <label for="imageFilesInput">附加插图（PNG / JPG / SVG）</label>
            <input id="imageFilesInput" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*" multiple />
            <div id="imageFilesChips" class="file-chips"></div>
          </div>
        </div>

        <div class="actions-bar">
          <button type="submit" id="runAllBtn" class="btn-primary">一键生成教案与 PPT</button>
          <label class="checkbox-inline">
            <input type="checkbox" id="noImagesCheck" />
            <span>跳过配图（快速预览）</span>
          </label>
        </div>

        <details class="secondary-actions">
          <summary>高级与单步重跑（改过本课文件后可用）</summary>
          <div class="secondary-row">
            <button type="button" class="btn-secondary btn-sm" data-action="docx">仅重新导出 Word</button>
            <button type="button" class="btn-secondary btn-sm" data-action="deck-force">按教案重新生成 PPT</button>
            <button type="button" class="btn-secondary btn-sm" data-action="pptx">仅重新导出 PPT</button>
            <button type="button" class="btn-secondary btn-sm" data-action="all-force">强制全部重新生成</button>
          </div>
        </details>
      </form>

      <div id="statusArea" class="hidden">
        <div id="resultBanner" class="banner banner-ok hidden">
          <div id="resultTitle" class="banner-title">处理完成</div>
          <div id="resultSteps"></div>
          <div id="resultActions" class="banner-actions"></div>
        </div>

        <div id="conflictBanner" class="banner banner-warn hidden">
          <div class="banner-title">检测到你同时改过课题内容和已生成文件</div>
          <div id="conflictMessage"></div>
          <div id="conflictActions" class="banner-actions"></div>
        </div>

        <div id="errorBanner" class="banner banner-err hidden">
          <div class="banner-title">生成遇到问题</div>
          <div id="errorMessage"></div>
          <div id="errorActions" class="banner-actions"></div>
        </div>

        <pre id="logBox" class="log-box" aria-live="polite"></pre>
      </div>
    </section>
  </main>

  <dialog id="settingsDialog">
    <div class="dlg-head">
      <h2>API 与保存目录设置</h2>
      <button type="button" id="closeSettingsBtn" class="btn-secondary btn-sm">关闭</button>
    </div>
    <div class="dlg-body">
      <div class="field">
        <label for="llmBaseUrl">模型服务地址（OpenAI 兼容接口 Base URL）</label>
        <input id="llmBaseUrl" placeholder="https://api.example.com/v1" />
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="llmModel">模型名称</label>
          <input id="llmModel" placeholder="例如：gpt-4o / deepseek-chat" />
        </div>
        <div class="field">
          <label for="llmKey">API 密钥（仅保存在本机 0600 权限文件中）</label>
          <input id="llmKey" type="password" autocomplete="off" placeholder="留空则保持已保存密钥不变" />
          <div id="llmKeyHint" class="hint"></div>
        </div>
      </div>
      <div class="field" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="button" id="testApiBtn" class="btn-secondary btn-sm">测试连接</button>
        <span id="testApiResult" class="hint" style="margin:0;"></span>
      </div>

      <hr class="section-sep" />

      <label class="checkbox-inline" style="margin-bottom:10px;">
        <input type="checkbox" id="imageEnabledCheck" />
        <span>启用 AI 生图（未启用时仍可自动渲染科学矢量示意图与本机插图）</span>
      </label>
      <div id="imageConfigFields" class="hidden">
        <div class="field">
          <label for="imageBaseUrl">生图接口地址（可选，默认兼容 OpenAI）</label>
          <input id="imageBaseUrl" placeholder="https://api.openai.com/v1" />
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="imageModel">生图模型</label>
            <input id="imageModel" placeholder="gpt-image-1" />
          </div>
          <div class="field">
            <label for="imageKey">生图 API 密钥</label>
            <input id="imageKey" type="password" autocomplete="off" placeholder="留空保持不变" />
            <div id="imageKeyHint" class="hint"></div>
          </div>
        </div>
      </div>

      <hr class="section-sep" />

      <div class="field">
        <label for="workspaceDirInput">教案与 PPT 默认保存目录</label>
        <div style="display:flex;gap:8px;">
          <input id="workspaceDirInput" readonly />
          <button type="button" id="pickFolderBtn" class="btn-secondary btn-sm" style="white-space:nowrap;">选择文件夹</button>
        </div>
      </div>

      <div class="danger-zone">
        <div style="font-weight:700;margin-bottom:6px;color:var(--err);">清理与卸载</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" id="clearKeysBtn" class="btn-danger btn-sm">清除已保存密钥</button>
          <button type="button" id="openUninstallBtn" class="btn-danger btn-sm">卸载教学设计助手</button>
        </div>
      </div>
    </div>
    <div class="dlg-foot">
      <button type="button" id="cancelSettingsBtn" class="btn-secondary">取消</button>
      <button type="button" id="saveSettingsBtn" class="btn-primary">保存设置</button>
    </div>
  </dialog>

  <dialog id="uninstallDialog">
    <div class="dlg-head">
      <h2>确认卸载教学设计助手</h2>
      <button type="button" id="closeUninstallBtn" class="btn-secondary btn-sm">取消</button>
    </div>
    <div class="dlg-body">
      <p>卸载将清理本软件的配置文件与已保存的 API 密钥，停止后台服务，并将应用程序移至废纸篓。</p>
      <label class="checkbox-inline" style="margin:10px 0;">
        <input type="checkbox" id="keepWorkspaceCheck" checked />
        <span>保留我已生成的教案与 PPT 文件夹（推荐）</span>
      </label>
      <div id="uninstallStatus" class="hint"></div>
    </div>
    <div class="dlg-foot">
      <button type="button" id="cancelUninstallBtn" class="btn-secondary">再想想</button>
      <button type="button" id="confirmUninstallBtn" class="btn-danger">确认彻底卸载</button>
    </div>
  </dialog>

  <script type="module">
    const csrf = document.querySelector('meta[name="td-csrf"]')?.content || '';
    let currentConfig = null;
    let currentMethods = [];
    let currentSlug = '';
    let currentDir = '';
    let pendingMaterials = [];
    let pendingImages = [];
    let activeJobSource = null;

    const $ = (id) => document.getElementById(id);

    async function api(path, options = {}) {
      const headers = new Headers(options.headers || {});
      if (options.method && options.method !== 'GET' && options.method !== 'HEAD') {
        headers.set('X-TD-Token', csrf);
      }
      if (options.body && typeof options.body === 'string' && !headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
      const res = await fetch(path, { ...options, headers });
      const data = await res.json().catch(() => ({ ok: false, error: '服务返回格式异常' }));
      return { status: res.status, data };
    }

    function setBusy(busy) {
      $('runAllBtn').disabled = busy;
      for (const btn of document.querySelectorAll('[data-action]')) {
        btn.disabled = busy;
      }
    }

    function showBanner(which) {
      $('statusArea').classList.remove('hidden');
      $('resultBanner').classList.toggle('hidden', which !== 'ok');
      $('conflictBanner').classList.toggle('hidden', which !== 'conflict');
      $('errorBanner').classList.toggle('hidden', which !== 'err');
    }

    function appendLog(line) {
      const box = $('logBox');
      box.textContent += (box.textContent ? '\\n' : '') + line;
      box.scrollTop = box.scrollHeight;
    }

    async function openTarget(targetPath) {
      await api('/api/open', {
        method: 'POST',
        body: JSON.stringify({ path: targetPath }),
      });
    }

    function renderConfigBadge() {
      if (!currentConfig) return;
      const badge = $('apiStatusBadge');
      const ready = Boolean(currentConfig.llm.baseURL && currentConfig.llm.hasApiKey && currentConfig.llm.model);
      badge.textContent = ready ? 'API 已配置：' + currentConfig.llm.model : '未配置 API（点击右侧设置）';
      badge.className = 'badge ' + (ready ? 'badge-ok' : 'badge-warn');
      $('workspaceBadge').textContent = '目录：' + currentConfig.workspaceDir;
    }

    async function loadMethods() {
      const { data } = await api('/api/methods');
      currentMethods = data.methods || [];
      const select = $('methodSelect');
      select.textContent = '';
      for (const m of currentMethods) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.title + '（' + m.id + '）';
        select.appendChild(opt);
      }
      updateMethodDesc();
    }

    function updateMethodDesc() {
      const m = currentMethods.find((x) => x.id === $('methodSelect').value);
      $('methodDesc').textContent = m ? m.description : '';
    }

    async function loadConfig() {
      const { data } = await api('/api/config');
      if (data.ok) {
        currentConfig = data.config;
        renderConfigBadge();
      }
    }

    function selectLesson(item) {
      currentSlug = item.slug;
      currentDir = item.dir;
      $('formHeading').textContent = '编辑课题：' + item.title;
      $('titleInput').value = item.title;
      $('stageInput').value = item.stage;
      $('gradeInput').value = item.grade;
      $('subjectInput').value = item.subject;
      $('durationInput').value = String(item.durationMinutes);
      $('methodSelect').value = item.method || 'core-literacy';
      updateMethodDesc();
      $('textbookInput').value = item.textbook || '';
      $('learnersInput').value = item.learners || '';
      $('requirementsInput').value = item.requirements || '';
      $('pastedMaterialInput').value = item.materialText || '';
      pendingMaterials = [];
      pendingImages = [];
      renderFileChips(item.materialFiles || []);
      $('openLessonDirBtn').classList.remove('hidden');
      highlightSelectedLesson();
    }

    function resetNewLesson() {
      currentSlug = '';
      currentDir = '';
      $('formHeading').textContent = '新建教学设计';
      $('titleInput').value = '';
      $('textbookInput').value = '';
      $('learnersInput').value = '';
      $('requirementsInput').value = '';
      $('pastedMaterialInput').value = '';
      $('materialFilesInput').value = '';
      $('imageFilesInput').value = '';
      pendingMaterials = [];
      pendingImages = [];
      renderFileChips([]);
      $('openLessonDirBtn').classList.add('hidden');
      highlightSelectedLesson();
    }

    function renderFileChips(existingFiles) {
      const matBox = $('materialFilesChips');
      matBox.textContent = '';
      const names = [...existingFiles, ...pendingMaterials.map((f) => f.name)];
      for (const name of names) {
        const span = document.createElement('span');
        span.className = 'badge badge-neutral';
        span.textContent = name;
        matBox.appendChild(span);
      }
      const imgBox = $('imageFilesChips');
      imgBox.textContent = '';
      for (const img of pendingImages) {
        const span = document.createElement('span');
        span.className = 'badge badge-neutral';
        span.textContent = img.name;
        imgBox.appendChild(span);
      }
    }

    function highlightSelectedLesson() {
      for (const el of document.querySelectorAll('.lesson-item')) {
        el.classList.toggle('active', el.dataset.slug === currentSlug);
      }
    }

    async function loadLessons() {
      const { data } = await api('/api/lessons');
      const list = $('lessonList');
      list.textContent = '';
      if (!data.ok || !data.lessons || data.lessons.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = '当前目录下还没有课题，填写右侧表单即可开始生成。';
        list.appendChild(empty);
        return;
      }
      for (const item of data.lessons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lesson-item';
        btn.dataset.slug = item.slug;

        const nameDiv = document.createElement('div');
        nameDiv.className = 'lesson-name';
        nameDiv.textContent = item.title;

        const metaDiv = document.createElement('div');
        metaDiv.className = 'lesson-meta';
        metaDiv.textContent = item.stage + ' · ' + item.grade + ' · ' + item.subject + ' · ' + item.durationMinutes + '分钟';

        const tagsDiv = document.createElement('div');
        tagsDiv.className = 'lesson-tags';
        if (item.hasDocx) {
          const b = document.createElement('span');
          b.className = 'badge badge-ok';
          b.textContent = 'Word';
          tagsDiv.appendChild(b);
        }
        if (item.hasPptx) {
          const b = document.createElement('span');
          b.className = 'badge badge-ok';
          b.textContent = 'PPT';
          tagsDiv.appendChild(b);
        }
        if (!item.hasDocx && !item.hasPptx) {
          const b = document.createElement('span');
          b.className = 'badge badge-neutral';
          b.textContent = '草稿';
          tagsDiv.appendChild(b);
        }

        btn.appendChild(nameDiv);
        btn.appendChild(metaDiv);
        btn.appendChild(tagsDiv);
        btn.onclick = () => selectLesson(item);
        list.appendChild(btn);
      }
      highlightSelectedLesson();
    }

    async function saveLessonFromForm() {
      const payload = {
        ...(currentSlug ? { slug: currentSlug } : {}),
        title: $('titleInput').value.trim(),
        stage: $('stageInput').value.trim(),
        grade: $('gradeInput').value.trim(),
        subject: $('subjectInput').value.trim(),
        durationMinutes: Number($('durationInput').value) || 45,
        method: $('methodSelect').value || 'core-literacy',
        textbook: $('textbookInput').value.trim(),
        learners: $('learnersInput').value.trim(),
        requirements: $('requirementsInput').value.trim(),
        pastedMaterial: $('pastedMaterialInput').value,
        uploadedMaterials: pendingMaterials,
        uploadedImages: pendingImages,
      };
      const { status, data } = await api('/api/lessons/save', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!data.ok) {
        throw new Error(data.error || ('保存课题失败（' + status + '）'));
      }
      currentSlug = data.lesson.slug;
      currentDir = data.lesson.dir;
      pendingMaterials = [];
      pendingImages = [];
      $('openLessonDirBtn').classList.remove('hidden');
      return data.lesson;
    }

    async function runAction(action) {
      if (activeJobSource) {
        activeJobSource.close();
        activeJobSource = null;
      }
      setBusy(true);
      $('logBox').textContent = '';
      showBanner('none');
      try {
        const saved = await saveLessonFromForm();
        appendLog('已保存课题输入：' + saved.lessonPath);
        const { data } = await api('/api/jobs/run', {
          method: 'POST',
          body: JSON.stringify({
            slug: saved.slug,
            action,
            noImages: $('noImagesCheck').checked,
          }),
        });
        if (!data.ok) {
          throw new Error(data.error || '无法启动任务');
        }
        await watchJob(data.jobId);
      } catch (err) {
        showBanner('err');
        $('errorMessage').textContent = err instanceof Error ? err.message : String(err);
        $('errorActions').textContent = '';
      } finally {
        setBusy(false);
        await loadLessons();
      }
    }

    function renderJobDone(res) {
      if (res.ok) {
        showBanner('ok');
        $('resultTitle').textContent = '已完成';
        const stepsEl = $('resultSteps');
        stepsEl.textContent = '';
        for (const s of res.steps || []) {
          const line = document.createElement('div');
          line.textContent = '• ' + s;
          stepsEl.appendChild(line);
        }
        const actionsEl = $('resultActions');
        actionsEl.textContent = '';
        if (res.files?.docx) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-primary btn-sm';
          b.textContent = '打开 Word 教案 (.docx)';
          b.onclick = () => openTarget(res.files.docx);
          actionsEl.appendChild(b);
        }
        if (res.files?.pptx) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-primary btn-sm';
          b.textContent = '打开配套 PPT (.pptx)';
          b.onclick = () => openTarget(res.files.pptx);
          actionsEl.appendChild(b);
        }
        if (res.outDir) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-secondary btn-sm';
          b.textContent = '打开所在文件夹';
          b.onclick = () => openTarget(res.outDir);
          actionsEl.appendChild(b);
        }
      } else if (
        res.errorCode === 'deck-conflict' ||
        res.errorCode === 'lesson-conflict' ||
        res.errorCode === 'missing-deck-record'
      ) {
        showBanner('conflict');
        $('conflictMessage').textContent =
          res.errorCode === 'lesson-conflict'
            ? '你修改了课题信息，同时也修改过之前生成的教案。为避免覆盖你的修改，已暂停操作。请选择下一步：'
            : '你修改过教案或课题，同时也手动改过 PPT 页计划。为避免覆盖你对 PPT 的调整，已暂停操作。请选择下一步：';
        const act = $('conflictActions');
        act.textContent = '';
        const btnKeepPpt = document.createElement('button');
        btnKeepPpt.type = 'button';
        btnKeepPpt.className = 'btn-secondary btn-sm';
        btnKeepPpt.textContent = '保留手改的 PPT，仅重新导出';
        btnKeepPpt.onclick = () => runAction('pptx');
        act.appendChild(btnKeepPpt);

        if (res.errorCode !== 'lesson-conflict') {
          const btnRegenDeck = document.createElement('button');
          btnRegenDeck.type = 'button';
          btnRegenDeck.className = 'btn-primary btn-sm';
          btnRegenDeck.textContent = '按当前教案重新生成 PPT';
          btnRegenDeck.onclick = () => runAction('deck-force');
          act.appendChild(btnRegenDeck);
        }

        const btnForce = document.createElement('button');
        btnForce.type = 'button';
        btnForce.className = 'btn-danger btn-sm';
        btnForce.textContent = '忽略冲突，全部重新生成';
        btnForce.onclick = () => runAction('all-force');
        act.appendChild(btnForce);
      } else {
        showBanner('err');
        $('errorMessage').textContent = res.error || '生成失败';
        const errAct = $('errorActions');
        errAct.textContent = '';
        if ((res.error || '').includes('配置') || (res.error || '').includes('密钥') || (res.error || '').includes('API')) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-secondary btn-sm';
          b.textContent = '检查 API 设置';
          b.onclick = openSettingsModal;
          errAct.appendChild(b);
        }
      }
    }

    function watchJob(jobId) {
      return new Promise((resolveJob) => {
        let lastEventId = -1;
        let settled = false;
        let retries = 0;

        function finish(res) {
          if (settled) return;
          settled = true;
          renderJobDone(res);
          resolveJob();
        }

        function failConnection() {
          if (settled) return;
          settled = true;
          showBanner('err');
          $('errorMessage').textContent =
            '与本地服务的实时日志连接已中断，任务可能仍在后台执行或已完成，请刷新页面或打开本课文件夹查看。';
          $('errorActions').textContent = '';
          resolveJob();
        }

        function openStream() {
          if (settled) return;
          const query = lastEventId >= 0 ? '?after=' + encodeURIComponent(String(lastEventId)) : '';
          const es = new EventSource('/api/jobs/' + encodeURIComponent(jobId) + '/events' + query);
          activeJobSource = es;

          es.addEventListener('log', (ev) => {
            retries = 0;
            const evId = Number(ev.lastEventId);
            if (Number.isInteger(evId) && evId > lastEventId) {
              lastEventId = evId;
            }
            const msg = JSON.parse(ev.data);
            appendLog(msg.message);
          });

          es.addEventListener('done', (ev) => {
            const evId = Number(ev.lastEventId);
            if (Number.isInteger(evId) && evId > lastEventId) {
              lastEventId = evId;
            }
            const res = JSON.parse(ev.data);
            es.close();
            if (activeJobSource === es) activeJobSource = null;
            finish(res);
          });

          es.onerror = async () => {
            es.close();
            if (activeJobSource === es) activeJobSource = null;
            if (settled) return;
            try {
              const { status, data } = await api('/api/jobs/' + encodeURIComponent(jobId));
              if (status === 200 && data.ok) {
                if (data.done) {
                  if (typeof data.eventCount === 'number' && data.eventCount > lastEventId + 1 && retries < 2) {
                    retries += 1;
                    openStream();
                    return;
                  }
                  if (data.doneData) {
                    finish(data.doneData);
                    return;
                  }
                } else if (retries < 6) {
                  retries += 1;
                  setTimeout(openStream, Math.min(1000 * retries, 5000));
                  return;
                }
              }
            } catch {
              if (retries < 6) {
                retries += 1;
                setTimeout(openStream, Math.min(1000 * retries, 5000));
                return;
              }
            }
            failConnection();
          };
        }

        openStream();
      });
    }

    function openSettingsModal() {
      if (!currentConfig) return;
      $('llmBaseUrl').value = currentConfig.llm.baseURL;
      $('llmModel').value = currentConfig.llm.model;
      $('llmKey').value = '';
      $('llmKeyHint').textContent = currentConfig.llm.hasApiKey
        ? '已保存密钥：' + currentConfig.llm.maskedApiKey
        : '尚未设置密钥';
      $('imageEnabledCheck').checked = currentConfig.image.enabled;
      $('imageConfigFields').classList.toggle('hidden', !currentConfig.image.enabled);
      $('imageBaseUrl').value = currentConfig.image.baseURL;
      $('imageModel').value = currentConfig.image.model;
      $('imageKey').value = '';
      $('imageKeyHint').textContent = currentConfig.image.hasApiKey
        ? '已保存密钥：' + currentConfig.image.maskedApiKey
        : '尚未设置密钥';
      $('workspaceDirInput').value = currentConfig.workspaceDir;
      $('testApiResult').textContent = '';
      $('settingsDialog').showModal();
    }

    $('methodSelect').onchange = updateMethodDesc;
    $('newLessonBtn').onclick = resetNewLesson;
    $('openLessonDirBtn').onclick = () => currentDir && openTarget(currentDir);
    $('openWorkspaceBtn').onclick = () => currentConfig && openTarget(currentConfig.workspaceDir);
    $('openSettingsBtn').onclick = openSettingsModal;
    $('closeSettingsBtn').onclick = () => $('settingsDialog').close();
    $('cancelSettingsBtn').onclick = () => $('settingsDialog').close();
    $('imageEnabledCheck').onchange = () => {
      $('imageConfigFields').classList.toggle('hidden', !$('imageEnabledCheck').checked);
    };

    $('materialFilesInput').onchange = async (e) => {
      pendingMaterials = [];
      for (const file of e.target.files || []) {
        pendingMaterials.push({ name: file.name, content: await file.text() });
      }
      renderFileChips([]);
    };

    $('imageFilesInput').onchange = async (e) => {
      pendingImages = [];
      for (const file of e.target.files || []) {
        const dataBase64 = await new Promise((resolveRead, rejectRead) => {
          const reader = new FileReader();
          reader.onload = () => resolveRead(String(reader.result || ''));
          reader.onerror = () => rejectRead(new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        pendingImages.push({ name: file.name, dataBase64 });
      }
      renderFileChips([]);
    };

    $('lessonForm').onsubmit = (e) => {
      e.preventDefault();
      runAction('all');
    };

    for (const btn of document.querySelectorAll('[data-action]')) {
      btn.onclick = () => runAction(btn.dataset.action);
    }

    $('saveSettingsBtn').onclick = async () => {
      const patch = {
        llm: {
          baseURL: $('llmBaseUrl').value.trim(),
          model: $('llmModel').value.trim(),
          ...($('llmKey').value.trim() ? { apiKey: $('llmKey').value.trim() } : {}),
        },
        image: {
          enabled: $('imageEnabledCheck').checked,
          baseURL: $('imageBaseUrl').value.trim(),
          model: $('imageModel').value.trim(),
          ...($('imageKey').value.trim() ? { apiKey: $('imageKey').value.trim() } : {}),
        },
        workspaceDir: $('workspaceDirInput').value.trim(),
      };
      const { data } = await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (data.ok) {
        currentConfig = data.config;
        renderConfigBadge();
        $('settingsDialog').close();
        await loadLessons();
      } else {
        $('testApiResult').textContent = data.error || '保存失败';
      }
    };

    $('testApiBtn').onclick = async () => {
      $('testApiResult').textContent = '正在测试连接...';
      const { data } = await api('/api/config/test', {
        method: 'POST',
        body: JSON.stringify({
          baseURL: $('llmBaseUrl').value.trim(),
          model: $('llmModel').value.trim(),
          ...($('llmKey').value.trim() ? { apiKey: $('llmKey').value.trim() } : {}),
        }),
      });
      $('testApiResult').textContent = data.ok ? '连接成功：' + (data.detail || '可用') : '失败：' + data.error;
    };

    $('pickFolderBtn').onclick = async () => {
      const { data } = await api('/api/pick-folder', { method: 'POST', body: '{}' });
      if (data.ok && data.path) {
        $('workspaceDirInput').value = data.path;
      }
    };

    $('clearKeysBtn').onclick = async () => {
      const { data } = await api('/api/config', { method: 'DELETE' });
      if (data.ok) {
        currentConfig = data.config;
        renderConfigBadge();
        openSettingsModal();
      }
    };

    $('shutdownBtn').onclick = async () => {
      await api('/api/shutdown', { method: 'POST', body: '{}' });
      document.body.innerHTML = '<div style="max-width:480px;margin:80px auto;text-align:center;font-family:sans-serif;"><h2>服务已安全退出</h2><p>你可以关闭此浏览器标签页。如需再次使用，重新打开“教学设计助手”即可。</p></div>';
    };

    $('openUninstallBtn').onclick = () => {
      $('settingsDialog').close();
      $('uninstallStatus').textContent = '';
      $('uninstallDialog').showModal();
    };
    $('closeUninstallBtn').onclick = () => $('uninstallDialog').close();
    $('cancelUninstallBtn').onclick = () => $('uninstallDialog').close();
    $('confirmUninstallBtn').onclick = async () => {
      $('confirmUninstallBtn').disabled = true;
      $('uninstallStatus').textContent = '正在清理配置并停止服务...';
      const deleteWorkspace = !$('keepWorkspaceCheck').checked;
      const { data } = await api('/api/uninstall', {
        method: 'POST',
        body: JSON.stringify({ deleteWorkspace }),
      });
      if (data.ok) {
        document.body.innerHTML = '<div style="max-width:520px;margin:80px auto;text-align:center;font-family:sans-serif;"><h2>已完成卸载清理</h2><p>' + (deleteWorkspace ? '已清除配置并删除保存目录。' : '已清除配置与密钥，你的教案和 PPT 文件已保留。') + '</p><p>现在可以关闭此页面。</p></div>';
      } else {
        $('confirmUninstallBtn').disabled = false;
        $('uninstallStatus').textContent = data.error || '卸载失败';
      }
    };

    await loadMethods();
    await loadConfig();
    await loadLessons();
    const activeRes = await api('/api/jobs/active').catch(() => ({ data: { ok: false } }));
    if (activeRes.data?.ok && activeRes.data.job) {
      setBusy(true);
      $('logBox').textContent = '';
      showBanner('none');
      appendLog('检测到正在进行的生成任务，已自动重连实时日志……');
      try {
        await watchJob(activeRes.data.job.id);
      } finally {
        setBusy(false);
        await loadLessons();
      }
    }
  </script>
</body>
</html>`;
}
