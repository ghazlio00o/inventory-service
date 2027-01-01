FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
WORKDIR /app
FROM node AS build
RUN npm install -g npm@11.6.2 --no-audit --no-fund
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY prisma ./prisma
COPY tsconfig.json prisma7.config.ts ./
COPY src ./src
RUN npm run build
FROM build AS production
RUN npm prune --omit=dev --no-audit --no-fund
FROM node AS writer
ENV NODE_ENV=production
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src
COPY containers/writer.cjs ./
USER node
CMD ["node","writer.cjs"]

FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254 AS python
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements-grpc.txt dashboard/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt -r requirements-grpc.txt && pip check
COPY dashboard ./dashboard
COPY docs/lab4_grpc_demo.py ./docs/
COPY containers/*.py ./containers/
USER 1000:1000
FROM python AS bootstrap
USER root
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY prisma7.config.ts package.json ./
RUN node node_modules/prisma/build/index.js --version && test -x node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x
CMD ["python","dashboard/container_setup.py"]
