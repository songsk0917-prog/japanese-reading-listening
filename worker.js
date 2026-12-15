const MODEL = "@cf/meta/llama-3.1-8b-instruct";
const MAX_SENTENCES = 45;
const MAX_TEXT = 7000;
const MAX_SENTENCE = 1200;
const CHUNK_SIZE = 4;

function cleanString(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function stripFences(raw) {
  const s = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
}
function normalizeLevel(value, allowed) {
  const v = cleanString(value, 30).toUpperCase();
  return allowed.has(v) ? v : "待确认";
}
function makePrompt(items, level) {
  return `你是专业的现代日语语言分析系统，学习目标等级为 ${level}。只分析给定句子，不补写上下文。

输入是 JSON 数组，每项都有全局 sentence_index 和 source_sentence。必须逐项输出，保持相同 sentence_index 和 source_sentence；不得重排、合并、拆分或遗漏。即使两句文字相同，也必须按不同序号分别输出。

核心规则：
1. translation 必须是完整、自然、符合中文习惯的整句译文，不得用逐词释义拼接或臆测原文信息。歧义保留中性表达，并在 structure 说明。
2. structure 解释句子主干、修饰关系、从句、助词、时态语态、补助动词及省略成分；无法确定省略主语时明确说明。
3. vocabulary 只列原文中真实连续出现、值得学习的完整词汇单位，包括复合词、派生词、惯用搭配及有意义的活用词形。禁止把「っ」「て」「た」等碎片作为普通词条。word 必须逐字出现在 source_sentence 中。reading 不确定则留空；base_form 不确定则留空；JLPT 等级不确定必须为「待确认」，不可把目标等级当成词汇等级。
4. grammar 只列原句实际出现的结构，包括固定句型、复合助词、形式名词、补助动词、重要活用、被动/使役/可能/授受/敬语等。没有固定 JLPT 考点时可说明基础句法，但不可虚构 JLPT 等级。
5. grammar.example 必须是 source_sentence 中逐字连续出现的片段；example_translation 必须翻译该片段。没有可靠片段就不要输出该项。
6. 不确定就留空或标待确认，准确性优先于数量。输出严格 JSON，不要 Markdown。

输入项目：
${JSON.stringify(items)}

只返回以下结构：
{"sentences":[{"sentence_index":0,"source_sentence":"必须原样复制输入","translation":"","structure":"","vocabulary":[{"word":"","reading":"","meaning":"","pos":"","base_form":"","collocation":"","jlpt_level":"待确认"}],"grammar":[{"pattern":"","level":"待确认","explanation":"","connection":"","example":"","example_translation":"","confusion":""}]}]}
每项必须有 sentence_index、source_sentence、translation、structure、vocabulary、grammar。没有可确认内容时，词汇或语法使用空数组。`;
}
async function analyzeChunk(env, items, level, countCall) {
  countCall();
  const result = await env.AI.run(MODEL, {
    messages: [
      { role: "system", content: "Return valid JSON only. Preserve every sentence_index and source_sentence exactly. Be conservative; never invent source text." },
      { role: "user", content: makePrompt(items, level) }
    ],
    max_tokens: 4200,
    temperature: 0.1
  });
  const raw = stripFences(result?.response ?? result?.result ?? result?.output ?? "");
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (error) { throw new Error("AI_JSON_PARSE: " + cleanString(error?.message || String(error), 200)); }
  if (!parsed || !Array.isArray(parsed.sentences)) throw new Error("AI_JSON_SHAPE: AI 响应缺少 sentences 数组");
  return parsed.sentences;
}
function normalizeSentence(ai, source) {
  const echoed = cleanString(ai?.source_sentence, MAX_SENTENCE);
  if (echoed !== source) return { source_sentence: source, translation: "", structure: "", vocabulary: [], grammar: [], status: "source_mismatch" };
  const vocabulary = (Array.isArray(ai?.vocabulary) ? ai.vocabulary : []).map(v => {
    const word = cleanString(v?.word, 80);
    if (!word || !source.includes(word)) return null;
    const pos = cleanString(v?.pos, 80);
    if (/^[ってたぁぃぅぇぉー]$/.test(word) && !/助詞|助動詞|文法/.test(pos)) return null;
    return {
      word, reading: cleanString(v?.reading, 80), meaning: cleanString(v?.meaning, 300), pos,
      base_form: cleanString(v?.base_form, 80), collocation: cleanString(v?.collocation, 200),
      jlpt_level: normalizeLevel(v?.jlpt_level, new Set(["N1", "N2", "N3", "N4", "N5", "待确认"]))
    };
  }).filter(Boolean);
  const grammar = (Array.isArray(ai?.grammar) ? ai.grammar : []).map(g => {
    const pattern = cleanString(g?.pattern, 100), example = cleanString(g?.example, 300);
    if (!pattern || !example || !source.includes(example)) return null;
    return {
      pattern,
      level: normalizeLevel(g?.level, new Set(["N1", "N2", "N3", "N4", "N5", "非JLPT基础语法", "待确认"])),
      explanation: cleanString(g?.explanation, 700), connection: cleanString(g?.connection, 250), example,
      example_translation: cleanString(g?.example_translation, 350), confusion: cleanString(g?.confusion, 350)
    };
  }).filter(Boolean);
  return {
    source_sentence: source, translation: cleanString(ai?.translation, 800), structure: cleanString(ai?.structure, 1000),
    vocabulary, grammar, status: cleanString(ai?.translation) ? "ok" : "incomplete"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyze" && request.method === "POST") {
      if (!env.AI) return Response.json({ error: "Workers AI binding is not configured." }, { status: 503 });
      let body;
      try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
      const rawText = typeof body.text === "string" ? body.text.trim() : "";
      if (!rawText) return Response.json({ error: "Text is required" }, { status: 400 });
      if (rawText.length > MAX_TEXT) return Response.json({ error: `文章超过 ${MAX_TEXT} 字符，请分段分析。` }, { status: 413 });
      if (Array.isArray(body.sentences) && body.sentences.length > MAX_SENTENCES) return Response.json({ error: `最多分析 ${MAX_SENTENCES} 句，请分段输入。` }, { status: 413 });
      const text = cleanString(rawText, MAX_TEXT);
      const level = cleanString(body.level || "综合", 10);
      const supplied = Array.isArray(body.sentences) ? body.sentences.map(s => typeof s === "string" ? s.trim() : "") : [];
      const sentences = supplied.length ? supplied : text.split(/(?<=[。！？!?])/).map(s => s.trim()).filter(Boolean);
      if (!sentences.length) return Response.json({ error: "没有识别到可分析的句子。" }, { status: 400 });
      if (sentences.length > MAX_SENTENCES) return Response.json({ error: `最多分析 ${MAX_SENTENCES} 句，请分段输入。` }, { status: 413 });
      if (sentences.some(s => !s || s.length > MAX_SENTENCE)) return Response.json({ error: `每句必须为 1–${MAX_SENTENCE} 个字符。请将超长句拆分后再分析。` }, { status: 413 });
      if (sentences.some(s => !text.includes(s))) return Response.json({ error: "句子列表与原文不一致，请重新分析。" }, { status: 400 });

      const output = new Array(sentences.length);
      const warnings = [];
      let calls = 0;
      const countCall = () => { calls++; };
      async function processItems(items) {
        let response;
        try {
          response = await analyzeChunk(env, items, level, countCall);
        } catch (error) {
          const message = String(error?.message || error);
          // If a multi-sentence response was truncated or malformed, retry as smaller batches.
          // Do not recursively retry provider/quota/network failures.
          if (/^AI_JSON_(PARSE|SHAPE):/.test(message) && items.length > 1) {
            const middle = Math.ceil(items.length / 2);
            await processItems(items.slice(0, middle));
            await processItems(items.slice(middle));
            return;
          }
          if (/^AI_JSON_(PARSE|SHAPE):/.test(message) && items.length === 1) {
            const item = items[0];
            output[item.sentence_index] = { source_sentence: item.source_sentence, translation: "", structure: "", vocabulary: [], grammar: [], status: "invalid_ai_json" };
            warnings.push(`第 ${item.sentence_index + 1} 句 AI 输出格式异常，未显示不可靠结果`);
            return;
          }
          throw error;
        }
        const byIndex = new Map();
        for (const row of response) {
          const index = Number(row?.sentence_index);
          if (Number.isInteger(index) && !byIndex.has(index)) byIndex.set(index, row);
        }
        for (const item of items) {
          const matched = byIndex.get(item.sentence_index);
          if (!matched || cleanString(matched.source_sentence, MAX_SENTENCE) !== item.source_sentence) {
            output[item.sentence_index] = { source_sentence: item.source_sentence, translation: "", structure: "", vocabulary: [], grammar: [], status: "missing" };
            warnings.push(`第 ${item.sentence_index + 1} 句未能取得对应 AI 结果`);
          } else {
            const normalized = normalizeSentence(matched, item.source_sentence);
            output[item.sentence_index] = normalized;
            if (normalized.status !== "ok") warnings.push(`第 ${item.sentence_index + 1} 句整句翻译缺失`);
          }
        }
      }
      try {
        const indexed = sentences.map((source_sentence, sentence_index) => ({ sentence_index, source_sentence }));
        for (let i = 0; i < indexed.length; i += CHUNK_SIZE) await processItems(indexed.slice(i, i + CHUNK_SIZE));
        return Response.json({ schema_version: "2.1", model: MODEL, sentence_count: sentences.length, ai_calls: calls, sentences: output, warnings }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: "AI analysis failed", detail: cleanString(error?.message || String(error), 500), completed_sentences: output.filter(Boolean).length, ai_calls: calls }, { status: 502, headers: { "Cache-Control": "no-store" } });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
