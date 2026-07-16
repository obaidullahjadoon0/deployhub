# The controller needs `git` on top of Node, since simple-git shells out
# to the real git binary to clone repositories.
FROM node:20-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src ./src
COPY public ./public

EXPOSE 4000
CMD ["node", "src/index.js"]
