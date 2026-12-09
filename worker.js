export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyze" && request.method === "POST") {
      if (!env.AI) return Response.json({ error: "Workers AI binding is not configured." }, { status: 503 });
      let body;
      try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
      const text = String(body.text || "").slice(0, 9000);
      const level = String(body.level || "综合").slice(0, 10);
      if (!text.trim()) return Response.json({ error: "Text is required" }, { status: 400 });
      const prompt = `你是一名严谨的日语教师。请针对以下日语文章做${level}级别的学习解析。必须保留原意，不确定时明确写“需结合上下文确认”，不要猜测人名读音。只返回合法JSON，不要Markdown。格式：{"sentences":[{"translation":"自然中文翻译","structure":"主语/主题、谓语、宾语、修饰关系、助词功能；省略成分请标注推测","grammar":[{"pattern":"语法点","explanation":"含义、接续、语感、级别"}],"vocabulary":[{"word":"原文词","reading":"假名","meaning":"中文义","pos":"词性","base_form":"基本形"}]}]}。每个原文句子对应一个对象。词汇优先选有学习价值的词。文章：\n${text}`;
      try {
        const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: "You are a careful Japanese language tutor. Return valid JSON only." }, { role: "user", content: prompt }], max_tokens: 3500 });
        let raw = result.response || result.result || result.output || "";
        raw = String(raw).replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed.sentences)) throw new Error("Invalid AI response schema");
        return Response.json(parsed, { headers: { "Cache-Control": "no-store" } });
      } catch (e) {
        return Response.json({ error: "AI analysis failed", detail: String(e.message || e) }, { status: 502 });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
