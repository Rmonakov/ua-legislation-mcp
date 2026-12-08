import { AsyncLocalStorage } from 'node:async_hooks';

// Хто звертається: id особистого ключа HTTP-режиму ('k1'), 'secret' для спільного секрету або null
// (stdio, відкрита адреса, фонові завантаження). Контекст переходить у всі проміси, створені під час запиту,
// тож RadaClient бачить ключ, не передаючи його через кожен інструмент.
const store = new AsyncLocalStorage();

/** Виконує fn від імені ключа. */
export function runWithKey(key, fn) {
  return store.run({ key: key ?? null }, fn);
}

/**
 * Виконує fn як службову роботу сервера (оновлення переліку документів, набору зв'язків): її запити до порталу
 * не рахуються до квоти людини, з якої все почалося, і йдуть спільною підчергою (як запити без ключа).
 */
export function runInBackground(fn) {
  return store.run({ key: null, background: true }, fn);
}

/** Поточний ключ або null. */
export function currentKey() {
  return store.getStore()?.key ?? null;
}
