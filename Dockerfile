FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY railway ./railway
COPY migrations ./migrations
COPY dist ./dist
RUN npm run build
ENV NODE_ENV=production
CMD ["node", "server/start.mjs"]
