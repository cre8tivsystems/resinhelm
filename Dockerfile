FROM node:24-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.ts ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production RESINHELM_DATA=/data
# Reads the cameras.
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY --from=web /app/dist ./dist
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
CMD ["node", "src/server/main.ts"]
