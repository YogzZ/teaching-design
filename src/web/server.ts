import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { createImageProvider, loadImageConfig, type ImageProvider } from '../image/index.ts';
import { createProvider, loadLlmConfig, type LlmProvider } from '../llm/index.ts';
import { formatGenerateEvent, formatIssues } from '../llm/structured.ts';
import { listMethodSummaries } from '../methods/load.ts';
import {
  DECK_PPTX_FILE,
  LESSON_PLAN_DOCX_FILE,
  runLessonPipeline,
  type PipelineErrorCode,
} from '../pipeline/all.ts';
import { materializeDeckImages } from '../pipeline/deck-images.ts';
import { checkDeckPlan, DECK_PLAN_FILE, generateDeckPlan } from '../pipeline/deck-plan.ts';
import { LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { USAGE_LOG_FILE } from '../pipeline/usage-log.ts';
import { renderLessonPlanDocx } from '../render/docx/lesson-plan.ts';
import { auditPptxBuffer } from '../render/pptx/audit.ts';
import { renderDeckPptx } from '../render/pptx/deck.ts';
import { DEFAULT_TEMPLATE_ID, loadTemplate } from '../render/pptx/template.ts';
import { parseDeckPlan, templateIdOf, warnSlides, type DeckPlan } from '../schema/deck-plan.ts';
import { parseLessonPlan } from '../schema/lesson-plan.ts';
import {
  defaultConfigDir,
  deleteAppConfig,
  mergeConfigPatch,
  readAppConfig,
  removeConfigDir,
  removeRuntimeInfo,
  toImageEnv,
  toLlmEnv,
  toPublicConfig,
  writeAppConfig,
  type AppConfig,
  type AppConfigPatch,
} from './config-store.ts';
import { assertInsideWorkspace, listWorkspaceLessons, saveLessonToWorkspace } from './lessons.ts';
import { renderAppHtml } from './ui.ts';

const execFileAsync = promisify(execFile);

export type JobAction = 'all' | 'all-force' | 'docx' | 'deck-force' | 'pptx';

export interface WebServerOptions {
  port?: number;
  listen?: boolean;
  configDir?: string;
  appBundlePath?: string;
  sseHeartbeatMs?: number;
  getProvider?: (config: AppConfig) => LlmProvider;
  getImageProvider?: (config: AppConfig) => ImageProvider | undefined;
  testConnection?: (config: AppConfig) => Promise<string>;
  openPath?: (targetPath: string) => Promise<void>;
  pickFolder?: () => Promise<string | undefined>;
  onUninstallApp?: (appBundlePath: string) => Promise<void>;
  onShutdown?: () => void;
}

export interface RunningWebServer {
  url: string;
  host: string;
  port: number;
  csrfToken: string;
  close: () => Promise<void>;
  handleRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}

interface JobEvent {
  type: 'log' | 'done';
  data: unknown;
}

interface JobState {
  id: string;
  slug: string;
  action: JobAction;
  done: boolean;
  doneData?: unknown;
  events: JobEvent[];
  listeners: Set<(ev: JobEvent, index: number) => void>;
}

const ConfigPatchSchema = z.object({
  llm: z
    .object({
      baseURL: z.string().optional(),
      apiKey: z.string().optional(),
      clearApiKey: z.boolean().optional(),
      model: z.string().optional(),
      responseFormat: z.enum(['none', 'json_object', 'json_schema']).optional(),
      timeoutMs: z.number().int().positive().nullable().optional(),
    })
    .optional(),
  image: z
    .object({
      enabled: z.boolean().optional(),
      baseURL: z.string().optional(),
      apiKey: z.string().optional(),
      clearApiKey: z.boolean().optional(),
      model: z.string().optional(),
    })
    .optional(),
  workspaceDir: z.string().optional(),
});

const JobRunSchema = z.object({
  slug: z.string().trim().min(1),
  action: z.enum(['all', 'all-force', 'docx', 'deck-force', 'pptx']).default('all'),
  noImages: z.boolean().default(false),
});

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

class HttpBodyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new HttpBodyError(413, '请求内容过大');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpBodyError(400, '请求体不是合法的 JSON');
  }
}

