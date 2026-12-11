import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeImageProvider } from '../../src/image/index.ts';
import { loadLlmConfig } from '../../src/llm/config.ts';
import { FakeProvider } from '../../src/llm/fake.ts';
import type { LlmProvider } from '../../src/llm/types.ts';
import { toLlmEnv } from '../../src/web/config-store.ts';
import { runWebCommand } from '../../src/web/run.ts';
import { startWebServer, type RunningWebServer } from '../../src/web/server.ts';
import { captureIo, loadFixture } from '../helpers.ts';

function sseParseDone(rawSse: string): Record<string, any> {
  const blocks = rawSse.split('\n\n');
  for (const block of blocks) {
    if (!block.includes('event: done')) continue;
    const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
    if (dataLine) return JSON.parse(dataLine.slice('data: '.length)) as Record<string, any>;
  }
  throw new Error(`未收到 SSE done 事件：\n${rawSse}`);
}

async function invoke(
  handleRequest: RunningWebServer['handleRequest'],
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; text: string }> {
  const req = Object.assign(Readable.from(body !== undefined ? [Buffer.from(body)] : []), {
    method,
    url: path,
    headers: { host: '127.0.0.1', ...headers },
  }) as unknown as IncomingMessage;

  return new Promise((resolveInvoke, rejectInvoke) => {
    const chunks: Buffer[] = [];
    let statusCode = 200;
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code: number) {
        statusCode = code;
        mockRes.headersSent = true;
        return mockRes;
      },
      write(chunk: string | Buffer) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        resolveInvoke({
          status: statusCode,
          text: Buffer.concat(chunks).toString('utf8'),
        });
        return mockRes;
      },
    });
    const res = mockRes as unknown as ServerResponse;

    void handleRequest(req, res).catch(rejectInvoke);
  });
}

const activeServers: RunningWebServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const s = activeServers.pop();
    if (s) await s.close();
  }
});

async function createTestHarness(opts?: {
  customProvider?: () => LlmProvider;
  sseHeartbeatMs?: number;
}) {
  const root = mkdtempSync(join(tmpdir(), 'td-web-e2e-'));
  const configDir = join(root, 'cfg');
  const workspaceDir = join(root, 'lessons');
  const fakeBundlePath = join(root, '教学设计助手.app');

  let queuedResponses: string[] = [];
  let llmCallCount = 0;
  const openedPaths: string[] = [];
  const uninstalledApps: string[] = [];

  const srv = await startWebServer({
    listen: false,
    configDir,
    appBundlePath: fakeBundlePath,
    ...(opts?.sseHeartbeatMs !== undefined ? { sseHeartbeatMs: opts.sseHeartbeatMs } : {}),
    getProvider: (cfg) => {
      if (opts?.customProvider) return opts.customProvider();
      if (!cfg.llm.apiKey) loadLlmConfig(toLlmEnv(cfg));
      llmCallCount += 1;
      return new FakeProvider(queuedResponses);
    },
    getImageProvider: () => new FakeImageProvider(),
    testConnection: (cfg) => {
      if (!cfg.llm.apiKey) return Promise.reject(new Error('401 Unauthorized'));
      return Promise.resolve(`模型 ${cfg.llm.model} 响应正常`);
    },
    openPath: (target) => {
      openedPaths.push(target);
      return Promise.resolve();
    },
    onUninstallApp: (appPath) => {
      uninstalledApps.push(appPath);
      return Promise.resolve();
    },
  });
  activeServers.push(srv);

  const reqJson = async (
    method: string,
    path: string,
    body?: unknown,
    token: string | null = srv.csrfToken,
  ) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token !== null) headers['x-td-token'] = token;
    const res = await invoke(
      srv.handleRequest,
      method,
      path,
      headers,
      body !== undefined ? JSON.stringify(body) : undefined,
    );
    return { status: res.status, data: JSON.parse(res.text) as Record<string, any> };
  };

  return {
    root,
    configDir,
    workspaceDir,
    fakeBundlePath,
    srv,
    reqJson,
    setResponses: (resps: string[]) => {
      queuedResponses = resps;
    },
    getLlmCalls: () => llmCallCount,
    openedPaths,
    uninstalledApps,
  };
}

