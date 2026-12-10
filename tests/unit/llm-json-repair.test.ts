import { describe, expect, it } from 'vitest';
import { parseJsonResponse } from '../../src/llm/json-repair.ts';

describe('parseJsonResponse', () => {
  it('合法 JSON 原样解析', () => {
    expect(parseJsonResponse('{"a":1}')).toEqual({ a: 1 });
  });

  it('去掉推理前缀（含 <think> 内出现草稿 JSON 时优先取正文最终 JSON）', () => {
    expect(parseJsonResponse('<think>先想想 {x}</think>\n{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonResponse('<think>草稿 {"draft": 1}</think>\n{"final": 2}')).toEqual({
      final: 2,
    });
    expect(parseJsonResponse('<think>```json\n{"draft": 1}\n```</think>\n{"final": 2}')).toEqual({
      final: 2,
    });
    expect(parseJsonResponse('Thinking...</think>{"a": 3}')).toEqual({ a: 3 });
  });

  it('合法 JSON 字符串字面量内含 </think> 不被截断', () => {
    expect(parseJsonResponse('{"text": "保留 </think> 原文"}')).toEqual({
      text: '保留 </think> 原文',
    });
  });

  it('取代码块里的 JSON', () => {
    expect(parseJsonResponse('好的，结果如下：\n```json\n{"a":[1,2]}\n```\n以上')).toEqual({
      a: [1, 2],
    });
  });

  it('取正文中第一个完整对象', () => {
    expect(parseJsonResponse('输出：{"a":"含 } 的字符串"} 完毕')).toEqual({ a: '含 } 的字符串' });
  });

  it('修复截断的对象与漏引号键值对片段', () => {
    expect(parseJsonResponse('{"a":{"b":1}')).toEqual({ a: { b: 1 } });
    expect(parseJsonResponse('{"a": 1, "height: 76"}')).toEqual({ a: 1, height: 76 });
    expect(parseJsonResponse('{"ok: true", "label": "yes"}')).toEqual({ ok: true, label: 'yes' });
  });

  it('修复中文里未转义的引号', () => {
    expect(parseJsonResponse('{"a":"他说"你好"然后走了"}')).toEqual({ a: '他说"你好"然后走了' });
  });

  it('修复 LaTeX 反斜杠，同时不破坏已正确转义的双反斜杠', () => {
    expect(parseJsonResponse('{"f":"\\sqrt{2} \\cdot 3"}')).toEqual({ f: '\\sqrt{2} \\cdot 3' });
    expect(parseJsonResponse('{"a":"\\\\sqrt{2}", "b":"\\cdot"}')).toEqual({
      a: '\\sqrt{2}',
      b: '\\cdot',
    });
  });

  it('多行 JSON 中字符串内的原始换行符被转义，且不破坏外层格式', () => {
    expect(parseJsonResponse('{\n  "a": "第一行\n第二行"\n}')).toEqual({
      a: '第一行\n第二行',
    });
  });

  it('外层代码块内包含带反引号代码块的字符串时不被截断', () => {
    const raw = '好的：\n```json\n{"code": "```python\\nprint(1)\\n```"}\n```\n结束';
    expect(parseJsonResponse(raw)).toEqual({ code: '```python\nprint(1)\n```' });
  });

  it('前面有 [注] 之类的说明标记时仍能提取后续真实 JSON 对象', () => {
    expect(parseJsonResponse('[注] 以下是教案：\n{"a": 1}')).toEqual({ a: 1 });
  });

  it('已知限制：\\frac、\\times 等恰好是合法转义，会被解析成换页符、制表符', () => {
    expect(parseJsonResponse('{"f":"\\frac{1}{2}"}')).toEqual({ f: '\frac{1}{2}' });
  });

  it('前面有说明文字且被截断', () => {
    expect(parseJsonResponse('结果如下：{"a":{"b":[1,2]}')).toEqual({ a: { b: [1, 2] } });
  });

  it('纯文字、单个字符串或数字不算 JSON 输出', () => {
    expect(parseJsonResponse('"只是字符串"')).toBeUndefined();
    expect(parseJsonResponse('42')).toBeUndefined();
  });

  it('无法解析时返回 undefined', () => {
    expect(parseJsonResponse('完全不是 JSON')).toBeUndefined();
  });
});
