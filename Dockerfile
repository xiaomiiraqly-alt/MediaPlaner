FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY auth.js auth.test.js app.js format.js publish.js queue.js test.js ./
COPY public ./public
RUN npm test && npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV HOST=0.0.0.0 DATA_DIR=/data
RUN mkdir /data && chown node:node /data
COPY --from=build /app/public ./public
COPY auth.js channels.js server.js queue.js format.js publish.js ./
USER node
EXPOSE 8080
CMD ["node","server.js"]
