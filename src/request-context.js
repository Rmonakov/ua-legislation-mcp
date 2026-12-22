import { AsyncLocalStorage } from 'node:async_hooks';

// Хто звертається: id особистого ключа HTTP-режиму ('k1'), 'secret' для спільного секрету або null
// (stdio, відкрита адреса, фонові завантаження). Контекст переходить у всі проміси, створені під час запиту,
// тож RadaClient бачить ключ, не передаючи його через кожен інструмент.
const store = new AsyncLocalStorage();

/**
 * Виконує fn від імені ключа. portalErrors — об'єкт, у який RadaClient рахує відмови порталу під час цього звернення
 * (код HTTP → скільки разів) — для журналу звернень HTTP-режиму; лише коди, без адрес і назв.
 */
export function runWithKey(key, fn, { portalErrors = null } = {}) {
  return store.run({ key: key ?? null, portalErrors }, fn);
}

/**
 * Виконує fn як службову роботу сервера (оновлення переліку документів, набору зв'язків): її запити до порталу
 * не рахуються до квоти людини, з якої все почалося, і йдуть спільною підчергою (як запити без ключа).
 * Відмови порталу рахуються до звернення, яке цю роботу запустило, — доки воно триває: коли відповідь людині вже пішла,
 * рядок журналу записано, і пізніша відмова фонового завантаження в нього не потрапить.
 */
export function runInBackground(fn) {
  return store.run({ key: null, background: true, portalErrors: currentPortalErrors() }, fn);
}

/** Поточний ключ або null. */
export function currentKey() {
  return store.getStore()?.key ?? null;
}

/** Лічильник відмов порталу поточного звернення або null (stdio, скрипти). */
export function currentPortalErrors() {
  return store.getStore()?.portalErrors ?? null;
}
