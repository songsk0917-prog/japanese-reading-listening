const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_SENTENCES = 45;
const MAX_TEXT = 7000;
const CHUNK_SIZE = 4;

function cleanString(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function stripFences(raw) {
  let s = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
}
function normalizeLevel(value, allowed) {
  const v = cleanString(value, 30).toUpperCase();
  return allowed.has(v) ? v : "待确认";
}
function makePrompt(sentences, level) {
  return `你是专业的现代日语语言分析系统，学习目标等级为 ${level}。只分析给定的句子，不要补写上下文。

核心规则：
1. 翻译必须是完整、自然、符合中文习惯的整句译文。不得用逐词释义拼接，不得臆测原文没有的信息；存在歧义时在译文中保留合理中性表达，并在 structure 说明歧义。
2. structure 解释句子主干、修饰关系、从句、助词作用、时态语态、补助动词和省略成分。不能确定省略主语时明确说无法仅凭本句确定。
3. vocabulary 只列原文中真实连续出现、值得学习的完整词汇单位，包括复合词、派生词、惯用搭配及有意义的活用词形。禁止把「っ」「て」「た」等碎片作为普通词条。word 必须逐字出现在 source_sentence 中。reading 不确定则留空。base_form 尽量给辞书形；不确定则留空。JLPT 等级不确定必须为「待确认」，不可把目标等级当作词汇等级。
4. grammar 只列原句实际出现的结构，包括固定句型、复合助词、形式名词、补助动词、重要活用、被动/使役/可能/授受/敬语等。即使没有固定 JLPT 考点，也可说明基础句法，但不可虚构 JLPT 等级。level 只能是 N1/N2/N3/N4/N5/非JLPT基础语法/待确认。
5. grammar.example 必须是 source_sentence 中逐字连续出现的片段；example_translation 必须翻译该片段，不得拿整句冒充局部例句。没有可靠片段则不要输出该项。
6. 不确定就留空或标待确认，准确性优先于数量。输出严格 JSON，不要 Markdown。

输入句子：
${JSON.stringify(sentences)}

只返回：{"sentences":[{"sentence_index":0,"source_sentence":"必须原样复制对应输入句","translation":"","structure":"","vocabulary":[{"word":"","reading":"","meaning":"","pos":"","base_form":"","collocation":"","jlpt_level":"待确认"}],"grammar":[{"pattern":"","level":"待确认","explanation":"","connection":"","example":"","example_translation":"","confusion":""}]}]}
每一项必须包含 sentence_index（与输入完全一致）和 source_sentence（逐字原样复制）。数组必须与输入句子数量、顺序完全一致，不得遗漏。`;
}
async function analyzeChunk(env, sentences, level) {
  const result = await env.AI.run(MODEL, {
    messages: [
      { role: "system", content: "Return valid JSON only. Be conservative. Every source example and vocabulary surface must be verbatim from the supplied sentence." },
      { role: "user", content: makePrompt(sentences, level) }
    ],
    max_tokens: 4200,
    temperature: 0.1
  });
  const content = result?.response ?? result?.result ?? result?.output ?? result?.choices?.[0]?.message?.content ?? "";
  const raw = stripFences(typeof content === "string" ? content : JSON.stringify(content));
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.sentences)) throw new Error("AI 响应缺少 sentences 数组");
  return parsed.sentences;
}
function normalizeSentence(ai, source) {
  const echoed = cleanString(ai?.source_sentence, 600);
  // Never allow a shifted/mismatched response to be attached to another source sentence.
  if (echoed !== source) {
    return { source_sentence: source, translation: "", structure: "", vocabulary: [], grammar: [], status: "source_mismatch" };
  }
  const vocabulary = (Array.isArray(ai?.vocabulary) ? ai.vocabulary : []).map(v => {
    const word = cleanString(v?.word, 80);
    if (!word || !source.includes(word)) return null;
    const pos = cleanString(v?.pos, 80);
    if (/^[ってたぁぃぅぇぉー]$/.test(word) && !/助詞|助動詞|文法/.test(pos)) return null;
    return {
      word,
      reading: cleanString(v?.reading, 80),
      meaning: cleanString(v?.meaning, 300),
      pos,
      base_form: cleanString(v?.base_form, 80),
      collocation: cleanString(v?.collocation, 200),
      jlpt_level: normalizeLevel(v?.jlpt_level, new Set(["N1", "N2", "N3", "N4", "N5", "待确认"]))
    };
  }).filter(Boolean);
  const grammar = (Array.isArray(ai?.grammar) ? ai.grammar : []).map(g => {
    const pattern = cleanString(g?.pattern, 100);
    const example = cleanString(g?.example, 300);
    // Example must be an exact continuous substring. Otherwise omit the grammar item.
    if (!pattern || !example || !source.includes(example)) return null;
    return {
      pattern,
      level: normalizeLevel(g?.level, new Set(["N1", "N2", "N3", "N4", "N5", "非JLPT基础语法", "待确认"])),
      explanation: cleanString(g?.explanation, 700),
      connection: cleanString(g?.connection, 250),
      example,
      example_translation: cleanString(g?.example_translation, 350),
      confusion: cleanString(g?.confusion, 350)
    };
  }).filter(Boolean);
  return {
    source_sentence: source,
    translation: cleanString(ai?.translation, 800),
    structure: cleanString(ai?.structure, 1000),
    vocabulary,
    grammar,
    status: cleanString(ai?.translation) ? "ok" : "incomplete"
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
      if (rawText.length > MAX_TEXT) return Response.json({ error: `文章超过 ${MAX_TEXT} 字符，请分段分析。` }, { status: 413 });
      const text = cleanString(rawText, MAX_TEXT);
      const level = cleanString(body.level || "综合", 10);
      const supplied = Array.isArray(body.sentences) ? body.sentences.slice(0, MAX_SENTENCES).map(s => cleanString(String(s), 600)).filter(Boolean) : [];
      if (!text) return Response.json({ error: "Text is required" }, { status: 400 });
      const sentences = supplied.length ? supplied : text.split(/(?<=[。！？!?])/).map(s => s.trim()).filter(Boolean);
      if (sentences.some(s => !s || s.length > 1200)) return Response.json({ error: "每句必须为 1–1200 个字符，请检查文章切句。" }, { status: 413 });
      if (sentences.length > MAX_SENTENCES) return Response.json({ error: `最多分析 ${MAX_SENTENCES} 句，请分批输入。` }, { status: 413 });
      if (sentences.some(s => !text.includes(s))) return Response.json({ error: "句子列表与原文不一致，请重新分析。" }, { status: 400 });
      const output = [];
      const warnings = [];
      let calls = 0;
      try {
        for (let i = 0; i < sentences.length; i += CHUNK_SIZE) {
          const chunk = sentences.slice(i, i + CHUNK_SIZE).map((source_sentence, offset) => ({ sentence_index: i + offset, source_sentence }));
          const response = await analyzeChunk(env, chunk, level);
          calls++;
          // Match by exact echoed sentence, not array position alone.
          const byIndex = new Map();
          for (const row of response) {
            const index = Number(row?.sentence_index);
            if (Number.isInteger(index) && !byIndex.has(index)) byIndex.set(index, row);
          }
          for (const item of chunk) {
            const source = item.source_sentence;
            const matched = byIndex.get(item.sentence_index);
            if (!matched || cleanString(matched.source_sentence, 600) !== source) {
              output.push({ source_sentence: source, translation: "", structure: "", vocabulary: [], grammar: [], status: "missing" });
              warnings.push(`第 ${output.length} 句未能取得对应 AI 结果`);
            } else {
              const normalized = normalizeSentence(matched, source);
              output.push(normalized);
              if (normalized.status !== "ok") warnings.push(`第 ${output.length} 句分析不完整`);
            }
          }
        }
        return Response.json({
          schema_version: "2.0",
          model: MODEL,
          sentence_count: sentences.length,
          ai_calls: calls,
          sentences: output,
          warnings
        }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: "AI analysis failed", detail: cleanString(error?.message || String(error), 500), model: MODEL, completed_sentences: output.length, ai_calls: calls }, { status: 502, headers: { "Cache-Control": "no-store" } });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
