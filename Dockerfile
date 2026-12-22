FROM mcr.microsoft.com/playwright:v1.50.1-noble
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .
ENV PORT=8080 DATA_DIR=/data
CMD ["node","service.mjs"]
