const legacyIndexName = 'garden_help_chat_owner';

/** Upgrade databases created when each owner could have only one Help conversation. */
async function migrateGardenHelpThreadIndex(collection) {
  let indexes;
  try {
    indexes = await collection.indexes();
  } catch (error) {
    if (error.code !== 26) throw error; // NamespaceNotFound on a fresh database.
    indexes = [];
  }

  const legacy = indexes.find((index) => index.name === legacyIndexName);
  if (
    legacy &&
    (JSON.stringify(legacy.key) !== '{"user":1,"gardenHelp":1}' ||
      legacy.unique !== true ||
      JSON.stringify(legacy.partialFilterExpression) !== '{"gardenHelp":true}')
  ) {
    throw new Error('Unexpected legacy Garden Help conversation index');
  }

  // Ensure per-conversation uniqueness even when Mongoose auto-indexing is disabled.
  await collection.createIndex({ conversationId: 1, user: 1, tenantId: 1 }, { unique: true });
  if (!legacy) return;

  try {
    await collection.dropIndex(legacyIndexName);
  } catch (error) {
    if (error.code !== 27) throw error; // Another startup completed the same migration.
  }
}

module.exports = migrateGardenHelpThreadIndex;