function isLocalHostHeader(host: string | undefined): boolean {
  if (!host) return true;
  const hostname = host.split(':')[0]?.toLowerCase();
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

function humanizeConfigError(message: string): string {
  return message
    .replace('（见 .env.example）', '')
    .replaceAll('OPENAI_COMPAT_BASE_URL', '模型服务地址（Base URL）')
    .replaceAll('OPENAI_COMPAT_API_KEY', 'API 密钥')
    .replaceAll('OPENAI_COMPAT_MODEL', '模型名称')
    .replaceAll('IMAGE_API_KEY', '生图 API 密钥')
    .replaceAll('IMAGE_BASE_URL', '生图服务地址');
}

function humanizeConnectionError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/401|unauthorized|invalid.*key/i.test(msg)) return 'API 密钥无效或无权限（401）';
  if (/403|forbidden/i.test(msg)) return '接口拒绝访问（403），请检查密钥权限或地区限制';
  if (/404|not found/i.test(msg)) return '接口地址或模型名称不存在（404）';
  if (/timeout|aborted|ETIMEDOUT/i.test(msg)) return '连接超时，请检查网络或服务地址';
  if (/ENOTFOUND|ECONNREFUSED/i.test(msg)) return '无法连接到该服务地址，请检查 URL 与网络';
  return humanizeConfigError(msg);
}

async function defaultOpenPath(targetPath: string): Promise<void> {
  await execFileAsync('open', [targetPath]);
}

