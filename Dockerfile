FROM node:22-alpine

# Run as the unprivileged user built into the node image
ENV NODE_ENV=production PORT=3000

WORKDIR /app

# Install dependencies first for better layer caching
COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.js ./
COPY public ./public

EXPOSE 3000
USER node

CMD ["node", "server.js"]
