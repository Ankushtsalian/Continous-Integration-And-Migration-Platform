ARG NODE_VERSION=14
FROM --platform=linux/amd64 node:${NODE_VERSION}-alpine AS build
RUN npm ci \
  # comment inside a continued line
  && npm run build
FROM build AS final
CMD ["node", "--trace-warnings", "src/index.js"]
