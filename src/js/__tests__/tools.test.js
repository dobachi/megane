import { describe, it, expect } from 'vitest';
import { callTool, normalizeError } from '../core/tools.js';

describe('callTool', () => {
  it('Rust の call_tool に名前と入力を渡し、成功を包んで返す', async () => {
    const calls = [];
    const invoke = async (cmd, args) => {
      calls.push([cmd, args]);
      return { items: [], total: 0 };
    };
    const res = await callTool(invoke, 'list_files', { limit: 10 });
    expect(calls).toEqual([['call_tool', { name: 'list_files', input: { limit: 10 } }]]);
    expect(res).toEqual({ ok: true, value: { items: [], total: 0 } });
  });

  it('入力を省くと空のオブジェクトを渡す', async () => {
    let seen;
    await callTool(async (_c, a) => (seen = a), 'list_files');
    expect(seen.input).toEqual({});
  });

  it('道具の失敗（共通の型）をそのまま返し、例外を投げない', async () => {
    const invoke = async () => {
      throw { code: 'outside_root', message: '外', retryable: false, alternatives: ['list_files'] };
    };
    const res = await callTool(invoke, 'list_files', { path: '../' });
    expect(res.ok).toBe(false);
    expect(res.error).toEqual({
      code: 'outside_root',
      message: '外',
      retryable: false,
      alternatives: ['list_files'],
    });
  });

  it('道具名が空なら invoke を呼ばずに invalid_input を返す', async () => {
    let called = false;
    const res = await callTool(async () => (called = true), '');
    expect(called).toBe(false);
    expect(res.error.code).toBe('invalid_input');
  });
});

describe('normalizeError', () => {
  it('文字列や Error は transport の失敗にする', () => {
    expect(normalizeError('切断').code).toBe('transport');
    expect(normalizeError('切断').message).toBe('切断');
    expect(normalizeError(new Error('x')).message).toBe('x');
    expect(normalizeError(undefined).message).toBe('');
  });

  it('型の崩れた項目は既定値に倒す', () => {
    const e = normalizeError({ code: 'x', message: 1, retryable: 'yes', alternatives: [1, 'a'] });
    expect(e).toEqual({ code: 'x', message: '', retryable: false, alternatives: ['a'] });
  });
});
