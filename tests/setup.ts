import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 每个测试文件在独立的临时目录中运行，避免没有显式指定 cwd 的测试
 * 把输出（如 out/usage.jsonl）写进仓库。测试用 fixturePath() 等绝对路径引用样例。
 */
process.chdir(mkdtempSync(join(tmpdir(), 'td-test-cwd-')));
