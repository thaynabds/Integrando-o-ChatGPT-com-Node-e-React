// Testes da API do chat (node --test testes/*.test.mjs). O Gemini é simulado: nenhuma chave nem cota é usada.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

process.env.VERCEL = "1"; // não abre a porta 3001 ao importar o server
delete process.env.GEMINI_API_KEY;

const { default: app } = await import("../server.js");
const { conteudos, textoDoEvento } = await import("../services/chat.service.js");

const fetchReal = globalThis.fetch;
let respostaGemini = null;
let pedidosGemini = [];
globalThis.fetch = async (url, opcoes) => {
  if (String(url).startsWith("https://generativelanguage.googleapis.com/")) {
    pedidosGemini.push({ url: String(url), opcoes });
    return respostaGemini();
  }
  return fetchReal(url, opcoes);
};

let base;
let servidor;
before(async () => {
  servidor = app.listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => servidor.close());
beforeEach(() => {
  pedidosGemini = [];
  delete process.env.GEMINI_API_KEY;
});

const postar = (caminho, corpo) =>
  fetchReal(base + caminho, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });

test("página inicial responde online e avisa quando falta a chave", async () => {
  const r = await fetchReal(base + "/");
  const dados = await r.json();
  assert.equal(r.status, 200);
  assert.equal(dados.status, "online");
  assert.match(dados.gemini, /GEMINI_API_KEY nao configurada/);
});

test("pedido sem lista de mensagens volta 400 e não chama o Gemini", async () => {
  for (const corpo of [{}, { messages: "oi" }, { messages: [] }]) {
    assert.equal((await postar("/api/chat", corpo)).status, 400);
  }
  assert.equal(pedidosGemini.length, 0);
});

test("sem a chave o chat volta 503, sem chamar o Gemini", async () => {
  const r = await postar("/api/chat", { messages: [{ role: "user", content: "oi" }] });
  assert.equal(r.status, 503);
  assert.equal(pedidosGemini.length, 0);
});

test("com a chave, devolve o texto do Gemini e manda a chave no cabeçalho, nunca na URL", async () => {
  process.env.GEMINI_API_KEY = "chave-de-teste";
  respostaGemini = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Olá!" }] } }] }), { status: 200 });
  const r = await postar("/api/chat", { messages: [{ role: "user", content: "oi" }] });
  assert.deepEqual(await r.json(), { reply: "Olá!" });
  assert.equal(pedidosGemini[0].opcoes.headers["x-goog-api-key"], "chave-de-teste");
  assert.ok(!pedidosGemini[0].url.includes("chave-de-teste"));
});

test("cota estourada no Gemini vira 429 para o front-end", async () => {
  process.env.GEMINI_API_KEY = "chave-de-teste";
  respostaGemini = () => new Response("limite", { status: 429 });
  const r = await postar("/api/chat", { messages: [{ role: "user", content: "oi" }] });
  assert.equal(r.status, 429);
});

test("histórico: junta mensagens seguidas do mesmo papel, ignora vazias e não começa pelo assistente", () => {
  const itens = conteudos([
    { role: "assistant", content: "boas-vindas" },
    { role: "user", content: "a" },
    { role: "user", content: "b" },
    { role: "user", content: "   " },
    { role: "assistant", content: "c" },
  ]);
  assert.deepEqual(itens, [
    { role: "user", parts: [{ text: "a\nb" }] },
    { role: "model", parts: [{ text: "c" }] },
  ]);
});

test("stream: lê o texto de cada evento e ignora o resto", () => {
  assert.equal(textoDoEvento('data: {"candidates":[{"content":{"parts":[{"text":"oi"}]}}]}'), "oi");
  assert.equal(textoDoEvento("data: [DONE]"), "");
  assert.equal(textoDoEvento("data: {quebrado"), "");
  assert.equal(textoDoEvento(": comentário"), "");
});
