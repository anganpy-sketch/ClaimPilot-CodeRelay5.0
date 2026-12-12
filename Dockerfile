FROM node:24-alpine
WORKDIR /app
COPY package.json .env.example ./
COPY server ./server
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV PORT=4310 HOST=0.0.0.0 ALLOW_CONTAINER_BIND=true
EXPOSE 4310
CMD ["node", "server/main.ts"]
