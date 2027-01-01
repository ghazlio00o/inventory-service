FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
WORKDIR /app

FROM node AS build
# Detect OpenSSL 3 before Prisma selects the migration engine.
RUN apt-get update && apt-get install -y --no-install-recommends openssl
RUN npm install -g npm@11.6.2 --no-audit --no-fund
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit --no-fund
COPY prisma ./prisma
COPY tsconfig.json prisma7.config.ts ./
COPY src ./src
RUN npm run build

# Only the provisioning job needs the Prisma CLI (an optional client peer).
FROM build AS migrations
RUN npm prune --omit=dev --no-audit --no-fund \
    && test ! -d node_modules/@esbuild/linux-x64

FROM build AS production
RUN npm prune --omit=dev --omit=optional --no-audit --no-fund \
    && test ! -d node_modules/prisma

FROM cgr.dev/chainguard/wolfi-base@sha256:b21adfae7b9dbb0d111b082ad484b38ec007d86b3bdc5b67b2bdeafbeebb82d1 AS runtime
RUN apk upgrade --no-cache && apk add --no-cache libstdc++ openssl-3.6
WORKDIR /app

FROM runtime AS writer
ENV NODE_ENV=production
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src
COPY containers/writer.cjs ./
RUN node --version
USER 1000:1000
CMD ["node","writer.cjs"]

# Install wheels in a build stage only. Keep the build environment out of the runtime.
FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254 AS wheels
WORKDIR /build
COPY requirements-grpc.txt dashboard/requirements.txt ./
RUN pip install --only-binary=:all: --no-compile --no-cache-dir --target /packages -r requirements.txt -r requirements-grpc.txt \
    && PYTHONPATH=/packages pip check

FROM runtime AS python
RUN apk add --no-cache python-3.11 && mkdir -p /usr/local/bin && ln -s /usr/bin/python3.11 /usr/local/bin/python
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/packages
COPY --from=wheels /packages /packages
COPY dashboard ./dashboard
COPY docs/lab4_grpc_demo.py ./docs/
COPY containers/*.py ./containers/
USER 1000:1000
RUN python -c "import grpc, google.protobuf, psycopg, confluent_kafka"
CMD ["python"]

FROM python AS bootstrap
USER root
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=migrations /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY prisma7.config.ts package.json ./
RUN node node_modules/prisma/build/index.js --version && test -x node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x
CMD ["python","dashboard/container_setup.py"]
