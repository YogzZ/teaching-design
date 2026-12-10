import { deflateSync } from 'node:zlib';
import type { AspectRatio } from '../schema/layout.ts';
import type { ImageGenerateRequest, ImageGenerateResult, ImageProvider } from './types.ts';

const FAKE_DIMS: Record<AspectRatio, { width: number; height: number }> = {
  '1:1': { width: 100, height: 100 },
  '4:3': { width: 120, height: 90 },
  '16:9': { width: 160, height: 90 },
  '3:4': { width: 90, height: 120 },
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

/** 生成指定像素宽高的纯色有效 PNG，供离线端到端测试使用。 */
export function makeTestPng(
  width: number,
  height: number,
  rgb: readonly [number, number, number] = [31, 78, 121],
): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = row + 1 + x * 3;
      raw[idx] = rgb[0];
      raw[idx + 1] = rgb[1];
      raw[idx + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export type FakeImageReply = Error | Partial<ImageGenerateResult>;

/**
 * 测试用假生图 provider：按请求比例返回确定性 PNG；可预设异常或定制响应。
 */
export class FakeImageProvider implements ImageProvider {
  readonly id = 'fake:image';
  readonly model = 'fake-image-1';
  readonly requests: ImageGenerateRequest[] = [];
  private readonly replies: FakeImageReply[];
  private index = 0;

  constructor(replies: FakeImageReply[] = []) {
    this.replies = replies;
  }

  generate(request: ImageGenerateRequest): Promise<ImageGenerateResult> {
    this.requests.push(request);
    const reply = this.replies[this.index];
    this.index += 1;
    if (reply instanceof Error) return Promise.reject(reply);
    const dims = FAKE_DIMS[request.aspectRatio];
    const width = reply?.width ?? dims.width;
    const height = reply?.height ?? dims.height;
    return Promise.resolve({
      bytes: reply?.bytes ?? makeTestPng(width, height),
      mimeType: reply?.mimeType ?? 'image/png',
      width,
      height,
    });
  }
}
