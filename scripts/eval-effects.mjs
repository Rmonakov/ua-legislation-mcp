#!/usr/bin/env node
// Офлайн-перевірка check_amendment_effects (наслідки змін: хто посилається на елементи, які проєкт виключає, перенумеровує чи
// викладає наново) на списку справ — для воріт (scripts/gate.mjs). До порталу НЕ звертається: перелік документів, зв'язки
// links.csv, довідники, картки й тексти — лише з кешу сервера. Пов'язаний акт, якого в кеші немає, позначено «бракує кешу».
//
//   node scripts/eval-effects.mjs --json --cases <список.json> [--src <тека з кодом>] [--shard 1/3]
//
// Друкує в stdout один JSON: для кожної справи — змінювані елементи, знайдені посилання на них, повнота перегляду і зміни,
// наслідків яких не перевірено. Формат списку — у scripts/lib/offline.mjs (поле "amendments").
// У результаті є уривки текстів справ, тож зберігайте його поза репозиторієм.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { actFailure, openForCases, option, readCases, readInput, shorten as short, textHash } from './lib/offline.mjs';

/**
 * Скільки пов'язаних актів переглядати на один змінюваний (акти з кешу — першими). Людині сервер переглядає до 15, але це довго,
 * а знахідок майже не додає. Замір 16.12.2026 на 609 справах: до 15 — переглянуто 1624 акти і знайдено 560 посилань,
 * до 3 — 629 актів і 559 посилань.
 */
export const LINKED_ACTS = 3;

/** Відповідь інструмента, як її бачить людина (effectsView), — списками, які зручно порівнювати. */
export function effectsItems(view, applied = []) {
  const targets = [];
  const hits = [];
  const acts = [];
  for (const a of view.acts) {
    const l = a.linked;
    const failed = (message) => actFailure({ error: message }) === 'failed';
    acts.push({
      nreg: a.nreg,
      edition: a.edition,
      state: a.notChecked ? (a.notChecked.startsWith('error: ') ? (failed(a.notChecked) ? 'failed' : 'offline') : 'not_checked') : 'checked',
      problem: short(a.notChecked || l?.errors.find((e) => failed(e.message))?.message, 200),
      eligible: l?.eligible ?? 0,
      reviewed: (l?.reviewed || []).map((r) => `${r.nreg}@${r.edition}`),
      overLimit: l?.overLimit.length ?? 0,
      offline: (l?.errors || []).filter((e) => !failed(e.message)).length,
      failed: (l?.errors || []).filter((e) => failed(e.message)).length,
    });
    for (const t of a.targets) {
      const target = { line: t.line, n: t.instruction, nreg: a.nreg, kind: t.kind, eId: t.eId, newLabel: t.newLabel, element: short(t.element, 160) };
      // none — «посилань не знайдено» як висновок: переглянуто всі акти повного переліку.
      targets.push({ ...target, edition: a.edition, hits: t.hits.length, none: !t.hits.length && a.complete });
      for (const h of t.hits) hits.push({ ...target, self: h.self, source: h.nreg, edition: h.edition, where: h.where, quote: short(h.snippet, 300), hash: textHash(h.snippet) });
    }
  }
  return {
    targets,
    hits,
    acts,
    // У версіях до 16.12.2026 цього переліку у відповіді немає.
    unverified: (view.unverified || []).map((u) => ({ line: u.line, nreg: u.nreg, element: short(u.element, 220), status: u.status })),
    annexed: view.annexed || 0,
    applied, // рядки змін, які сервер застосував: їхні зникнення з переліку неперевірених пояснено
  };
}

/** Справи зі списку → {tool, indexDate, indexFile, linksDate, cases: [{id, targets, hits, acts, unverified, …} | {id, error}]}. */
export async function evaluateCases(cases, { mod, client, index, dicts, links }) {
  const { checkAmendmentEffects, effectsView } = await mod('amendment-effects.js');
  const out = [];
  for (const c of cases) {
    try {
      const text = c.changes.map((f) => readInput(f).text).join('\n');
      const res = await checkAmendmentEffects({ text, date: c.date || null, client, index, links, linksState: 'ready', dicts, budgetMs: Infinity, perActLimit: LINKED_ACTS });
      const applied = res.rep.results.filter((x) => x.r.status === 'ok').map((x) => x.ins.line);
      out.push({ id: c.id, ...effectsItems(effectsView(res), applied) });
    } catch (err) {
      out.push({ id: c.id, error: String(err?.message || err) });
    }
  }
  return { tool: 'check_amendment_effects', indexDate: index.loadedFrom || null, indexFile: index.file, linksDate: links.loadedAt, cases: out };
}

/** Набір зв'язків з кешу (index/links.csv), без перевірки свіжості: оновлює його лише сервер. */
async function openLinks({ mod, client }) {
  const { LinksStore } = await mod('links.js');
  const links = new LinksStore(null, client.cfg);
  if (!fs.existsSync(links.file)) throw Object.assign(new Error('У кеші немає набору зв\'язків (index/links.csv). Спершу запустіть сервер і викличте get_act_links.'), { kind: 'no_index' });
  links._load();
  if (!links.table?.count) throw Object.assign(new Error('Набір зв\'язків у кеші (index/links.csv) порожній або пошкоджений.'), { kind: 'no_index' });
  links.loadedAt = fs.statSync(links.file).mtimeMs;
  return links;
}

/** Сервер питає про картку кожного з десятків тисяч пов'язаних актів; кеш під час прогону не змінюється, тож читаємо її раз. */
function rememberCards(client) {
  const peek = client.peekCard.bind(client);
  const seen = new Map();
  client.peekCard = (nreg) => {
    if (!seen.has(nreg)) seen.set(nreg, peek(nreg));
    return seen.get(nreg);
  };
}

async function main(argv) {
  const list = option(argv, '--cases');
  if (!argv.includes('--json') || !list) {
    console.error('Використання: node scripts/eval-effects.mjs --json --cases <список.json> [--src <тека>] [--shard 1/3]');
    process.exit(2);
  }
  const cases = readCases(list, 'amendments', option(argv, '--shard'));
  const code = await openForCases(option(argv, '--src'));
  rememberCards(code.client);
  const result = await evaluateCases(cases, { ...code, links: await openLinks(code) });
  await new Promise((done) => process.stdout.write(JSON.stringify(result), done));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err?.kind === 'no_index' ? err.message : err?.stack || err);
    process.exit(err?.kind === 'no_index' ? 2 : 1);
  });
}
