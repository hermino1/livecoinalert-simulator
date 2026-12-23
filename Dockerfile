FROM oven/bun:1.4.4
WORKDIR /app
COPY index.mjs .
CMD ["bun","index.mjs"]
