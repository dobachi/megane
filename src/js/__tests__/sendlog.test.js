import { describe, it, expect } from 'vitest';
import { summarizeSend, formatTime } from '../core/sendlog.js';

describe('summarizeSend', () => {
  it('末尾が質問なら質問の文を1行で見せる', () => {
    const s = summarizeSend({
      time: 0,
      request: {
        model: 'm/x',
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'これは\n何？' },
        ],
      },
    });
    expect(s.model).toBe('m/x');
    expect(s.messages).toBe(2);
    expect(s.added).toBe('質問: これは 何？');
    expect(s.chars).toBeGreaterThan(0);
  });

  it('末尾に続く道具の結果を数える', () => {
    const s = summarizeSend({
      time: 0,
      request: {
        messages: [
          { role: 'user', content: 'q' },
          { role: 'assistant', content: null },
          { role: 'tool', content: 'a' },
          { role: 'tool', content: 'b' },
        ],
      },
    });
    expect(s.added).toBe('道具の結果 2 件');
  });

  it('長い質問は切る', () => {
    const s = summarizeSend(
      { time: 0, request: { messages: [{ role: 'user', content: 'あ'.repeat(10) }] } },
      4,
    );
    expect(s.added).toBe('質問: ああああ…');
  });

  it('壊れた記録でも落ちない', () => {
    expect(summarizeSend(null)).toEqual({ time: '', model: '', messages: 0, chars: 2, added: '' });
    expect(summarizeSend({ time: 'x', request: { messages: 'no' } }).messages).toBe(0);
  });
});

describe('formatTime', () => {
  it('その場の時間帯で年月日と時刻にする', () => {
    const secs = new Date(2026, 10, 29, 9, 5, 7).getTime() / 1000;
    expect(formatTime(secs)).toBe('2026-11-29 09:05:07');
  });
});