describe('td web 本地服务端到端', () => {
  it('校验首页、CSRF、本机 Host、坏 JSON 与配置脱敏/连接测试', async () => {
    const h = await createTestHarness();

    const homeRes = await invoke(h.srv.handleRequest, 'GET', '/');
    expect(homeRes.status).toBe(200);
    expect(homeRes.text).toContain('教学设计助手');
    expect(homeRes.text).toContain(
      '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,',
    );

    const methodsData = await h.reqJson('GET', '/api/methods', undefined, null);
    expect(methodsData.data.methods.some((m: { id: string }) => m.id === 'core-literacy')).toBe(
      true,
    );

    const csrfFail = await h.reqJson('POST', '/api/lessons/save', { title: '浮力' }, null);
    expect(csrfFail.status).toBe(403);

    const evilHostRes = await invoke(h.srv.handleRequest, 'GET', '/api/config', {
      host: 'evil.example.com',
    });
    expect(evilHostRes.status).toBe(403);

    const badJsonRes = await invoke(
      h.srv.handleRequest,
      'PUT',
      '/api/config',
      { 'x-td-token': h.srv.csrfToken, 'content-type': 'application/json' },
      '{not-json',
    );
    expect(badJsonRes.status).toBe(400);
    expect(JSON.parse(badJsonRes.text).error).toContain('JSON');

    const putCfg = await h.reqJson('PUT', '/api/config', {
      workspaceDir: h.workspaceDir,
      llm: {
        baseURL: 'https://api.example.com/v1',
        apiKey: 'sk-teacher-99887766',
        model: 'fake-model',
      },
    });
    expect(putCfg.data.config.llm.maskedApiKey).toBe('sk-••••7766');
    expect(JSON.stringify(putCfg.data)).not.toContain('sk-teacher-99887766');

    const getCfg = await invoke(h.srv.handleRequest, 'GET', '/api/config');
    expect(getCfg.status).toBe(200);
    expect(getCfg.text).not.toContain('sk-teacher-99887766');
    expect(getCfg.text).toContain('sk-••••7766');

    const getHealth = await invoke(h.srv.handleRequest, 'GET', '/api/health');
    expect(getHealth.status).toBe(200);
    expect(getHealth.text).not.toContain('sk-teacher-99887766');

    const testOk = await h.reqJson('POST', '/api/config/test', {});
    expect(testOk.status).toBe(200);
    expect(testOk.data.detail).toContain('fake-model');

    const delCfg = await h.reqJson('DELETE', '/api/config');
    expect(delCfg.status).toBe(200);
    expect(delCfg.data.config.llm.hasApiKey).toBe(false);

    const testFail = await h.reqJson('POST', '/api/config/test', {});
    expect(testFail.status).toBe(400);
    expect(testFail.data.error).toContain('401');
  });

  it('覆盖缺密钥报错、完整生成（含 OMML 与 SVG）、单步重跑、冲突与质检告警', async () => {
    const h = await createTestHarness();
    const planFixture = loadFixture('buoyancy.lesson-plan.json') as Record<string, any>;
    planFixture.boardDesign = '称重法：$F_{\\text{浮}} = G - F_{\\text{示}}$';
    const slidesFixture = loadFixture('buoyancy.slides.json') as Record<string, any>;

    await h.reqJson('PUT', '/api/config', { workspaceDir: h.workspaceDir });
    const saved = await h.reqJson('POST', '/api/lessons/save', {
      title: '浮力',
      stage: '初中',
      grade: '八年级',
      subject: '物理',
      durationMinutes: 45,
      method: 'core-literacy',
      textbook: '人教版八年级下册 第十章第1节',
      pastedMaterial: '浸在液体中的物体受到向上的力叫做浮力。',
    });
    expect(saved.status).toBe(200);
    const slug = saved.data.lesson.slug as string;

    const missingKeyJob = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    expect(missingKeyJob.status).toBe(202);
    const missingDone = sseParseDone(
      (
        await invoke(
          h.srv.handleRequest,
          'GET',
          `/api/jobs/${missingKeyJob.data.jobId as string}/events`,
        )
      ).text,
    );
    expect(missingDone.ok).toBe(false);
    expect(missingDone.error).toContain('模型服务地址');
    expect(missingDone.error).not.toContain('.env.example');

    await h.reqJson('PUT', '/api/config', {
      llm: {
        baseURL: 'https://api.example.com/v1',
        apiKey: 'sk-teacher-99887766',
        model: 'fake-model',
      },
    });

    h.setResponses([JSON.stringify(planFixture), JSON.stringify(slidesFixture)]);
    const job1 = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    expect(job1.status).toBe(202);
    const job1Sse = (
      await invoke(h.srv.handleRequest, 'GET', `/api/jobs/${job1.data.jobId as string}/events`)
    ).text;
    const done1 = sseParseDone(job1Sse);
    expect(done1, JSON.stringify(done1)).toMatchObject({ ok: true });
    expect(h.getLlmCalls()).toBe(1);

    // 验证里程碑日志、SSE 事件 id、断点续传（after / Last-Event-ID）与状态查询接口
    expect(job1Sse).toContain('id: 0\n');
    expect(job1Sse).toContain('Word 教案已导出');
    expect(job1Sse).toContain('页计划已通过校验');
    expect(job1Sse).toContain('PPT 已导出');

    const jobStatus = await h.reqJson('GET', `/api/jobs/${job1.data.jobId as string}`);
    expect(jobStatus.status).toBe(200);
    expect(jobStatus.data).toMatchObject({
      ok: true,
      id: job1.data.jobId,
      slug,
      action: 'all',
      done: true,
    });
    const eventCount = jobStatus.data.eventCount as number;
    expect(eventCount).toBeGreaterThan(2);

    const replayAfterRes = await invoke(
      h.srv.handleRequest,
      'GET',
      `/api/jobs/${job1.data.jobId as string}/events?after=${String(eventCount - 2)}`,
    );
    expect(replayAfterRes.text).not.toContain('id: 0\n');
    expect(replayAfterRes.text).toContain(`id: ${String(eventCount - 1)}\n`);
    expect(sseParseDone(replayAfterRes.text)).toMatchObject({ ok: true });

    const replayHeaderRes = await invoke(
      h.srv.handleRequest,
      'GET',
      `/api/jobs/${job1.data.jobId as string}/events`,
      { 'last-event-id': String(eventCount - 2) },
    );
    expect(replayHeaderRes.text).not.toContain('id: 0\n');
    expect(replayHeaderRes.text).toContain(`id: ${String(eventCount - 1)}\n`);

    const activeIdle = await h.reqJson('GET', '/api/jobs/active');
    expect(activeIdle.status).toBe(200);
    expect(activeIdle.data).toEqual({ ok: true, job: null });

    const docXml = strFromU8(
      unzipSync(readFileSync(done1.files.docx as string))['word/document.xml'] ?? new Uint8Array(),
    );
    expect(docXml).toContain('<m:oMath');
    const pptxFiles = unzipSync(readFileSync(done1.files.pptx as string));
    expect(Object.keys(pptxFiles).some((k) => /^ppt\/media\/.+\.png$/.test(k))).toBe(true);

    // 无改动重跑 → 0 次调用，直接沿用
    const job2 = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    const done2 = sseParseDone(
      (await invoke(h.srv.handleRequest, 'GET', `/api/jobs/${job2.data.jobId as string}/events`))
        .text,
    );
    expect(done2.ok).toBe(true);
    expect(done2.steps.some((s: string) => s.includes('沿用'))).toBe(true);
    expect(h.getLlmCalls()).toBe(1);

    // 双改冲突 → deck-conflict；再通过 pptx 单步导出保留修改并触发 warnSlides 提示
    const planPath = done1.files.plan as string;
    const deckPath = done1.files.deck as string;
    const pJson = JSON.parse(readFileSync(planPath, 'utf8')) as Record<string, any>;
    pJson.boardDesign = '修改后的板书';
    writeFileSync(planPath, JSON.stringify(pJson, null, 2) + '\n');
    const dJson = JSON.parse(readFileSync(deckPath, 'utf8')) as Record<string, any>;
    dJson.slides[1].slots.title = '老师改过的标题。';
    writeFileSync(deckPath, JSON.stringify(dJson, null, 2) + '\n');

    const jobConflict = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    const doneConflict = sseParseDone(
      (
        await invoke(
          h.srv.handleRequest,
          'GET',
          `/api/jobs/${jobConflict.data.jobId as string}/events`,
        )
      ).text,
    );
    expect(doneConflict.ok).toBe(false);
    expect(doneConflict.errorCode).toBe('deck-conflict');

    const jobPptx = await h.reqJson('POST', '/api/jobs/run', {
      slug,
      action: 'pptx',
      noImages: true,
    });
    const ssePptx = (
      await invoke(h.srv.handleRequest, 'GET', `/api/jobs/${jobPptx.data.jobId as string}/events`)
    ).text;
    expect(sseParseDone(ssePptx).ok).toBe(true);
    expect(ssePptx).toContain('⚠ 页计划提示');
    expect(ssePptx).toContain('末尾带句号');

    const jobDocx = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'docx' });
    expect(
      sseParseDone(
        (
          await invoke(
            h.srv.handleRequest,
            'GET',
            `/api/jobs/${jobDocx.data.jobId as string}/events`,
          )
        ).text,
      ).ok,
    ).toBe(true);
    expect(h.getLlmCalls()).toBe(1);

    h.setResponses([JSON.stringify(slidesFixture)]);
    const jobDeckForce = await h.reqJson('POST', '/api/jobs/run', {
      slug,
      action: 'deck-force',
      noImages: true,
    });
    expect(
      sseParseDone(
        (
          await invoke(
            h.srv.handleRequest,
            'GET',
            `/api/jobs/${jobDeckForce.data.jobId as string}/events`,
          )
        ).text,
      ).ok,
    ).toBe(true);
    expect(h.getLlmCalls()).toBe(2);

    // 打开目录（含越界拦截）与卸载（默认保留教案目录）
    const openBad = await h.reqJson('POST', '/api/open', { path: '../outside.docx' });
    expect(openBad.status).toBe(403);
    const openRes = await h.reqJson('POST', '/api/open', { path: done1.files.docx });
    expect(openRes.status).toBe(200);
    expect(h.openedPaths).toEqual([done1.files.docx]);

    const uninstallRes = await h.reqJson('POST', '/api/uninstall', { deleteWorkspace: false });
    expect(uninstallRes.status).toBe(200);
    expect(existsSync(h.configDir)).toBe(false);
    expect(existsSync(done1.files.docx as string)).toBe(true);
    expect(existsSync(done1.files.pptx as string)).toBe(true);
    expect(h.uninstalledApps).toEqual([h.fakeBundlePath]);
  });

  it('并发任务锁返回 409 Conflict', async () => {
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolveGate) => {
      releaseProvider = resolveGate;
    });

    const h = await createTestHarness({
      customProvider: () => ({
        id: 'fake-slow',
        complete: async () => {
          await providerGate;
          return { text: JSON.stringify(loadFixture('buoyancy.lesson-plan.json')) };
        },
      }),
    });

    await h.reqJson('PUT', '/api/config', { workspaceDir: h.workspaceDir });
    const saved = await h.reqJson('POST', '/api/lessons/save', {
      title: '并发测试',
      stage: '初中',
      grade: '八年级',
      subject: '物理',
    });
    const slug = saved.data.lesson.slug as string;

    const first = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    expect(first.status).toBe(202);

    const second = await h.reqJson('POST', '/api/jobs/run', { slug, action: 'all' });
    expect(second.status).toBe(409);

    const activeRunning = await h.reqJson('GET', '/api/jobs/active');
    expect(activeRunning.status).toBe(200);
    expect(activeRunning.data).toMatchObject({
      ok: true,
      job: { id: first.data.jobId, slug, action: 'all', done: false },
    });

    releaseProvider();
    await invoke(h.srv.handleRequest, 'GET', `/api/jobs/${first.data.jobId as string}/events`);
  });

  it('SSE 发送心跳且在任务结束或服务关闭时清理计时器', async () => {
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((r) => {
      releaseProvider = r;
    });
    const planFixture = loadFixture('buoyancy.lesson-plan.json');
    const slidesFixture = loadFixture('buoyancy.slides.json');
    let callIdx = 0;

    const h = await createTestHarness({
      sseHeartbeatMs: 20,
      customProvider: () => ({
        id: 'fake-slow-hb',
        complete: async () => {
          callIdx += 1;
          if (callIdx === 1) await providerGate;
          return {
            text: JSON.stringify(callIdx === 1 ? planFixture : slidesFixture),
          };
        },
      }),
    });

    await h.reqJson('PUT', '/api/config', { workspaceDir: h.workspaceDir });
    const saved = await h.reqJson('POST', '/api/lessons/save', {
      title: '浮力',
      stage: '初中',
      grade: '八年级',
      subject: '物理',
      durationMinutes: 45,
      method: 'core-literacy',
      textbook: '人教版八年级下册 第十章第1节',
      pastedMaterial: '浸在液体中的物体受到向上的力叫做浮力。',
    });
    const slug = saved.data.lesson.slug as string;

    const runRes = await h.reqJson('POST', '/api/jobs/run', {
      slug,
      action: 'all',
      noImages: true,
    });
    expect(runRes.status).toBe(202);
    const jobId = runRes.data.jobId as string;

    const ssePromise = invoke(h.srv.handleRequest, 'GET', `/api/jobs/${jobId}/events`);
    await new Promise((r) => setTimeout(r, 70));
    releaseProvider();

    const sseRes = await ssePromise;
    expect(sseRes.status).toBe(200);
    expect(sseRes.text).toContain(': ping\n\n');
    expect(sseParseDone(sseRes.text)).toMatchObject({ ok: true });

    // 另一路未结束的 SSE 在服务关闭时也会立即释放并结束响应
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((r) => {
      releaseSecond = r;
    });
    const h2 = await createTestHarness({
      sseHeartbeatMs: 20,
      customProvider: () => ({
        id: 'fake-slow-close',
        complete: async () => {
          await secondGate;
          return { text: JSON.stringify(planFixture) };
        },
      }),
    });
    await h2.reqJson('PUT', '/api/config', { workspaceDir: h2.workspaceDir });
    const saved2 = await h2.reqJson('POST', '/api/lessons/save', {
      title: '关闭清理测试',
      stage: '初中',
      grade: '八年级',
      subject: '物理',
    });
    const run2 = await h2.reqJson('POST', '/api/jobs/run', {
      slug: saved2.data.lesson.slug as string,
      action: 'all',
      noImages: true,
    });
    const ssePromise2 = invoke(
      h2.srv.handleRequest,
      'GET',
      `/api/jobs/${run2.data.jobId as string}/events`,
    );
    await new Promise((r) => setTimeout(r, 50));
    await h2.srv.close();
    const sseRes2 = await ssePromise2;
    expect(sseRes2.text).toContain(': ping\n\n');
    releaseSecond();
  });

  it('runWebCommand 绑定 127.0.0.1 真实监听、写出 runtime.json 并复用运行中实例', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'td-web-loopback-'));
    const io1 = captureIo();
    let startedServer: RunningWebServer | undefined;

    const runPromise = runWebCommand(['--port', '0', '--no-open'], io1, {
      configDir,
      onStarted: (srv) => {
        startedServer = srv;
      },
    });

    // 等待监听就绪
    while (!startedServer) {
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(startedServer.host).toBe('127.0.0.1');
    expect(startedServer.port).toBeGreaterThan(0);
    expect(startedServer.url).toBe(`http://127.0.0.1:${String(startedServer.port)}`);
    expect(io1.stdout).toContain(`LISTENING ${startedServer.url}`);
    expect(existsSync(join(configDir, 'runtime.json'))).toBe(true);

    const healthRes = await invoke(startedServer.handleRequest, 'GET', '/api/health');
    expect(healthRes.status).toBe(200);
    expect(JSON.parse(healthRes.text)).toMatchObject({ ok: true });

    // 第二次不带 --port 启动时直接复用已运行的实例
    const io2 = captureIo();
    const exit2 = await runWebCommand(['--no-open'], io2, {
      configDir,
      checkAlive: (port) => Promise.resolve(port === startedServer?.port),
    });
    expect(exit2).toBe(0);
    expect(io2.stdout).toContain(`LISTENING ${startedServer.url}`);

    await startedServer.close();
    expect(await runPromise).toBe(0);
    expect(existsSync(join(configDir, 'runtime.json'))).toBe(false);
  });
});
