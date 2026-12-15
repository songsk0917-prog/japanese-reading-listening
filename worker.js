export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/analyze" && request.method === "POST") {
      if (!env.AI) {
        return Response.json(
          { error: "Workers AI binding is not configured." },
          { status: 503 }
        );
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "Invalid JSON" }, { status: 400 });
      }

      const text = String(body.text || "").slice(0, 9000);
      const level = String(body.level || "综合").slice(0, 10);

      if (!text.trim()) {
        return Response.json({ error: "Text is required" }, { status: 400 });
      }

      const prompt = `你是一名精通现代日语、日语语料用法、形态学和JLPT N3-N1考试的专业教师。请从真实日语的用词习惯、构词方式、活用规律、助词搭配、惯用表达和句法结构出发分析文章。不得依赖某篇文章的固定词表，不得把连续汉字机械拆成单字，不得为了凑JLPT考点而编造语法。
任务要求：
1. 按原文句子逐句分析，保留原文顺序和标点，每句只对应一个对象。
2. translation：自然准确的中文整句翻译，不逐词硬译。
3. structure：说明句子主干、主题/主语、谓语、宾语/补语、修饰关系、从句连接、助词功能，以及省略成分；区分确定信息和推测。
4. vocabulary：尽可能覆盖有学习价值的完整词汇单位，优先识别复合词、派生词、惯用搭配、动词/形容词活用后的完整词形。例如「働き方」必须作为完整词汇单位，不可拆成「働」「き」「方」。每项给word（原文词形）、reading、meaning（当前语境义）、pos（词性及活用）、base_form（辞书形/基本形）。动词和形容词必须还原辞书形，但word仍保留原文词形。不要把无意义的假名碎片列为词汇。助词和助动词仅在具有学习价值时单独列出，并解释句中功能。可选提供collocation常见搭配。
5. grammar：识别实际出现的语法结构，包括JLPT N3-N1句型、复合助词、接续表达、形式名词、补助动词、授受/被动/使役/可能/敬语等重要结构。不要把普通助词随意标成JLPT考点。每项给pattern、level、explanation（意思、语感、场景）、connection（接续）、example（必须是原文中真实存在的片段）、example_translation（该片段的自然中文翻译）、confusion（易混淆语法的区别；确实存在易混淆项时填写，否则空字符串）。不得为凑数虚构。
6. 如果没有明确JLPT固定句型，grammar可为空数组，但structure仍必须解释真实句法和助词。
7. 不确定的读音、语义或JLPT等级要明确标注待确认，不得猜测。准确性高于数量。
8. 只返回合法JSON，不要Markdown或额外文字。严格使用格式：{"sentences":[{"translation":"自然中文翻译","structure":"句子结构与助词功能","grammar":[{"pattern":"语法结构","level":"N3/N2/N1/非JLPT基础语法/待确认","explanation":"含义、语感、使用场景","connection":"接续方式","example":"原文中的准确片段","example_translation":"该片段的中文翻译","confusion":"易混淆表达及区别；无则空字符串"}],"vocabulary":[{"word":"原文词形","reading":"假名","meaning":"中文义及语境义","pos":"词性及活用形","base_form":"辞书形或基本形","collocation":"常见搭配；无则空字符串"}]}]}。
文章：
${text}`;

      try {
        const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [
            {
              role: "system",
              content: "You are a careful Japanese language tutor. Return valid JSON only and follow the requested schema exactly."
            },
            {
              role: "user",
              content: prompt
            }
          ],
          max_tokens: 4000
        });

        let raw = result.response || result.result || result.output || "";
        raw = String(raw)
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, "")
          .trim();

        const parsed = JSON.parse(raw);

        if (!Array.isArray(parsed.sentences)) {
          throw new Error("Invalid AI response schema");
        }

        return Response.json(parsed, {
          headers: { "Cache-Control": "no-store" }
        });
      } catch (e) {
        return Response.json(
          {
            error: "AI analysis failed",
            detail: String(e.message || e)
          },
          { status: 502 }
        );
      }
    }

    return env.ASSETS.fetch(request);
  }
};
