# Образ сервера в HTTP-режимі (Streamable HTTP) — для розгортання на сервері за проксі з TLS.
#
# Як побудовано образ:
# - базовий образ — точна версія Node.js, залежності — з package-lock.json (npm ci), без dev-залежностей;
# - процес працює не від root (користувач node, uid 1000);
# - пише лише в /data (кеш, лічильник запитів до порталу) і /tmp, тож контейнер можна запускати
#   з файловою системою лише для читання (--read-only --tmpfs /tmp) і без привілеїв (--cap-drop ALL);
# - журнали — у stderr; секретів в образі немає: секретний шлях задають змінною RADA_MCP_SECRET під час запуску;
#   або особисті ключі — файлом RADA_KEYS_FILE (типово тека /keys, монтується окремо; у файлі лише хеші ключів);
#   без секрету чи ключів сервер не запускається (RADA_REQUIRE_SECRET=1), а самі секрет і ключі в журнал не виводяться.
#
# Запуск:  docker run -d -p 127.0.0.1:8000:8000 -v <тека кешу>:/data -e RADA_MCP_SECRET=<рядок> <образ>
# Перевірка доступу до порталу (один запит):  docker run --rm -v <тека кешу>:/data <образ> --check
# Особистий ключ:  docker run --rm --read-only -v <тека ключів>:/keys -e RADA_KEYS_FILE=/keys/keys.json <образ> keys add "<підпис>"
ARG NODE_IMAGE=node:22.23.5-alpine3.25
FROM ${NODE_IMAGE}

ENV NODE_ENV=production \
    RADA_CACHE_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8000 \
    RADA_REQUIRE_SECRET=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY bin ./bin
COPY src ./src
COPY skills ./skills
COPY LICENSE ./

RUN mkdir -p /data /keys && chown node:node /data /keys
USER node
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["node", "bin/cli.js"]
CMD ["--http"]
