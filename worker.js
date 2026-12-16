const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_SENTENCES = 45;
const MAX_SENTENCE = 1200;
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
function makePrompt(items, level) {
  return `你是专业的现代日语语言分析系统，学习目标等级为 ${level}。只分析输入句子，不补写上下文。
必须逐项输出输入中的全局 sentence_index 与 source_sentence，保持原样、顺序和数量，不得遗漏或合并。
1.translation：完整自然中文整句翻译，不得逐词拼接。
2.structure：解释主干、修饰关系、从句、助词、时态语态、补助动词及省略；无法判断主语要说明。
3.vocabulary：尽可能覆盖原文中有学习价值的完整词汇、复合词、惯用搭配及有意义的活用形式；不要把一个完整词拆成单个汉字，也不要把助词等功能成分误列为普通词汇。word 必须是原文真实连续子串；reading 必须只使用平假名或片假名，不得使用罗马音、汉字或中文，不确定读音时返回空字符串；结合整句上下文判断多音词读音。给词性、辞书形、语境词义、搭配。JLPT等级不确定写待确认。
4.grammar：列原句实际出现的重要句型、复合助词、形式名词、补助动词、活用及句法关系。提供明确接续规则、语感、原文连续片段和片段翻译。无可靠JLPT等级写待确认。不要提供易混淆表达。应同时识别固定句型与依赖上下文的语法功能，不要只搜索固定字符串。
5.不得把目标等级当成词汇等级；不确定就标待确认，不得编造。
严格 JSON，不要 Markdown。
输入：${JSON.stringify(items)}
只返回：{"sentences":[{"sentence_index":0,"source_sentence":"原文","translation":"","structure":"","vocabulary":[{"word":"","reading":"","meaning":"","pos":"","base_form":"","collocation":"","jlpt_level":"待确认"}],"grammar":[{"pattern":"","level":"待确认","explanation":"","connection":"","example":"原文连续片段","example_translation":""}]}]}`;
}
async function analyzeChunk(env, items, level) {
  const result = await env.AI.run(MODEL, {
    messages: [
      { role: "system", content: "Return valid JSON only. Preserve every sentence_index and source_sentence exactly. Do not invent source examples. For every vocabulary reading, output Japanese kana only; if uncertain, output an empty string. Analyze word boundaries and grammar from the full sentence context, not a fixed keyword list." },
      { role: "user", content: makePrompt(items, level) }
    ],
    max_tokens: 5000,
    temperature: 0.1
  });
  const content = result?.response ?? result?.result ?? result?.output ?? result?.choices?.[0]?.message?.content ?? "";
  const raw = stripFences(typeof content === "string" ? content : JSON.stringify(content));
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { throw new Error("AI_JSON_PARSE: " + cleanString(e?.message || String(e), 200)); }
  if (!parsed || !Array.isArray(parsed.sentences)) throw new Error("AI_JSON_SHAPE: 缺少 sentences 数组");
  return parsed.sentences;
}

function normalizeKanaReading(value) {
  const raw = cleanString(value, 80).replace(/[\s　]/g, "");
  if (!raw || !/^[ぁ-ゖァ-ヶー]+$/.test(raw)) return "";
  return raw.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

function normalizeSentence(ai, source) {
  const echoed = cleanString(ai?.source_sentence, MAX_SENTENCE);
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
      reading: normalizeKanaReading(v?.reading),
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
      example_translation: cleanString(g?.example_translation, 350)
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
      const supplied = Array.isArray(body.sentences) ? body.sentences.map(s => typeof s === "string" ? s.trim() : "") : [];
      if (!text) return Response.json({ error: "Text is required" }, { status: 400 });
      const sentences = supplied.length ? supplied : text.split(/(?<=[。！？!?])/).map(s => s.trim()).filter(Boolean);
      if (sentences.some(s => !s || s.length > MAX_SENTENCE)) return Response.json({ error: `每句必须为 1–${MAX_SENTENCE} 个字符，请检查文章切句。` }, { status: 413 });
      if (sentences.length > MAX_SENTENCES) return Response.json({ error: `最多分析 ${MAX_SENTENCES} 句，请分批输入。` }, { status: 413 });
      if (sentences.some(s => !text.includes(s))) return Response.json({ error: "句子列表与原文不一致，请重新分析。" }, { status: 400 });
      const output = new Array(sentences.length);
      const warnings = [];
      let calls = 0;
      const process = async items => {
        let response;
        try { calls++; response = await analyzeChunk(env, items, level); }
        catch (error) {
          const msg = String(error?.message || error);
          if (/^AI_JSON_(PARSE|SHAPE):/.test(msg) && items.length > 1) {
            const mid = Math.ceil(items.length / 2);
            await process(items.slice(0, mid)); await process(items.slice(mid)); return;
          }
          if (/^AI_JSON_(PARSE|SHAPE):/.test(msg) && items.length === 1) {
            const x = items[0]; output[x.sentence_index] = { source_sentence:x.source_sentence, translation:"", structure:"", vocabulary:[], grammar:[], status:"invalid_ai_json" };
            warnings.push(`第 ${x.sentence_index+1} 句 AI 输出格式异常`); return;
          }
          throw error;
        }
        const byIndex = new Map();
        for (const row of response) { const n=Number(row?.sentence_index); if(Number.isInteger(n)&&!byIndex.has(n))byIndex.set(n,row); }
        for (const item of items) {
          const row=byIndex.get(item.sentence_index);
          if(!row || cleanString(row.source_sentence,MAX_SENTENCE)!==item.source_sentence) {
            output[item.sentence_index]={source_sentence:item.source_sentence,translation:"",structure:"",vocabulary:[],grammar:[],status:"missing"};
            warnings.push(`第 ${item.sentence_index+1} 句未能取得对应 AI 结果`);
          } else {
            output[item.sentence_index]=normalizeSentence(row,item.source_sentence);
            if(output[item.sentence_index].status!=="ok")warnings.push(`第 ${item.sentence_index+1} 句翻译或分析不完整`);
          }
        }
      };
      try {
        const indexed=sentences.map((source_sentence,sentence_index)=>({sentence_index,source_sentence}));
        for(let i=0;i<indexed.length;i+=CHUNK_SIZE) await process(indexed.slice(i,i+CHUNK_SIZE));
        return Response.json({ schema_version:"3.1", model:MODEL, sentence_count:sentences.length, ai_calls:calls, sentences:output, warnings }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: "AI analysis failed", detail: cleanString(error?.message || String(error), 500), model: MODEL, completed_sentences: output.length, ai_calls: calls }, { status: 502, headers: { "Cache-Control": "no-store" } });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
