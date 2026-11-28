#!/usr/bin/env node
// H-17 の試作: OpenRouter のストリーミング応答で、道具呼び出しの断片を OpenAI と同じ方式で連結できるか。
//
// 使い方: node tools/measure/openrouter_stream.mjs [model=openai/gpt-4o-mini]
// API キーは環境変数 OPENROUTER_API_KEY か ~/.config/megane/openrouter_key から読む。キーは出力しない。
// 送るのは架空の短い質問と道具の定義だけで、リポジトリの内容は送らない。

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const model = process.argv[2] || 'openai/gpt-4o-mini';

function apiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  try {
    return readFileSync(join(homedir(), '.config', 'megane', 'openrouter_key'), 'utf8').trim();
  } catch {
    return '';
  }
}

const key = apiKey();
if (!key) {
  console.error('API キーが見つからない（OPENROUTER_API_KEY か ~/.config/megane/openrouter_key）');
  process.exit(2);
}

const tools = [
  {
    type: 'function',
    function: {
      name: 'call_hierarchy',
      description: '関数の呼び出し元または呼び出し先を返す',
      parameters: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: '関数名' },
          direction: { type: 'string', enum: ['incoming', 'outgoing'] },
          depth: { type: 'integer', minimum: 1, maximum: 5 },
        },
        required: ['symbol', 'direction'],
      },
    },
  },
];

const body = {
  model,
  stream: true,
  tools,
  tool_choice: 'required',
  provider: { require_parameters: true },
  messages: [
    { role: 'system', content: 'You are a code reading assistant. Use the tool to answer.' },
    { role: 'user', content: 'charge_card はどこから呼ばれていますか？深さ2で調べてください。' },
  ],
};

const started = Date.now();
const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
console.log(`model=${model} http=${res.status}`);
if (!res.ok || !res.body) {
  console.log((await res.text()).slice(0, 500));
  process.exit(1);
}

// OpenAI 方式の連結: choices[0].delta.tool_calls[i] を index ごとに集め、arguments を文字列連結する
const calls = new Map();
let chunks = 0;
let toolChunks = 0;
let finish = null;
let buffer = '';
const decoder = new TextDecoder();
for await (const part of res.body) {
  buffer += decoder.decode(part, { stream: true });
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line.startsWith('data:')) continue; // ": OPENROUTER PROCESSING" などのコメント行は飛ばす
    const data = line.slice(5).trim();
    if (data === '[DONE]') continue;
    const json = JSON.parse(data);
    chunks += 1;
    const choice = json.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    for (const tc of choice.delta?.tool_calls ?? []) {
      toolChunks += 1;
      const cur = calls.get(tc.index) ?? { id: null, name: null, args: '' };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name = tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      calls.set(tc.index, cur);
    }
  }
}

console.log(`chunks=${chunks} tool_call_chunks=${toolChunks} finish_reason=${finish} ms=${Date.now() - started}`);
for (const [index, c] of calls) {
  let parsed = 'PARSE_ERROR';
  try {
    parsed = JSON.stringify(JSON.parse(c.args));
  } catch {
    // 連結した arguments が JSON として読めない
  }
  console.log(`call[${index}] id=${c.id ? 'あり' : 'なし'} name=${c.name} args=${parsed}`);
}
console.log(calls.size > 0 && finish === 'tool_calls' ? 'RESULT=OK' : 'RESULT=NG');
