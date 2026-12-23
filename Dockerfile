FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --ignore-scripts
COPY server.mjs ./
COPY lib ./lib
COPY public ./public
CMD ["node","server.mjs"]
