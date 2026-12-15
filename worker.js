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
      const prompt = `你是一名精通现代日语、日语语料用法、形态学和JLPT N3-N1考试的专业教师。请从真实日语的用词习惯、构词方式、活用规律、助词搭配、惯用表达和句法结构出发，分析用户提供的文章。不得依赖某一篇文章的固定词表，不得把连续汉字机械拆成单字，不得为了凑JLPT考点而编造语法。

任务要求：
1. 按原文句子逐句分析，保留原文顺序和标点。
2. vocabulary：尽可能覆盖每句有学习价值的完整词汇单位。优先识别复合词、派生词、惯用搭配、动词/形容词活用后的完整词形；例如「働き方」应作为词汇单位，不应拆成「働」「き」「方」。助词和助动词可单独列出，但必须说明其句中功能。每项必须给出原文表记word、准确reading、meaning、pos、base_form；动词和形容词的base_form必须还原为辞书形。不要把词典形误当成原文表记。
3. grammar：识别实际出现的语法结构，包括JLPT N3-N1句型、复合助词、接续表达、形式名词、补助动词、授受/被动/使役/可能/敬语等重要结构。每个语法点必须给pattern、level、explanation、connection、example；example必须截取用户原文中确实存在的片段。只有确实符合该结构时才标注；不要把普通助词随意标成JLPT考点。若没有明确JLPT固定句型，仍需通过structure说明句子结构、助词功能、谓语和修饰关系。
4. structure：说明主题/主语、谓语、宾语/补语、修饰关系、从句连接、助词功能，以及语境中省略的成分；区分确定信息和推测。
5. translation：自然、准确的中文翻译，不逐词硬译。
6. 优先级：准确性高于数量；不确定的读音或语义要明确标记，不得猜测。

只返回合法JSON，不要Markdown，不要额外文字。严格使用格式：{"sentences":[{"translation":"自然中文翻译","structure":"句子结构与助词功能","grammar":[{"pattern":"语法结构","level":"N3/N2/N1/非JLPT基础语法","explanation":"含义、语感、使用限制","connection":"接续方式","example":"原文中的准确片段"}],"vocabulary":[{"word":"原文词形","reading":"假名","meaning":"中文义及语境义","pos":"词性及活用形","base_form":"辞书形或基本形"}]}]}。每个原文句子必须对应一个对象。文章：
${text}`;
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
