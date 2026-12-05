FROM node:20-slim

# Tests that restart a server or read its log shell out to docker; with the
# socket mounted (docker-compose.yml) they work from inside the bed too.
COPY --from=docker:cli /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /tests

# Copy package files first for better caching
COPY package.json ./

# Install dependencies
RUN npm install

# Copy test source
COPY . .

# Default command runs tests
CMD ["npm", "test"]
