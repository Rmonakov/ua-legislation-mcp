// Для сервера, який запускає test/http-server.js (тестів у цьому файлі немає): не закривати вільного з'єднання через типові 5 с. На завантаженому
// комп'ютері процес тесту простоює довше, а тоді надсилає запит у вже закрите з'єднання — «fetch failed» (ECONNRESET), щоразу в іншому тесті.
const http = require('node:http');
const create = http.createServer;
http.createServer = (...args) => {
  const server = Object.assign(create(...args), { keepAliveTimeout: 0 });
  const { close } = server;
  // Node 18 під час close() вільних з'єднань сам не закриває, і зупинка чекала б на клієнта.
  server.close = function (...a) {
    const closed = close.apply(this, a);
    this.closeIdleConnections();
    return closed;
  };
  return server;
};