async function defaultPickFolder(): Promise<string | undefined> {
  if (process.platform !== 'darwin') return undefined;
  try {
    const { stdout } = await execFileAsync('osascript', [
      '-e',
      'POSIX path of (choose folder with prompt "选择教案与 PPT 默认保存目录")',
    ]);
    const trimmed = stdout.trim().replace(/\/+$/, '');
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}

function defaultUninstallApp(appBundlePath: string): Promise<void> {
  if (!appBundlePath.endsWith('.app') || !existsSync(appBundlePath)) return Promise.resolve();
  const escaped = appBundlePath.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  const script = `sleep 0.5 && /usr/bin/osascript -e 'tell application "Finder" to delete POSIX file "${escaped}"' >/dev/null 2>&1 || true`;
  const child = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' });
  child.unref();
  return Promise.resolve();
}

async function defaultTestConnection(config: AppConfig): Promise<string> {
  const llmCfg = loadLlmConfig(toLlmEnv(config));
  const provider = createProvider(llmCfg);
  await provider.complete({
    messages: [{ role: 'user', content: '请只回复 OK' }],
  });
  return `模型 ${llmCfg.model} 响应正常`;
}

export async function startWebServer(options: WebServerOptions = {}): Promise<RunningWebServer> {
  const configDir = options.configDir ?? defaultConfigDir();
  const sseHeartbeatMs = options.sseHeartbeatMs ?? 15_000;
  const csrfToken = randomBytes(24).toString('hex');
  const jobs = new Map<string, JobState>();
  const sseCleanups = new Set<() => void>();
  let activeJobId: string | undefined;

  const getProvider =
    options.getProvider ?? ((cfg: AppConfig) => createProvider(loadLlmConfig(toLlmEnv(cfg))));
  const getImageProvider =
    options.getImageProvider ??
    ((cfg: AppConfig) => {
      const imgEnv = toImageEnv(cfg);
      if (!imgEnv) return undefined;
      const imgCfg = loadImageConfig(imgEnv);
      return imgCfg ? createImageProvider(imgCfg) : undefined;
    });
  const testConnection = options.testConnection ?? defaultTestConnection;
  const openPath = options.openPath ?? defaultOpenPath;
  const pickFolder = options.pickFolder ?? defaultPickFolder;
  const onUninstallApp = options.onUninstallApp ?? defaultUninstallApp;

  const emitJob = (job: JobState, ev: JobEvent): void => {
    const index = job.events.length;
    job.events.push(ev);
    if (ev.type === 'done') {
      job.done = true;
      job.doneData = ev.data;
    }
    for (const listener of job.listeners) listener(ev, index);
  };

  async function renderAndAuditPptx(
    deck: DeckPlan,
    template: Awaited<ReturnType<typeof loadTemplate>>,
    pptxPath: string,
    renderedImages: Awaited<ReturnType<typeof materializeDeckImages>>['images'] | undefined,
    log: (message: string) => void,
  ): Promise<void> {
    const pptxBuffer = await renderDeckPptx(
      deck,
      template,
      renderedImages ? { images: renderedImages } : {},
    );
    await writeFile(pptxPath, pptxBuffer);
    for (const warning of warnSlides(deck.slides)) {
      log(`⚠ 页计划提示（${warning.path}）：${warning.message}`);
    }
    for (const issue of auditPptxBuffer(pptxBuffer)) {
      log(`⚠ PPTX 质检提示（${issue.part}）：${issue.message}`);
    }
  }

  async function executeJob(
    job: JobState,
    slug: string,
    action: JobAction,
    noImages: boolean,
  ): Promise<void> {
    const log = (message: string) => {
      emitJob(job, { type: 'log', data: { message } });
    };
    try {
      const cfg = await readAppConfig(configDir);
      const lessonDir = assertInsideWorkspace(cfg.workspaceDir, slug);
      const lessonPath = join(lessonDir, 'lesson.yml');
      const planPath = join(lessonDir, LESSON_PLAN_FILE);
      const deckPath = join(lessonDir, DECK_PLAN_FILE);
      const docxPath = join(lessonDir, LESSON_PLAN_DOCX_FILE);
      const pptxPath = join(lessonDir, DECK_PPTX_FILE);

      if (action === 'docx') {
        if (!existsSync(planPath)) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: '尚未生成教案（lesson-plan.json），请先一键生成。' },
          });
          return;
        }
        const parsed = parseLessonPlan(JSON.parse(await readFile(planPath, 'utf8')));
        if (!parsed.ok) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: `教案文件格式有误：\n${formatIssues(parsed.issues)}` },
          });
          return;
        }
        await writeFile(docxPath, await renderLessonPlanDocx(parsed.value));
        log('Word 教案已重新导出');
        emitJob(job, {
          type: 'done',
          data: {
            ok: true,
            outDir: lessonDir,
            steps: ['Word：已重新导出 lesson-plan.docx'],
            files: {
              docx: docxPath,
              ...(existsSync(pptxPath) ? { pptx: pptxPath } : {}),
            },
          },
        });
        return;
      }

      if (action === 'pptx') {
        if (!existsSync(deckPath)) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: '尚未生成 PPT 页计划（deck-plan.json），请先一键生成。' },
          });
          return;
        }
        const json: unknown = JSON.parse(await readFile(deckPath, 'utf8'));
        const template = await loadTemplate(templateIdOf(json) ?? DEFAULT_TEMPLATE_ID);
        const parsed = parseDeckPlan(template, json);
        if (!parsed.ok) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: `PPT 页计划格式有误：\n${formatIssues(parsed.issues)}` },
          });
          return;
        }
        const issues = checkDeckPlan(parsed.value, template);
        if (issues.length > 0) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: `PPT 页计划不符合排版规则：\n${formatIssues(issues)}` },
          });
          return;
        }
        const imgProvider = noImages ? undefined : getImageProvider(cfg);
        let renderedImages;
        if (!noImages) {
          const imgRes = await materializeDeckImages({
            deck: parsed.value,
            template,
            deckDir: lessonDir,
            mode: 'full',
            ...(imgProvider ? { imageProvider: imgProvider } : {}),
            usageLogPath: join(cfg.workspaceDir, '.usage', USAGE_LOG_FILE),
            onLog: (m) => {
              log(m.trim());
            },
          });
          renderedImages = imgRes.images;
        }
        await renderAndAuditPptx(parsed.value, template, pptxPath, renderedImages, log);
        log('PPT 已重新导出');
        emitJob(job, {
          type: 'done',
          data: {
            ok: true,
            outDir: lessonDir,
            steps: [`PPT：已重新导出 deck.pptx（${String(parsed.value.slides.length)} 页）`],
            files: {
              ...(existsSync(docxPath) ? { docx: docxPath } : {}),
              pptx: pptxPath,
            },
          },
        });
        return;
      }

      if (action === 'deck-force') {
        if (!existsSync(planPath)) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: '尚未生成教案（lesson-plan.json），请先一键生成。' },
          });
          return;
        }
        const planText = await readFile(planPath, 'utf8');
        const parsed = parseLessonPlan(JSON.parse(planText));
        if (!parsed.ok) {
          emitJob(job, {
            type: 'done',
            data: { ok: false, error: `教案文件格式有误：\n${formatIssues(parsed.issues)}` },
          });
          return;
        }
        const provider = getProvider(cfg);
        const template = await loadTemplate(DEFAULT_TEMPLATE_ID);
        log('正在根据当前教案重新生成 PPT 页计划...');
        const deckRes = await generateDeckPlan({
          plan: parsed.value,
          template,
          provider,
          outPath: deckPath,
          usageLogPath: join(cfg.workspaceDir, '.usage', USAGE_LOG_FILE),
          onEvent: (ev) => {
            log(formatGenerateEvent('页计划', ev).trim());
          },
        });
        const imgProvider = noImages ? undefined : getImageProvider(cfg);
        let renderedImages;
        if (!noImages) {
          const imgRes = await materializeDeckImages({
            deck: deckRes.deck,
            template,
            deckDir: lessonDir,
            mode: 'full',
            ...(imgProvider ? { imageProvider: imgProvider } : {}),
            usageLogPath: join(cfg.workspaceDir, '.usage', USAGE_LOG_FILE),
            onLog: (m) => {
              log(m.trim());
            },
          });
          renderedImages = imgRes.images;
        }
        await renderAndAuditPptx(deckRes.deck, template, pptxPath, renderedImages, log);
        emitJob(job, {
          type: 'done',
          data: {
            ok: true,
            outDir: lessonDir,
            steps: [`页计划与 PPT：已按教案重新生成（${String(deckRes.deck.slides.length)} 页）`],
            files: {
              ...(existsSync(docxPath) ? { docx: docxPath } : {}),
              pptx: pptxPath,
            },
          },
        });
        return;
      }

      // 'all' 或 'all-force'
      const result = await runLessonPipeline({
        inputPath: lessonPath,
        cwd: cfg.workspaceDir,
        outDir: lessonDir,
        force: action === 'all-force',
        noImages,
        usageLogPath: join(cfg.workspaceDir, '.usage', USAGE_LOG_FILE),
        getProvider: () => getProvider(cfg),
        getImageProvider: () => getImageProvider(cfg),
        onLog: (m) => {
          const t = m.trim();
          if (t) log(t);
        },
        onEvent: (step, ev) => {
          const t = formatGenerateEvent(step, ev).trim();
          if (t) log(t);
        },
      });

      if (!result.ok) {
        const errorCode: PipelineErrorCode | undefined = result.errorCode;
        emitJob(job, {
          type: 'done',
          data: {
            ok: false,
            error: humanizeConfigError(result.error),
            ...(errorCode ? { errorCode } : {}),
            steps: result.steps,
          },
        });
        return;
      }

      emitJob(job, {
        type: 'done',
        data: {
          ok: true,
          outDir: result.outDir,
          steps: result.steps,
          files: {
            plan: join(result.outDir, LESSON_PLAN_FILE),
            docx: join(result.outDir, LESSON_PLAN_DOCX_FILE),
            deck: join(result.outDir, DECK_PLAN_FILE),
            pptx: join(result.outDir, DECK_PPTX_FILE),
          },
        },
      });
    } catch (error) {
      emitJob(job, {
        type: 'done',
        data: {
          ok: false,
          error: humanizeConnectionError(error),
        },
      });
    } finally {
      activeJobId = undefined;
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : '服务器内部错误',
        });
      }
    });
  });
  server.requestTimeout = 0;

  const closeServer = async (): Promise<void> => {
    for (const cleanup of [...sseCleanups]) {
      cleanup();
    }
    await removeRuntimeInfo(configDir);
    await new Promise<void>((resolveClose) => {
      server.close(() => {
        resolveClose();
      });
    });
    options.onShutdown?.();
  };

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await routeRequest(req, res);
    } catch (err) {
      if (!res.headersSent) {
        const status = err instanceof HttpBodyError ? err.status : 500;
        sendJson(res, status, {
          ok: false,
          error: err instanceof Error ? err.message : '服务器内部错误',
        });
      }
    }
  }

  async function routeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLocalHostHeader(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: '仅允许本机访问' });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const path = reqUrl.pathname;

    if (method !== 'GET' && method !== 'HEAD') {
      const token = req.headers['x-td-token'];
      if (token !== csrfToken) {
        sendJson(res, 403, { ok: false, error: '请求缺少有效校验令牌' });
        return;
      }
    }

    if (method === 'GET' && path === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(renderAppHtml(csrfToken));
      return;
    }

    if (method === 'GET' && path === '/api/health') {
      sendJson(res, 200, { ok: true, pid: process.pid });
      return;
    }

    if (method === 'GET' && path === '/api/methods') {
      const methods = await listMethodSummaries();
      sendJson(res, 200, { ok: true, methods });
      return;
    }

    if (method === 'GET' && path === '/api/config') {
      const cfg = await readAppConfig(configDir);
      sendJson(res, 200, { ok: true, config: toPublicConfig(cfg) });
      return;
    }

    if (method === 'PUT' && path === '/api/config') {
      const body = ConfigPatchSchema.safeParse(await readJsonBody(req));
      if (!body.success) {
        sendJson(res, 400, { ok: false, error: '配置参数不合法' });
        return;
      }
      const current = await readAppConfig(configDir);
      const next = mergeConfigPatch(current, body.data as AppConfigPatch);
      await writeAppConfig(next, configDir);
      sendJson(res, 200, { ok: true, config: toPublicConfig(next) });
      return;
    }

    if (method === 'DELETE' && path === '/api/config') {
      await deleteAppConfig(configDir);
      const current = await readAppConfig(configDir);
      sendJson(res, 200, { ok: true, config: toPublicConfig(current) });
      return;
    }

    if (method === 'POST' && path === '/api/config/test') {
      const body = z
        .object({
          baseURL: z.string().optional(),
          apiKey: z.string().optional(),
          model: z.string().optional(),
        })
        .safeParse(await readJsonBody(req));
      if (!body.success) {
        sendJson(res, 400, { ok: false, error: '请求格式错误' });
        return;
      }
      const current = await readAppConfig(configDir);
      const candidate = mergeConfigPatch(current, {
        llm: {
          ...(body.data.baseURL !== undefined ? { baseURL: body.data.baseURL } : {}),
          ...(body.data.apiKey !== undefined && body.data.apiKey.trim() !== ''
            ? { apiKey: body.data.apiKey }
            : {}),
          ...(body.data.model !== undefined ? { model: body.data.model } : {}),
        },
      });
      try {
        const detail = await testConnection(candidate);
        sendJson(res, 200, { ok: true, detail });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: humanizeConnectionError(err) });
      }
      return;
    }

    if (method === 'GET' && path === '/api/lessons') {
      const cfg = await readAppConfig(configDir);
      const lessons = await listWorkspaceLessons(cfg.workspaceDir);
      sendJson(res, 200, { ok: true, workspaceDir: cfg.workspaceDir, lessons });
      return;
    }

    if (method === 'POST' && path === '/api/lessons/save') {
      const cfg = await readAppConfig(configDir);
      try {
        const saved = await saveLessonToWorkspace(cfg.workspaceDir, await readJsonBody(req));
        sendJson(res, 200, { ok: true, lesson: saved });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : '保存课题失败',
        });
      }
      return;
    }

    if (method === 'POST' && path === '/api/jobs/run') {
      if (activeJobId !== undefined) {
        sendJson(res, 409, { ok: false, error: '当前有任务正在运行，请等待完成后再试' });
        return;
      }
      const parsed = JobRunSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) {
        sendJson(res, 400, { ok: false, error: '任务参数不合法' });
        return;
      }
      const jobId = randomBytes(8).toString('hex');
      const job: JobState = {
        id: jobId,
        slug: parsed.data.slug,
        action: parsed.data.action,
        done: false,
        events: [],
        listeners: new Set(),
      };
      jobs.set(jobId, job);
      activeJobId = jobId;
      void executeJob(job, parsed.data.slug, parsed.data.action, parsed.data.noImages);
      sendJson(res, 202, { ok: true, jobId });
      return;
    }

    if (method === 'GET' && path === '/api/jobs/active') {
      const active = activeJobId !== undefined ? jobs.get(activeJobId) : undefined;
      sendJson(res, 200, {
        ok: true,
        job: active
          ? { id: active.id, slug: active.slug, action: active.action, done: active.done }
          : null,
      });
      return;
    }

    const jobStatusMatch = /^\/api\/jobs\/([a-f0-9]+)$/.exec(path);
    if (method === 'GET' && jobStatusMatch) {
      const jobId = jobStatusMatch[1] ?? '';
      const job = jobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { ok: false, error: '找不到对应任务' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        id: job.id,
        slug: job.slug,
        action: job.action,
        done: job.done,
        eventCount: job.events.length,
        ...(job.done ? { doneData: job.doneData } : {}),
      });
      return;
    }

    const sseMatch = /^\/api\/jobs\/([a-f0-9]+)\/events$/.exec(path);
    if (method === 'GET' && sseMatch) {
      const jobId = sseMatch[1] ?? '';
      const job = jobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { ok: false, error: '找不到对应任务' });
        return;
      }
      const rawAfter = reqUrl.searchParams.get('after') ?? req.headers['last-event-id'];
      const parsedAfter =
        typeof rawAfter === 'string' && rawAfter.trim() !== '' ? Number(rawAfter) : -1;
      const after = Number.isInteger(parsedAfter) && parsedAfter >= 0 ? parsedAfter : -1;

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      const writeEvent = (ev: JobEvent, index: number) => {
        res.write(`id: ${String(index)}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      };
      for (let i = after + 1; i < job.events.length; i++) {
        const past = job.events[i];
        if (past) writeEvent(past, i);
      }
      if (job.done) {
        res.end();
        return;
      }

      let cleaned = false;
      let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        job.listeners.delete(listener);
        sseCleanups.delete(cleanup);
        if (heartbeatTimer !== undefined) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
        }
        if (!res.writableEnded) {
          res.end();
        }
      };
      const listener = (ev: JobEvent, index: number) => {
        writeEvent(ev, index);
        if (ev.type === 'done') {
          cleanup();
        }
      };
      job.listeners.add(listener);
      sseCleanups.add(cleanup);
      if (sseHeartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          if (cleaned || res.writableEnded) {
            cleanup();
            return;
          }
          res.write(': ping\n\n');
        }, sseHeartbeatMs);
        heartbeatTimer.unref();
      }
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (method === 'POST' && path === '/api/open') {
      const body = z.object({ path: z.string().min(1) }).safeParse(await readJsonBody(req));
      if (!body.success) {
        sendJson(res, 400, { ok: false, error: '缺少要打开的路径' });
        return;
      }
      const cfg = await readAppConfig(configDir);
      try {
        const target =
          resolve(body.data.path) === resolve(cfg.workspaceDir)
            ? resolve(cfg.workspaceDir)
            : assertInsideWorkspace(cfg.workspaceDir, body.data.path);
        await mkdir(cfg.workspaceDir, { recursive: true });
        await openPath(target);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 403, {
          ok: false,
          error: err instanceof Error ? err.message : '无法打开路径',
        });
      }
      return;
    }

    if (method === 'POST' && path === '/api/pick-folder') {
      const picked = await pickFolder();
      sendJson(res, 200, { ok: true, ...(picked ? { path: picked } : {}) });
      return;
    }

    if (method === 'POST' && path === '/api/shutdown') {
      sendJson(res, 200, { ok: true });
      setTimeout(() => {
        void closeServer();
      }, 50);
      return;
    }

    if (method === 'POST' && path === '/api/uninstall') {
      const body = z
        .object({ deleteWorkspace: z.boolean().default(false) })
        .safeParse(await readJsonBody(req));
      const deleteWorkspace = body.success ? body.data.deleteWorkspace : false;
      const cfg = await readAppConfig(configDir);
      await removeConfigDir(configDir);
      if (deleteWorkspace) {
        await rm(cfg.workspaceDir, { recursive: true, force: true });
      }
      const bundlePath = options.appBundlePath ?? process.env.TD_APP_BUNDLE_PATH;
      if (bundlePath) {
        await onUninstallApp(bundlePath);
      }
      sendJson(res, 200, { ok: true });
      setTimeout(() => {
        void closeServer();
      }, 50);
      return;
    }

    sendJson(res, 404, { ok: false, error: '未找到接口' });
  }

  const shouldListen = options.listen ?? true;
  const listenPort = options.port ?? 0;
  let actualHost = '127.0.0.1';
  let actualPort = listenPort;
  if (shouldListen) {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(listenPort, '127.0.0.1', () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });
    const addr = server.address();
    if (typeof addr === 'object' && addr) {
      actualHost = addr.address;
      actualPort = addr.port;
    }
  }
  const url = `http://127.0.0.1:${String(actualPort)}`;

  return {
    url,
    host: actualHost,
    port: actualPort,
    csrfToken,
    close: closeServer,
    handleRequest,
  };
}
