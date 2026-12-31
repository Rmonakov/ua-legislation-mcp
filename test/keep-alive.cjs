// Для сервера, який запускає test/http-server.js (тестів у цьому файлі немає): не закривати вільного з'єднання через типові 5 с. На завантаженому
// комп'ютері процес тесту простоює довше, а тоді надсилає запит у вже закрите з'єднання — «fetch failed» (ECONNRESET), щоразу в іншому тесті.
const http = require('node:http');
const create = http.createServer;
http.createServer = (...args) => Object.assign(create(...args), { keepAliveTimeout: 0 });
