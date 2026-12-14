// Kuromoji runs in a dedicated Web Worker so dictionary parsing does not freeze the page.
self.importScripts('https://unpkg.com/kuromoji@0.1.2/build/kuromoji.js');
let tokenizer = null;
kuromoji.builder({ dicPath: 'https://unpkg.com/kuromoji@0.1.2/dict/' }).build((err, instance) => {
  if (err) { self.postMessage({ type: 'init-error', message: String(err) }); return; }
  tokenizer = instance;
  self.postMessage({ type: 'ready' });
});
self.onmessage = event => {
  const data = event.data || {};
  if (data.type !== 'tokenize' || !tokenizer) return;
  try { self.postMessage({ type: 'tokens', id: data.id, tokens: tokenizer.tokenize(String(data.text || '')) }); }
  catch (error) { self.postMessage({ type: 'token-error', id: data.id, message: String(error) }); }
};
