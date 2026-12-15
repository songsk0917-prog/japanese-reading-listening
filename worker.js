export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/analyze" && request.method === "POST") {
      if (!env.AI) {
        return Response.json({ error: "Cloudflare Workers AI binding（AI）尚未配置。" }, { status: 503 });
      }

      let body;
      try { body = await request.json(); }
      catch { return Response.json({ error: "请求内容不是有效 JSON。" }, { status: 400 }); }

      const text = String(body.text || "").slice(0, 12000);
      const level = String(body.level || "综合").slice(0, 10);
      if (!text.trim()) return Response.json({ error: "请先输入日语内容。" }, { status: 400 });

      const prompt = `你是一位严谨的日语教师，面向中文母语的 JLPT ${level} 学习者。
请把下面日语按原文句子顺序分析。不要编造读音；人名、地名、多音词不确定时写“需结合上下文确认”。
只输出合法 JSON，不要 Markdown、不要代码围栏。严格使用以下结构：
{
 "sentences":[
  {
   "translation":"自然准确的简体中文翻译",
   "structure":"主题/主语、谓语、宾语、修饰关系、助词作用；省略主语请标注可能性而非断言",
   "grammar":[{"pattern":"原文语法形式","level":"N3/N2/N1/非JLPT固定考点","explanation":"含义、语感、使用场景","connection":"接续规则","example":"来自原句的短例"}],
   "vocabulary":[{"word":"原文中连续出现的词","reading":"平假名","meaning":"中文词义","pos":"词性","base_form":"基本形"}]
  }
 ]
}
要求：sentences 数组必须与输入句子一一对应；词汇只选有学习价值的项目；语法说明清楚区分相似表达；翻译不得遗漏信息。
原文句子列表：${JSON.stringify(Array.isArray(body.sentences) ? body.sentences : [])}
原文全文：
${text}`;

      try {
        const model = env.AI_MODEL || "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
        const result = await env.AI.run(model, {
          messages: [
            { role: "system", content: "Return valid JSON only. You are a careful Japanese language tutor." },
            { role: "user", content: prompt }
          ],
          max_tokens: 7000,
          temperature: 0.2
        });

        let raw = result?.response ?? result?.result ?? result?.output ?? result?.choices?.[0]?.message?.content ?? "";
        raw = String(raw).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
        const first = raw.indexOf("{");
        const last = raw.lastIndexOf("}");
        if (first >= 0 && last > first) raw = raw.slice(first, last + 1);
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed.sentences)) throw new Error("AI 返回缺少 sentences 数组");
        return Response.json(parsed, {
          headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
        });
      } catch (error) {
        return Response.json({
          error: "AI 分析失败，请稍后重试。",
          detail: String(error?.message || error).slice(0, 500)
        }, { status: 502 });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
