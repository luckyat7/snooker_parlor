const { CosmosClient } = require("@azure/cosmos");

const DB_NAME = process.env.COSMOS_DB || "parlor_saas";
let client;

function getDb() {
  if (!client) {
    client = new CosmosClient({
      endpoint: process.env.COSMOS_ENDPOINT,
      key: process.env.COSMOS_KEY
    });
  }
  return client.database(DB_NAME);
}

function getContainer(name) {
  return getDb().container(name);
}

async function readItemOrNull(containerName, id, partitionKey) {
  try {
    const { resource } = await getContainer(containerName).item(id, partitionKey).read();
    return resource || null;
  } catch (e) {
    if (e.code === 404) return null;
    throw e;
  }
}

module.exports = { getDb, getContainer, readItemOrNull };
